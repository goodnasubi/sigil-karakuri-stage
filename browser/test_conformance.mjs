// Karakuri 段 2-4: 適合試験（参照実装とブラウザバックエンドの自動比較）の試験。
// 使い方: node browser/test_conformance.mjs <サンプル JSON> <チェッカ> <参照実装> <タイブレーク JSON> <反例仕様 JSON> <未検証仕様 JSON>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { compareFrames, formatFailure, readTolerances, withinTolerance } from './karakuri-conformance.mjs';
import { createBackend, specDigest } from './karakuri-backend.mjs';
import { gate, runConformance, sampleAssets } from './run_conformance.mjs';

const [samplePath, checker, reference, tiebreakPath, counterexamplePath, unverifiedPath] = process.argv.slice(2);
assert.ok(unverifiedPath, '使い方: node test_conformance.mjs <サンプル> <チェッカ> <参照実装> <タイブレーク> <反例仕様> <未検証仕様>');
const SAMPLE = JSON.parse(readFileSync(samplePath, 'utf8'));
const RUNNER = fileURLToPath(new URL('./run_conformance.mjs', import.meta.url));
const clone = (v) => structuredClone(v);

let passed = 0;
function test(name, fn) {
  try {
    fn();
  } catch (e) {
    console.error(`FAIL: ${name}`);
    throw e;
  }
  passed += 1;
  console.log(`ok: ${name}`);
}

const OPTS = { checker, reference, extraParams: [{ head_yaw: 15, hair_sway: 0.5 }, { head_yaw: -12.5, hair_sway: 0.0001 }] };

// ---- 正常系: 参照実装 vs バックエンド -------------------------------------------------------------

test('正常系: サンプル仕様が全パラメータの組 × ステップ数 0・1・5 で合格する', () => {
  const res = runConformance(samplePath, OPTS);
  assert.equal(res.stage, 'compare');
  assert.equal(res.gate.verdict, 'verified');
  assert.equal(res.cases.length, 5 * 3);
  for (const c of res.cases) assert.deepEqual(c.failures, [], `${c.label}/${c.steps}`);
  assert.equal(res.ok, true);
});

test('正常系: タイブレークが効く仕様（draw_order 同点）も合格し、順序が part_z, part_a, part_b になる', () => {
  const res = runConformance(tiebreakPath, { checker, reference, extraParams: [{ head_yaw: 30 }] });
  assert.equal(res.ok, true, JSON.stringify(res.cases.filter((c) => !c.ok)));
  const spec = JSON.parse(readFileSync(tiebreakPath, 'utf8'));
  const be = createBackend();
  const h = be.load(spec, sampleAssets(spec)).value;
  be.set_params(h, { head_yaw: 30 });
  assert.deepEqual(be.frame(h).value.commands.map((c) => c.part_id), ['part_z', 'part_a', 'part_b']);
});

test('CLI: 合格で終了コード 0', () => {
  const r = spawnSync('node', [RUNNER, samplePath, '--checker', checker, '--reference', reference], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /適合試験 合格/);
});

// ---- 前段ゲート -----------------------------------------------------------------------------------

test('前段ゲート: verified の仕様だけを通し、counterexample（終了コード 1）・unverified（終了コード 2）は拒否する', () => {
  assert.deepEqual(gate(samplePath, checker), { ok: true, exit_code: 0, verdict: 'verified' });
  assert.deepEqual(gate(counterexamplePath, checker), { ok: false, exit_code: 1, verdict: 'counterexample' });
  assert.deepEqual(gate(unverifiedPath, checker), { ok: false, exit_code: 2, verdict: 'unverified' });
  for (const p of [counterexamplePath, unverifiedPath]) {
    const res = runConformance(p, OPTS);
    assert.equal(res.ok, false);
    assert.equal(res.stage, 'gate');
    assert.equal(res.cases.length, 0, '比較へ進んではならない');
  }
});

test('前段ゲート: CLI は拒否で終了コード 2、チェッカが存在しない場合も通さない', () => {
  for (const p of [counterexamplePath, unverifiedPath]) {
    const r = spawnSync('node', [RUNNER, p, '--checker', checker, '--reference', reference], { encoding: 'utf8' });
    assert.equal(r.status, 2, r.stdout);
    assert.match(r.stdout, /適合試験を拒否/);
  }
  assert.equal(gate(samplePath, '/nonexistent/checker').ok, false);
});

// ---- 意図的破壊ケース（バックエンド出力を複製して書き換え、不合格になることを確かめる） ---------------

