// Karakuri 段 3-2: 表情・モーションの再生（ADR 0003 決定 2。docs/spec-format.md §3.7a）。
// 境界（load / set_params / step / frame）の外側の層。仕様とステップ番号だけで決まる純関数で、状態を持たない。
// 再生した値は、呼び出し側が毎ステップ `set_params` に渡す（境界の内側へ `play_motion` 等は足さない）。
// 補間の式と演算順は reference.sigil の track_value_at と同じ: v = a.value + (b.value - a.value) * (to_float(s - a.step) / to_float(b.step - a.step))。

const isIndex = (n) => Number.isSafeInteger(n) && n >= 0;

/** トラックの区分線形補間。s はモーション内のステップ。先頭キー以前は先頭値、最終キー以降は最終値を保つ。 */
export function trackValueAt(keys, s) {
  const first = keys[0];
  if (s <= first.step) return first.value;
  const last = keys[keys.length - 1];
  if (s >= last.step) return last.value;
  for (let i = 0; i + 1 < keys.length; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (a.step <= s && s < b.step) {
      const t = (s - a.step) / (b.step - a.step);
      return a.value + (b.value - a.value) * t;
    }
  }
  return last.value;
}

/** 再生ステップ n からモーション内のステップを求める。loop は duration_steps で割った余り（step == duration_steps には到達しない）。 */
export function motionLocalStep(motion, n) {
  return motion.loop ? n % motion.duration_steps : n;
}

function findById(list, id, what) {
  const item = list.find((x) => x.id === id);
  if (item === undefined) throw new Error(`未知の${what} ID: ${id}`);
  return item;
}

/** 表情の値の組 { param_id: value }（param_id 昇順の順序で作る）。 */
export function expressionValues(specDoc, id) {
  const e = findById(specDoc.spec.expressions, id, '表情');
  return Object.fromEntries(e.values.map((v) => [v.param_id, v.value])); // own プロパティとして作る（`__proto__` の ID でも値が落ちない）
}

/** ステップ n のモーションの値 { param_id: value }（トラックの宣言順）。 */
export function motionValues(specDoc, id, n) {
  if (!isIndex(n)) throw new Error(`再生ステップ n は 0 以上の安全な整数が必要: ${String(n)}`);
  const m = findById(specDoc.spec.motions, id, 'モーション');
  const s = motionLocalStep(m, n);
  return Object.fromEntries(m.tracks.map((tr) => [tr.param_id, trackValueAt(tr.keys, s)]));
}

/**
 * 駆動の優先順位（既定値 < 表情 < 入力写像 < モーション。上書きのみ。加算・重み付き合成はしない）で、
 * set_params に渡すパラメータ値の全体 { param_id: value } を作る。物理の駆動先は含めない（他の駆動と排他）。
 * `inputs` は入力写像を通したあとのパラメータ値（入力写像の評価は 3-3）。範囲外・NaN・未知は set_params が原子的に拒否する（二重防御）。
 */
export function composeParams(specDoc, { expression = null, inputs = {}, motion = null } = {}, n = 0) {
  const s = specDoc.spec;
  const driven = new Set(s.physics.map((p) => p.target_param_id));
  // 通常オブジェクトへの代入は `__proto__` を own プロパティにしないので、Map で重ねてから fromEntries で作る（段 3-4）
  const out = new Map();
  for (const p of s.parameters) if (!driven.has(p.id)) out.set(p.id, p.default);
  const layers = [];
  if (expression !== null) layers.push(expressionValues(specDoc, expression));
  layers.push(inputs);
  if (motion !== null) layers.push(motionValues(specDoc, motion, n));
  for (const layer of layers) for (const [k, v] of Object.entries(layer)) out.set(k, v);
  return Object.fromEntries(out);
}

/** reference.sigil の `--motion <ID> --motion-steps <N>` と同じ形の記録（n = 0 .. steps-1）。 */
export function motionTrace(specDoc, id, steps) {
  const m = findById(specDoc.spec.motions, id, 'モーション');
  const tracks = m.tracks.map((tr) => ({
    param_id: tr.param_id,
    values: Array.from({ length: steps }, (_, n) => trackValueAt(tr.keys, motionLocalStep(m, n))),
  }));
  return { format: 'karakuri-motion-trace', motion_id: id, spec_digest: specDoc.digest, step_count: steps, tracks, version: 1 };
}

/** reference.sigil の `--expression <ID>` と同じ形の記録。 */
export function expressionRecord(specDoc, id) {
  const e = findById(specDoc.spec.expressions, id, '表情');
  return { expression_id: id, format: 'karakuri-expression', spec_digest: specDoc.digest, values: e.values.map((v) => ({ param_id: v.param_id, value: v.value })), version: 1 };
}
