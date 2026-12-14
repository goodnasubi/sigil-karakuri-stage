// Karakuri 段 3-3: 入力適用の層（ADR 0003 決定 3・4）。境界（load / set_params / step / frame）の外側。
// 入力名（口パクの開き度 `mouth_open_level`、顔追従・マウス位置の `pointer_x` など）の数値を、仕様の既存の `input_mappings[]`
// （区分線形写像。新しい欄は足さず、版も上げない）でパラメータ値に写す。写した値は呼び出し側が `composeParams` の `inputs` に渡し、
// 毎ステップ `set_params` に渡す（優先順位は既定値 < 表情 < 入力写像 < モーション。docs/spec-format.md §3.7a）。
//
// 受け取るのは有限な数値だけで、音声・映像・画像のバイト列は受け取らない。保存も外部送信もしない（外部依存なし・I/O なし）。
// 音声の振幅解析やトラッカーから数値を作る入力源は仕様の外のアダプタで、本モジュールには含まれない（別 ADR）。
// 範囲外・NaN（非有限）・数値でない値・未知の入力名・同じ駆動先に複数の入力が写る組は、部分適用せず全体を拒否し、拒否ログに残す
// （`set_params` の規則と同じ。違反は全件列挙し、状態を変えない）。写像の式と演算順はチェッカ（checker.sigil の eval_mapping）・
// 参照実装（reference.sigil の eval_input_mapping）と同じ。

const isNum = (v) => typeof v === 'number';

/** 浮動小数点の線形補間（types.sigil の lerp と同じ。符号が異なるときは a*(1-t)+b*t）。 */
function lerp(a, b, t) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(t)) return NaN;
  if (t <= 0) return a;
  if (t >= 1) return b;
  if ((a >= 0 && b >= 0) || (a <= 0 && b <= 0)) return a + (b - a) * t;
  return a * (1 - t) + b * t;
}

/** 区間 [x0, x1] での位置の割合（types.sigil の seg_t と同じ。オーバーフローしない）。 */
function segT(x, x0, x1) {
  if (!Number.isFinite(x) || !Number.isFinite(x0) || !Number.isFinite(x1)) return NaN;
  const denom = x1 - x0;
  const num = x - x0;
  if (Number.isFinite(denom) && Number.isFinite(num)) return denom === 0 ? 0 : num / denom;
  const sDenom = 0.5 * x1 - 0.5 * x0;
  if (!Number.isFinite(sDenom) || sDenom === 0) return NaN;
  return (0.5 * x - 0.5 * x0) / sDenom;
}

/** 1 つの写像の値。キー範囲外は端のキーの値を保つ（checker.sigil の eval_mapping と同じ）。 */
export function evalInputMapping(mapping, x) {
  const keys = mapping.keys;
  const n = keys.length;
  if (n === 0) return 0;
  if (x <= keys[0].input) return keys[0].value;
  if (x >= keys[n - 1].input) return keys[n - 1].value;
  for (let i = 0; i + 1 < n; i++) {
    const k0 = keys[i];
    const k1 = keys[i + 1];
    if (x >= k0.input && x <= k1.input) return lerp(k0.value, k1.value, segT(x, k0.input, k1.input));
  }
  return keys[n - 1].value;
}

/**
 * 入力名 → 数値 の組を、写像でパラメータ値に写す純関数。
 * 成功: `{ ok: true, value: { param_id: value } }`（`composeParams` の `inputs` にそのまま渡せる）。
 * 失敗: `{ ok: false, error: { type: 'InputError', kind: 'InputViolations', violations: [...] } }`。違反は全件。
 *   violation: `{ input_name, kind: 'unknown' | 'non_finite' | 'out_of_range' | 'target_conflict', value_text, mapping_id?, min?, max?, target_param_id? }`
 * 駆動先が複数の入力から同時に決まる組（同じ駆動先への写像が 2 つ以上、それぞれの入力が与えられた）は `target_conflict` で拒否する。
 */