const tol = readTolerances(SAMPLE);
// 参照側の出力を 1 件取り出して、書き換え対象の複製に使う
function refFrame(stepCount = 0) {
  const be = createBackend();
  const h = be.load(SAMPLE, sampleAssets(SAMPLE)).value;
  for (let i = 0; i < stepCount; i++) be.step(h, SAMPLE.spec.step_dt);
  return be.frame(h).value;
}
const R = refFrame();
const bound = (r, t) => t.abs + t.rel * Math.abs(r);

test('許容誤差の境界: 頂点座標が許容誤差の半分ずれは合格、2 倍ずれは不合格（要素ごとの上限 abs + rel*|r|）', () => {
  for (const [ci, c] of R.commands.entries()) {
    for (const [vi, v] of c.vertices.entries()) {
      for (const k of [0, 1]) {
        const b = bound(v[k], tol.vertex_position);
        const within = clone(R);
        within.commands[ci].vertices[vi][k] = v[k] + b * 0.5;
        assert.equal(compareFrames(SAMPLE, within, R).ok, true, `範囲内 ${ci}/${vi}/${k}`);
        const beyond = clone(R);
        beyond.commands[ci].vertices[vi][k] = v[k] + b * 2;
        const res = compareFrames(SAMPLE, beyond, R);
        assert.equal(res.ok, false, `超過 ${ci}/${vi}/${k}`);
        assert.equal(res.failures.length, 1);
        const f = res.failures[0];
        assert.equal(f.part_id, c.part_id);
        assert.equal(f.field, k === 0 ? 'vertex.x' : 'vertex.y');
        assert.equal(f.reference, v[k]);
        assert.equal(f.tolerance.abs, tol.vertex_position.abs);
        assert.match(formatFailure(f), new RegExp(`パーツ=${c.part_id} 欄=vertex`));
      }
    }
  }
});

test('許容誤差の境界: 厳密に上限ちょうどは合格、上限を超えると不合格（二進で正確な数で確認）', () => {
  const spec = clone(SAMPLE);
  spec.spec.conformance.tolerances.vertex_position = { abs: 0.25, rel: 0.5 };
  // r = 2 → 上限 0.25 + 0.5*2 = 1.25。a = 3.25 は差がちょうど 1.25
  const t = readTolerances(spec).vertex_position;
  assert.equal(withinTolerance(3.25, 2, t), true);
  assert.equal(withinTolerance(3.5, 2, t), false);
  assert.equal(withinTolerance(0.75, 2, t), true);
  assert.equal(withinTolerance(0.5, 2, t), false);
  assert.equal(withinTolerance(0.25, 0, t), true, 'r=0 のとき上限は abs だけ');
  assert.equal(withinTolerance(0.5, 0, t), false);
});

test('許容誤差超過: draw_order（実効描画順）をずらした複製は不合格、判定は仕様の draw_order 許容誤差による', () => {
  const dt = tol.draw_order;
  const shift = 1e-9;
  assert.ok(shift > bound(R.commands[1].draw_order, dt), '仕様の許容誤差より大きいずれ（サンプルは 0.0 の完全一致）');
  const a = clone(R);
  a.commands[1].draw_order += shift;
  const res = compareFrames(SAMPLE, a, R);
  assert.equal(res.ok, false);
  assert.equal(res.failures[0].field, 'draw_order');
  assert.equal(res.failures[0].part_id, R.commands[1].part_id);
});

test('描画順入替: commands の順序を入れ替えた複製は、数値が各要素で一致していても不合格', () => {
  const a = clone(R);
  [a.commands[0], a.commands[1]] = [a.commands[1], a.commands[0]];
  const res = compareFrames(SAMPLE, a, R);
  assert.equal(res.ok, false);
  assert.ok(res.failures.some((f) => f.field === 'part_id' && f.path === 'commands[0].part_id'));
  // 許容誤差を極端に広げても順序の完全一致は緩まない
  const wide = clone(SAMPLE);
  wide.spec.conformance.tolerances.vertex_position = { abs: 1e9, rel: 1e9 };
  wide.spec.conformance.tolerances.draw_order = { abs: 1e9, rel: 1e9 };
  assert.equal(compareFrames(wide, a, R).ok, false);
  // 全件を逆順にしても不合格
  const rev = clone(R);
  rev.commands.reverse();
  assert.equal(compareFrames(SAMPLE, rev, R).ok, false);
});

