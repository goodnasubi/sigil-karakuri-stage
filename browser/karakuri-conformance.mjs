// Karakuri 段 2-4: 適合試験の比較器（外部依存なし・Node.js 固有 API なしの ES module）。
// 参照実装の FrameDrawList（r）とバックエンドの FrameDrawList（a）を、仕様の `conformance` 節の許容誤差だけで比べる。
// 許容誤差はここにも呼び出し側にも持たない。ADR 0002 決定 3: |a - r| <= abs + rel * |r|。a か r が非有限なら無条件で不合格。
//
// 比べるもの:
//   許容誤差つき : commands[i].vertices の各座標（tolerances.vertex_position）、commands[i].draw_order（tolerances.draw_order）
//   完全一致     : spec_digest、step_count、commands の件数と順序、part_id、asset_id、asset_sha256、opacity、uvs、triangles、欄の集合
// tolerances.parameter_value は使わない（FrameDrawList にパラメータ値が現れない段では比べる対象が無い。比較対象をここで発明しない）。
//
// 段 3-1（ADR 0003 決定 1）: 物理の適合 comparePhysics を足す。参照実装の積分記録（--steps）とバックエンドの物理の状態を、
// ステップごとに tolerances.physics_output（変位 pos・速度 vel・加速度 acc）だけで比べる。判定規則は同じ（|a - r| <= abs + rel * |r|、非有限は無条件で不合格）。
// 入力値 input・物理 ID の並び・飽和記録（ステップ番号・physics_id・どの上限か）は完全一致を求める。
//
// 段 3-2（ADR 0003 決定 2）: 表情・モーション再生の適合 comparePlayback を足す。参照実装の再生記録（--expression / --motion --motion-steps）と
// 再生モジュール（karakuri-playback.mjs）の出力を、tolerances.parameter_value だけで比べる（判定規則は同じ。非有限は無条件で不合格）。
// 形式・版・spec_digest・ID・param_id の並び・ステップ数は完全一致を求める。

const TOLERANCE_NAMES = ['vertex_position', 'draw_order'];
const PHYSICS_TRACE_KEYS = ['format', 'physics', 'saturations', 'sequence', 'spec_digest', 'step_count', 'version'];
const PHYSICS_STEP_KEYS = ['acc', 'input', 'pos', 'step', 'vel'];
const SATURATION_KEYS = ['limit', 'physics_id', 'step'];

/** 物理の適合で使う固定入力列（規定の 4 種に固定のランプ ramp を足す。reference.sigil の physics_seq_input と同じ式）。 */
export const PHYSICS_SEQUENCES = ['step_max', 'step_min', 'impulse_max', 'oscillate_full', 'ramp'];

/** 入力列の識別子・積分ステップ番号（0 始まり）・入力パラメータの宣言範囲から、決定的な入力値を返す。 */
export function physicsSequenceInput(seqId, step, uMin, uMax) {
  if (seqId === 'step_max') return uMax;
  if (seqId === 'step_min') return uMin;
  if (seqId === 'impulse_max') return step === 0 ? uMax : Math.min(Math.max(0, uMin), uMax); // 静止値は 0 を宣言範囲に収めた値
  if (seqId === 'ramp') return uMin + (uMax - uMin) * ((step % 100) / 99); // 周期 100 のこぎり波。長さに依らず同じ値列
  if (seqId === 'oscillate_full') return step % 2 === 0 ? uMax : uMin;
  throw new Error(`未知の入力列: ${seqId}`);
}

/** 仕様の `spec.conformance.tolerances.physics_output` を読む。無い・不正なら例外。 */
export function readPhysicsTolerance(specDoc) {
  const p = specDoc?.spec?.conformance?.tolerances?.physics_output;
  if (p === null || typeof p !== 'object' || !Number.isFinite(p.abs) || !Number.isFinite(p.rel) || p.abs < 0 || p.rel < 0) {
    throw new Error('spec.conformance.tolerances.physics_output が不正（abs・rel は有限かつ 0 以上）');
  }
  return { abs: p.abs, rel: p.rel };
}
const COMMAND_KEYS = ['asset_id', 'asset_sha256', 'draw_order', 'opacity', 'part_id', 'triangles', 'uvs', 'vertices'];
const FRAME_KEYS = ['commands', 'spec_digest', 'step_count'];