export function applyInputs(specDoc, inputs) {
  const mappings = specDoc.spec.input_mappings;
  const violations = [];
  const entries = inputs instanceof Map ? [...inputs.entries()] : Object.entries(inputs ?? {});
  const known = new Set(mappings.map((m) => m.input_name));
  const text = (v) => (isNum(v) ? String(v) : typeof v);
  const supplied = new Map();
  for (const [name, v] of entries) {
    if (!known.has(name)) {
      violations.push({ input_name: name, kind: 'unknown', value_text: text(v) });
      continue;
    }
    if (!isNum(v) || !Number.isFinite(v)) {
      violations.push({ input_name: name, kind: 'non_finite', value_text: text(v) });
      continue;
    }
    let bad = false;
    for (const m of mappings) {
      if (m.input_name === name && (v < m.input_min || v > m.input_max)) {
        violations.push({ input_name: name, kind: 'out_of_range', value_text: String(v), mapping_id: m.id, min: m.input_min, max: m.input_max });
        bad = true;
      }
    }
    if (!bad) supplied.set(name, v);
  }
  const targets = new Map();
  for (const m of mappings) {
    if (!supplied.has(m.input_name)) continue;
    // 駆動先が重なる写像が同時に有効になる組は、入力名が同じでも拒否する（参照実装の --input-trace と同じ）
    if (targets.has(m.target_param_id)) {
      violations.push({ input_name: m.input_name, kind: 'target_conflict', value_text: String(supplied.get(m.input_name)), mapping_id: m.id, target_param_id: m.target_param_id });
    } else {
      targets.set(m.target_param_id, m.input_name);
    }
  }
  if (violations.length > 0) return { ok: false, error: { type: 'InputError', kind: 'InputViolations', violations } };
  // 通常オブジェクトへの代入は `__proto__` を own プロパティにしないので、fromEntries で own プロパティとして組み立てる
  const out = Object.fromEntries(mappings.filter((m) => supplied.has(m.input_name)).map((m) => [m.target_param_id, evalInputMapping(m, supplied.get(m.input_name))]));
  return { ok: true, value: out };
}

/**
 * 拒否ログつきの入力適用層。`apply(inputs)` は `applyInputs` と同じ結果を返し、拒否は `rejection_log` に残る
 * （`{ seq, violations }`。最大 1024 件で古い順に落とす。seq は通し番号）。成功しても状態は持たない。
 */
export function createInputLayer(specDoc) {
  const log = [];
  let seq = 0;
  return {
    apply(inputs) {
      const r = applyInputs(specDoc, inputs);
      if (!r.ok) {
        seq += 1;
        log.push({ seq, violations: r.error.violations.map((v) => ({ ...v })) });
        if (log.length > 1024) log.shift();
      }
      return r;
    },
    get rejection_log() {
      return log.map((e) => ({ seq: e.seq, violations: e.violations.map((v) => ({ ...v })) }));
    },
  };
}

/**
 * 参照実装の `--input-trace` と同じ形の記録（入力名ごとのステップ揃えの数値列 → 写像ごとの値の列）。
 * 拒否される入力列は例外ではなく `{ ok: false, error }` を返す（長さ不一致・空も拒否）。
 */
export function inputTrace(specDoc, series) {
  const names = Object.keys(series);
  const lens = new Set(names.map((n) => (Array.isArray(series[n]) ? series[n].length : -1)));
  if (names.length === 0 || lens.size !== 1 || lens.has(-1) || lens.has(0)) {
    return { ok: false, error: { type: 'InputError', kind: 'InvalidSeries', violations: [] } };
  }
  const steps = [...lens][0];
  const mappings = [];
  for (let n = 0; n < steps; n++) {
    const frame = Object.fromEntries(names.map((name) => [name, series[name][n]]));
    const r = applyInputs(specDoc, frame);
    if (!r.ok) return r;
  }
  for (const m of specDoc.spec.input_mappings) {
    if (!Object.hasOwn(series, m.input_name)) continue;
    mappings.push({ input_name: m.input_name, mapping_id: m.id, param_id: m.target_param_id, values: series[m.input_name].map((x) => evalInputMapping(m, x)) });
  }
  return { ok: true, value: { format: 'karakuri-input-trace', mappings, spec_digest: specDoc.digest, step_count: steps, version: 1 } };
}