test('NaN・±Infinity: 頂点座標・draw_order のどれが非有限でも、許容誤差に関わらず不合格', () => {
  const huge = clone(SAMPLE);
  huge.spec.conformance.tolerances.vertex_position = { abs: 1e300, rel: 1e300 };
  huge.spec.conformance.tolerances.draw_order = { abs: 1e300, rel: 1e300 };
  for (const bad of [NaN, Infinity, -Infinity]) {
    for (const [name, mutate] of [
      ['頂点 x', (f) => { f.commands[0].vertices[0][0] = bad; }],
      ['頂点 y', (f) => { f.commands[2].vertices[3][1] = bad; }],
      ['draw_order', (f) => { f.commands[1].draw_order = bad; }],
    ]) {
      const a = clone(R);
      mutate(a);
      for (const spec of [SAMPLE, huge]) {
        const res = compareFrames(spec, a, R);
        assert.equal(res.ok, false, `${name}=${bad}`);
        assert.equal(res.failures.length, 1);
      }
    }
  }
  // 参照値が非有限でも不合格（a が有限でも）
  const r = clone(R);
  r.commands[0].vertices[0][0] = NaN;
  assert.equal(compareFrames(huge, clone(R), r).ok, false);
  // 数値でない値（null・文字列）も不合格
  for (const bad of [null, '1', undefined]) {
    const a = clone(R);
    a.commands[0].vertices[0][0] = bad;
    assert.equal(compareFrames(huge, a, R).ok, false);
  }
});

test('完全一致の欄: opacity・uvs・triangles・asset_id・asset_sha256・spec_digest・step_count・件数・欄の集合は 1 つでも違えば不合格', () => {
  const mutations = {
    opacity: (f) => { f.commands[0].opacity = f.commands[0].opacity - 1e-12; },
    uvs: (f) => { f.commands[0].uvs[0][0] += 1e-12; },
    triangles: (f) => { f.commands[0].triangles[0] = [0, 2, 1]; },
    asset_id: (f) => { f.commands[0].asset_id = 'other'; },
    asset_sha256: (f) => { f.commands[0].asset_sha256 = '0'.repeat(64); },
    spec_digest: (f) => { f.spec_digest = '0'.repeat(64); },
    step_count: (f) => { f.step_count += 1; },
    length: (f) => { f.commands.pop(); },
    extra_command: (f) => { f.commands.push(clone(f.commands[0])); },
    extra_key: (f) => { f.commands[0].tint = 1; },
    extra_frame_key: (f) => { f.extra = 1; },
    vertices_length: (f) => { f.commands[0].vertices.pop(); },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const a = clone(R);
    mutate(a);
    assert.equal(compareFrames(SAMPLE, a, R).ok, false, name);
  }
  // 広い許容誤差でも完全一致欄は緩まない
  const wide = clone(SAMPLE);
  wide.spec.conformance.tolerances.vertex_position = { abs: 1e9, rel: 1e9 };
  wide.spec.conformance.tolerances.draw_order = { abs: 1e9, rel: 1e9 };
  for (const name of ['opacity', 'uvs', 'triangles']) {
    const a = clone(R);
    mutations[name](a);
    assert.equal(compareFrames(wide, a, R).ok, false, `広い許容誤差でも ${name}`);
  }
});