/** 仕様の `spec.conformance.tolerances` から、段 2 で使う許容誤差だけを読む。無い・不正なら例外。 */
export function readTolerances(specDoc) {
  const t = specDoc?.spec?.conformance?.tolerances;
  if (t === null || typeof t !== 'object') throw new Error('仕様に spec.conformance.tolerances が無い');
  const out = {};
  for (const name of TOLERANCE_NAMES) {
    const p = t[name];
    if (p === null || typeof p !== 'object' || !Number.isFinite(p.abs) || !Number.isFinite(p.rel) || p.abs < 0 || p.rel < 0) {
      throw new Error(`spec.conformance.tolerances.${name} が不正（abs・rel は有限かつ 0 以上）`);
    }
    out[name] = { abs: p.abs, rel: p.rel };
  }
  return out;
}

/** 数値 1 要素の判定。a か r が非有限（数値でない場合を含む）なら許容誤差に関わらず false。 */
export function withinTolerance(a, r, tol) {
  if (typeof a !== 'number' || typeof r !== 'number' || !Number.isFinite(a) || !Number.isFinite(r)) return false;
  return Math.abs(a - r) <= tol.abs + tol.rel * Math.abs(r);
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function keysDiffer(obj, expected) {
  const keys = Object.keys(obj).sort();
  return keys.length !== expected.length || keys.some((k, i) => k !== expected[i]);
}

/**
 * 2 つの FrameDrawList を比べる。戻り値 `{ ok, failures }`。
 * failure: `{ path, part_id, field, actual, reference, tolerance? }`（`tolerance` は許容誤差つきの欄だけ。`bound` は abs + rel * |r|）。
 * 不合格の理由を 1 件も取りこぼさず全件集める（最初の 1 件で止めない）。
 */
export function compareFrames(specDoc, actual, reference) {
  const tol = readTolerances(specDoc);
  const failures = [];
  const fail = (path, part_id, field, a, r, tolerance) => failures.push({ path, part_id, field, actual: a, reference: r, ...(tolerance ? { tolerance } : {}) });

  if (!isObj(actual) || !isObj(reference)) {
    fail('frame', null, 'type', actual, reference);
    return { ok: false, failures };
  }
  // 欄の集合は実測側・参照側の両方を固定の集合と照らす（参照出力のスキーマ変更も取りこぼさない）
  if (keysDiffer(actual, FRAME_KEYS) || keysDiffer(reference, FRAME_KEYS)) fail('frame', null, 'keys', Object.keys(actual).sort(), Object.keys(reference).sort());
  for (const k of ['spec_digest', 'step_count']) if (!Object.is(actual[k], reference[k])) fail(`frame.${k}`, null, k, actual[k], reference[k]);
  if (!Array.isArray(actual.commands) || !Array.isArray(reference.commands)) {
    fail('frame.commands', null, 'type', actual.commands, reference.commands);
    return { ok: false, failures };
  }
  if (actual.commands.length !== reference.commands.length) {
    fail('frame.commands', null, 'length', actual.commands.length, reference.commands.length);
  }

  const n = Math.min(actual.commands.length, reference.commands.length);
  for (let i = 0; i < n; i++) {
    const a = actual.commands[i];
    const r = reference.commands[i];
    const at = `commands[${i}]`;
    const pid = isObj(r) ? r.part_id ?? null : null;
    if (!isObj(a) || !isObj(r)) {
      fail(at, pid, 'type', a, r);
      continue;
    }
    if (keysDiffer(a, COMMAND_KEYS) || keysDiffer(r, COMMAND_KEYS)) fail(at, pid, 'keys', Object.keys(a).sort(), Object.keys(r).sort());
    // 描画順（commands の列の順序）は part_id の完全一致で見る。入れ替えは数値が許容誤差以内でもここで落ちる。
    for (const k of ['part_id', 'asset_id', 'asset_sha256', 'opacity']) {
      if (!Object.is(a[k], r[k])) fail(`${at}.${k}`, pid, k, a[k], r[k]);
    }
    for (const k of ['uvs', 'triangles']) {
      if (!same(a[k], r[k])) fail(`${at}.${k}`, pid, k, a[k], r[k]);
    }
    const dt = tol.draw_order;
    if (!withinTolerance(a.draw_order, r.draw_order, dt)) {
      fail(`${at}.draw_order`, pid, 'draw_order', a.draw_order, r.draw_order, { ...dt, bound: dt.abs + dt.rel * Math.abs(r.draw_order) });
    }
    const vt = tol.vertex_position;
    if (!Array.isArray(a.vertices) || !Array.isArray(r.vertices) || a.vertices.length !== r.vertices.length) {
      fail(`${at}.vertices`, pid, 'vertices.length', Array.isArray(a.vertices) ? a.vertices.length : a.vertices, Array.isArray(r.vertices) ? r.vertices.length : r.vertices);
      continue;
    }
    for (let v = 0; v < r.vertices.length; v++) {
      const av = a.vertices[v];
      const rv = r.vertices[v];
      if (!Array.isArray(av) || !Array.isArray(rv) || av.length !== 2 || rv.length !== 2) {
        fail(`${at}.vertices[${v}]`, pid, 'vertex.shape', av, rv);
        continue;
      }
      for (let c = 0; c < 2; c++) {
        if (!withinTolerance(av[c], rv[c], vt)) {
          fail(`${at}.vertices[${v}][${c}]`, pid, c === 0 ? 'vertex.x' : 'vertex.y', av[c], rv[c], { ...vt, bound: vt.abs + vt.rel * Math.abs(rv[c]) });
        }
      }
    }
  }
  return { ok: failures.length === 0, failures };
}

/**
 * 物理の積分記録を比べる（参照実装 --steps の出力 `reference` と、バックエンドから作った同じ形の記録 `actual`）。戻り値 `{ ok, failures }`。
 * failure: `{ path, part_id, field, actual, reference, tolerance? }`（`part_id` には physics_id を入れる）。全件集める。
 */
export function comparePhysics(specDoc, actual, reference) {
  const tol = readPhysicsTolerance(specDoc);
  const failures = [];
  const fail = (path, id, field, a, r, tolerance) => failures.push({ path, part_id: id, field, actual: a, reference: r, ...(tolerance ? { tolerance } : {}) });
  if (!isObj(actual) || !isObj(reference)) {
    fail('physics_trace', null, 'type', actual, reference);
    return { ok: false, failures };
  }
  if (keysDiffer(actual, PHYSICS_TRACE_KEYS) || keysDiffer(reference, PHYSICS_TRACE_KEYS)) fail('physics_trace', null, 'keys', Object.keys(actual).sort(), Object.keys(reference).sort());
  for (const k of ['format', 'sequence', 'spec_digest', 'step_count', 'version']) {
    if (!Object.is(actual[k], reference[k])) fail(`physics_trace.${k}`, null, k, actual[k], reference[k]);
  }
  if (!Array.isArray(actual.physics) || !Array.isArray(reference.physics) || actual.physics.length !== reference.physics.length) {
    fail('physics_trace.physics', null, 'length', Array.isArray(actual.physics) ? actual.physics.length : actual.physics, Array.isArray(reference.physics) ? reference.physics.length : reference.physics);
    return { ok: false, failures };
  }
  for (let i = 0; i < reference.physics.length; i++) {
    const a = actual.physics[i];
    const r = reference.physics[i];
    const at = `physics[${i}]`;
    const pid = isObj(r) ? r.id ?? null : null;
    if (!isObj(a) || !isObj(r)) {
      fail(at, pid, 'type', a, r);
      continue;
    }
    if (!Object.is(a.id, r.id)) fail(`${at}.id`, pid, 'id', a.id, r.id);
    if (!Array.isArray(a.steps) || !Array.isArray(r.steps) || a.steps.length !== r.steps.length) {
      fail(`${at}.steps`, pid, 'length', Array.isArray(a.steps) ? a.steps.length : a.steps, Array.isArray(r.steps) ? r.steps.length : r.steps);
      continue;
    }
    for (let s = 0; s < r.steps.length; s++) {
      const as = a.steps[s];
      const rs = r.steps[s];
      const sat = `${at}.steps[${s}]`;
      if (!isObj(as) || !isObj(rs)) {
        fail(sat, pid, 'type', as, rs);
        continue;
      }
      if (keysDiffer(as, PHYSICS_STEP_KEYS) || keysDiffer(rs, PHYSICS_STEP_KEYS)) fail(sat, pid, 'keys', Object.keys(as).sort(), Object.keys(rs).sort());
      for (const k of ['step', 'input']) if (!Object.is(as[k], rs[k])) fail(`${sat}.${k}`, pid, k, as[k], rs[k]);
      for (const [k, field] of [['pos', 'position'], ['vel', 'velocity'], ['acc', 'acceleration']]) {
        if (!withinTolerance(as[k], rs[k], tol)) fail(`${sat}.${k}`, pid, field, as[k], rs[k], { ...tol, bound: tol.abs + tol.rel * Math.abs(rs[k]) });
      }
    }
  }
  if (!Array.isArray(actual.saturations) || !Array.isArray(reference.saturations)) {
    fail('physics_trace.saturations', null, 'type', actual.saturations, reference.saturations);
  } else {
    const norm = (list) => list.map((e) => (isObj(e) && !keysDiffer(e, SATURATION_KEYS) ? `${e.step}|${e.physics_id}|${e.limit}` : JSON.stringify(e)));
    if (!same(norm(actual.saturations), norm(reference.saturations))) fail('physics_trace.saturations', null, 'saturations', actual.saturations, reference.saturations);
  }
  return { ok: failures.length === 0, failures };
}

const INPUT_TRACE_KEYS = ['format', 'mappings', 'spec_digest', 'step_count', 'version'];
const INPUT_MAPPING_KEYS = ['input_name', 'mapping_id', 'param_id', 'values'];
const PLAYBACK_TRACE_KEYS = ['format', 'motion_id', 'spec_digest', 'step_count', 'tracks', 'version'];
const PLAYBACK_EXPR_KEYS = ['expression_id', 'format', 'spec_digest', 'values', 'version'];

/** 仕様の `spec.conformance.tolerances.parameter_value` を読む。無い・不正なら例外。 */
export function readParameterTolerance(specDoc) {
  const p = specDoc?.spec?.conformance?.tolerances?.parameter_value;
  if (p === null || typeof p !== 'object' || !Number.isFinite(p.abs) || !Number.isFinite(p.rel) || p.abs < 0 || p.rel < 0) {
    throw new Error('spec.conformance.tolerances.parameter_value が不正（abs・rel は有限かつ 0 以上）');
  }
  return { abs: p.abs, rel: p.rel };
}

/**
 * 表情の値の記録（kind 'expression'）またはモーションの値の記録（kind 'motion'）を比べる。戻り値 `{ ok, failures }`。
 * failure: `{ path, part_id, field, actual, reference, tolerance? }`（`part_id` には param_id を入れる）。全件集める。
 */
export function comparePlayback(specDoc, kind, actual, reference) {
  const tol = readParameterTolerance(specDoc);
  const failures = [];
  const fail = (path, id, field, a, r, tolerance) => failures.push({ path, part_id: id, field, actual: a, reference: r, ...(tolerance ? { tolerance } : {}) });
  const num = (path, id, field, a, r) => {
    if (!withinTolerance(a, r, tol)) fail(path, id, field, a, r, { ...tol, bound: tol.abs + tol.rel * Math.abs(r) });
  };
  if (kind !== 'expression' && kind !== 'motion') throw new Error(`未知の再生の種類: ${kind}`);
  if (!isObj(actual) || !isObj(reference)) {
    fail('playback', null, 'type', actual, reference);
    return { ok: false, failures };
  }
  const keys = kind === 'motion' ? PLAYBACK_TRACE_KEYS : PLAYBACK_EXPR_KEYS;
  if (keysDiffer(actual, keys) || keysDiffer(reference, keys)) fail('playback', null, 'keys', Object.keys(actual).sort(), Object.keys(reference).sort());
  const exact = kind === 'motion' ? ['format', 'motion_id', 'spec_digest', 'step_count', 'version'] : ['format', 'expression_id', 'spec_digest', 'version'];
  for (const k of exact) if (!Object.is(actual[k], reference[k])) fail(`playback.${k}`, null, k, actual[k], reference[k]);
  if (kind === 'expression') {
    if (!Array.isArray(actual.values) || !Array.isArray(reference.values) || actual.values.length !== reference.values.length) {
      fail('playback.values', null, 'length', Array.isArray(actual.values) ? actual.values.length : actual.values, Array.isArray(reference.values) ? reference.values.length : reference.values);
      return { ok: false, failures };
    }
    reference.values.forEach((r, i) => {
      const a = actual.values[i];
      const at = `playback.values[${i}]`;
      if (!isObj(a) || !isObj(r)) return fail(at, null, 'type', a, r);
      if (!Object.is(a.param_id, r.param_id)) fail(`${at}.param_id`, r.param_id, 'param_id', a.param_id, r.param_id);
      num(`${at}.value`, r.param_id, 'value', a.value, r.value);
    });
    return { ok: failures.length === 0, failures };
  }
  if (!Array.isArray(actual.tracks) || !Array.isArray(reference.tracks) || actual.tracks.length !== reference.tracks.length) {
    fail('playback.tracks', null, 'length', Array.isArray(actual.tracks) ? actual.tracks.length : actual.tracks, Array.isArray(reference.tracks) ? reference.tracks.length : reference.tracks);
    return { ok: false, failures };
  }
  reference.tracks.forEach((r, i) => {
    const a = actual.tracks[i];
    const at = `playback.tracks[${i}]`;
    if (!isObj(a) || !isObj(r)) return fail(at, null, 'type', a, r);
    if (!Object.is(a.param_id, r.param_id)) fail(`${at}.param_id`, r.param_id, 'param_id', a.param_id, r.param_id);
    if (!Array.isArray(a.values) || !Array.isArray(r.values) || a.values.length !== r.values.length) {
      return fail(`${at}.values`, r.param_id, 'length', Array.isArray(a.values) ? a.values.length : a.values, Array.isArray(r.values) ? r.values.length : r.values);
    }
    for (let n = 0; n < r.values.length; n++) num(`${at}.values[${n}]`, r.param_id, 'value', a.values[n], r.values[n]);
  });
  return { ok: failures.length === 0, failures };
}

/**
 * 段 3-3: 入力適用（口パク・顔追従の入力写像）の値の列を比べる（参照実装 `--input-trace` の出力 `reference` と、
 * 入力適用層（karakuri-input.mjs）の `inputTrace` の `value` `actual`）。許容誤差は tolerances.parameter_value だけ。
 * 形式・版・spec_digest・step_count・入力名・写像 ID・駆動先 param_id・並び・値の個数・欄の集合は完全一致。非有限は無条件で不合格。
 */
export function compareInputTrace(specDoc, actual, reference) {
  const tol = readParameterTolerance(specDoc);
  const failures = [];
  const fail = (path, id, field, a, r, tolerance) => failures.push({ path, part_id: id, field, actual: a, reference: r, ...(tolerance ? { tolerance } : {}) });
  if (!isObj(actual) || !isObj(reference)) {
    fail('input_trace', null, 'type', actual, reference);
    return { ok: false, failures };
  }
  if (keysDiffer(actual, INPUT_TRACE_KEYS) || keysDiffer(reference, INPUT_TRACE_KEYS)) fail('input_trace', null, 'keys', Object.keys(actual).sort(), Object.keys(reference).sort());
  for (const k of ['format', 'spec_digest', 'step_count', 'version']) if (!Object.is(actual[k], reference[k])) fail(`input_trace.${k}`, null, k, actual[k], reference[k]);
  if (!Array.isArray(actual.mappings) || !Array.isArray(reference.mappings) || actual.mappings.length !== reference.mappings.length) {
    fail('input_trace.mappings', null, 'length', Array.isArray(actual.mappings) ? actual.mappings.length : actual.mappings, Array.isArray(reference.mappings) ? reference.mappings.length : reference.mappings);
    return { ok: false, failures };
  }
  reference.mappings.forEach((r, i) => {
    const a = actual.mappings[i];
    const at = `input_trace.mappings[${i}]`;
    if (!isObj(a) || !isObj(r)) return fail(at, null, 'type', a, r);
    if (keysDiffer(a, INPUT_MAPPING_KEYS) || keysDiffer(r, INPUT_MAPPING_KEYS)) fail(at, r.param_id ?? null, 'keys', Object.keys(a).sort(), Object.keys(r).sort());
    for (const k of ['input_name', 'mapping_id', 'param_id']) if (!Object.is(a[k], r[k])) fail(`${at}.${k}`, r.param_id ?? null, k, a[k], r[k]);
    if (!Array.isArray(a.values) || !Array.isArray(r.values) || a.values.length !== r.values.length) {
      return fail(`${at}.values`, r.param_id, 'length', Array.isArray(a.values) ? a.values.length : a.values, Array.isArray(r.values) ? r.values.length : r.values);
    }
    for (let n = 0; n < r.values.length; n++) {
      if (!withinTolerance(a.values[n], r.values[n], tol)) fail(`${at}.values[${n}]`, r.param_id, 'value', a.values[n], r.values[n], { ...tol, bound: tol.abs + tol.rel * Math.abs(r.values[n]) });
    }
  });
  return { ok: failures.length === 0, failures };
}

/** 不合格 1 件を人が読める 1 行にする（どのパーツ・どの欄・実測値・参照値・許容誤差）。 */
export function formatFailure(f) {
  const show = (v) => (typeof v === 'number' ? String(v) : JSON.stringify(v));
  const tol = f.tolerance ? ` 許容誤差 abs=${f.tolerance.abs} rel=${f.tolerance.rel}（上限 ${f.tolerance.bound}）` : ' 完全一致が必要';
  return `不合格: ${f.path} パーツ=${f.part_id ?? '-'} 欄=${f.field} 実測=${show(f.actual)} 参照=${show(f.reference)}${tol}`;
}
