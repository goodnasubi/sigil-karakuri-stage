// Karakuri 段 2-4: 適合試験の比較器（外部依存なし・Node.js 固有 API なしの ES module）。
// 参照実装の FrameDrawList（r）とバックエンドの FrameDrawList（a）を、仕様の `conformance` 節の許容誤差だけで比べる。
// 許容誤差はここにも呼び出し側にも持たない。ADR 0002 決定 3: |a - r| <= abs + rel * |r|。a か r が非有限なら無条件で不合格。
//
// 比べるもの:
//   許容誤差つき : commands[i].vertices の各座標（tolerances.vertex_position）、commands[i].draw_order（tolerances.draw_order）
//   完全一致     : spec_digest、step_count、commands の件数と順序、part_id、asset_id、asset_sha256、opacity、uvs、triangles、欄の集合
// tolerances.parameter_value と tolerances.physics_output は使わない。FrameDrawList にパラメータ値・物理出力が現れない
// 段 2 では比べる対象が無い（段 3 の物理適合が同じ形式で使う）。比較対象をここで発明しない。

const TOLERANCE_NAMES = ['vertex_position', 'draw_order'];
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

/** 不合格 1 件を人が読める 1 行にする（どのパーツ・どの欄・実測値・参照値・許容誤差）。 */
export function formatFailure(f) {
  const show = (v) => (typeof v === 'number' ? String(v) : JSON.stringify(v));
  const tol = f.tolerance ? ` 許容誤差 abs=${f.tolerance.abs} rel=${f.tolerance.rel}（上限 ${f.tolerance.bound}）` : ' 完全一致が必要';
  return `不合格: ${f.path} パーツ=${f.part_id ?? '-'} 欄=${f.field} 実測=${show(f.actual)} 参照=${show(f.reference)}${tol}`;
}