test('欄の集合: 参照側だけに欄が追加・欠落した場合も不合格（実測側のみの検査にならない）', () => {
  const cases = {
    参照のフレーム直下に追加: (r) => { r.extra = 1; },
    参照のコマンドに追加: (r) => { r.commands[0].tint = 1; },
    参照のフレーム欄の欠落: (r) => { delete r.step_count; },
    参照のコマンド欄の欠落: (r) => { delete r.commands[0].uvs; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const r = clone(R);
    mutate(r);
    const res = compareFrames(SAMPLE, clone(R), r);
    assert.equal(res.ok, false, name);
    assert.ok(res.failures.some((f) => f.field === 'keys' || f.field === 'step_count' || f.field === 'uvs'), name);
  }
});

test('不合格の出力: 全件を集め、パーツ・欄・実測値・参照値・許容誤差を含む。比較は不合格を取りこぼさない', () => {
  const a = clone(R);
  a.commands[0].vertices[0][0] += 1;
  a.commands[1].vertices[2][1] -= 1;
  a.commands[2].draw_order += 1;
  const res = compareFrames(SAMPLE, a, R);
  assert.equal(res.failures.length, 3);
  const lines = res.failures.map(formatFailure);
  assert.match(lines[0], /commands\[0\]\.vertices\[0\]\[0\].*パーツ=part_face.*実測=.*参照=.*許容誤差 abs=/);
  assert.deepEqual(res.failures.map((f) => f.part_id), [R.commands[0].part_id, R.commands[1].part_id, R.commands[2].part_id]);
});

// ---- 許容誤差は仕様の conformance 節だけから読まれる ------------------------------------------------

test('許容誤差の出所: 仕様の conformance 節を変えると同じ出力でも合否が変わる（比較器単体の確認）', () => {
  const a = clone(R);
  a.commands[0].vertices[0][0] += 1e-5; // サンプルの許容誤差（abs 1e-4）以内
  assert.equal(compareFrames(SAMPLE, a, R).ok, true);
  const strict = clone(SAMPLE);
  strict.spec.conformance.tolerances.vertex_position = { abs: 0, rel: 0 };
  assert.equal(compareFrames(strict, a, R).ok, false, '許容誤差 0 では不合格');
  const loose = clone(SAMPLE);
  loose.spec.conformance.tolerances.vertex_position = { abs: 1, rel: 0 };
  const b = clone(R);
  b.commands[0].vertices[0][0] += 0.5;
  assert.equal(compareFrames(SAMPLE, b, R).ok, false);
  assert.equal(compareFrames(loose, b, R).ok, true, '許容誤差を 1 へ広げると合格');
  // draw_order も同様
  const d = clone(R);
  d.commands[0].draw_order += 1e-7;
  assert.equal(compareFrames(SAMPLE, d, R).ok, false);
  const dloose = clone(SAMPLE);
  dloose.spec.conformance.tolerances.draw_order = { abs: 1e-6, rel: 0 };
  assert.equal(compareFrames(dloose, d, R).ok, true);
  // 使わない許容誤差（parameter_value・physics_output）を変えても合否は変わらない（段 2 では比較対象が無い）
  const unused = clone(SAMPLE);
  unused.spec.conformance.tolerances.parameter_value = { abs: 1e9, rel: 1e9 };
  unused.spec.conformance.tolerances.physics_output = { abs: 1e9, rel: 1e9 };
  assert.equal(compareFrames(unused, b, R).ok, false);
});

test('許容誤差の出所: 比較器は不正な許容誤差の仕様を拒否する（暗黙の既定値を持たない）', () => {
  for (const bad of [undefined, null, { abs: -1, rel: 0 }, { abs: NaN, rel: 0 }, { abs: 0 }]) {
    const spec = clone(SAMPLE);
    spec.spec.conformance.tolerances.vertex_position = bad;
    assert.throws(() => compareFrames(spec, R, R), /tolerances/);
  }
  const noConf = clone(SAMPLE);
  delete noConf.spec.conformance;
  assert.throws(() => compareFrames(noConf, R, R), /tolerances/);
});

test('ダイジェストとの関係: 許容誤差を書き換えた仕様は、バックエンド load がダイジェスト不一致で拒否する（再署名すれば受理）', () => {
  const be = createBackend();
  const tampered = clone(SAMPLE);
  tampered.spec.conformance.tolerances.vertex_position = { abs: 1, rel: 1 };
  const r = be.load(tampered, sampleAssets(SAMPLE));
  assert.equal(r.ok, false);
  assert.equal(r.error.type, 'LoadError');
  const resigned = clone(tampered);
  resigned.digest = specDigest(resigned);
  assert.equal(be.load(resigned, sampleAssets(resigned)).ok, true);
  assert.notEqual(resigned.digest, SAMPLE.digest, '許容誤差の変更はダイジェストに表れる');
});

// ---- 統合経路での不合格（バックエンド出力をランナーの比較前に書き換える） ----------------------------

test('統合: バックエンド出力の改ざん（超過・入替・NaN）は全パラメータ・ステップで拾われ、範囲内のずれは合格する', () => {
  const within = runConformance(samplePath, { ...OPTS, steps: [0, 5], tamper: (f) => { f.commands[0].vertices[0][0] += tol.vertex_position.abs * 0.5; return f; } });
  assert.equal(within.ok, true);
  const tampers = {
    超過: (f) => { f.commands[2].vertices[1][1] += 1; return f; },
    入替: (f) => { [f.commands[0], f.commands[1]] = [f.commands[1], f.commands[0]]; return f; },
    NaN: (f) => { f.commands[1].vertices[0][0] = NaN; return f; },
    Infinity: (f) => { f.commands[1].draw_order = Infinity; return f; },
  };
  for (const [name, tamper] of Object.entries(tampers)) {
    const res = runConformance(samplePath, { ...OPTS, steps: [0, 5], tamper });
    assert.equal(res.ok, false, name);
    assert.equal(res.cases.length, 5 * 2);
    assert.ok(res.cases.every((c) => !c.ok), `${name}: 全ケースで不合格`);
  }
});

console.log(`conformance: ${passed} tests passed`);
