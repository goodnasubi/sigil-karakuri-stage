// Karakuri 段 2-4: 適合試験（参照実装とブラウザバックエンドの自動比較）の試験。
// 使い方: node browser/test_conformance.mjs <サンプル JSON> <チェッカ> <参照実装> <タイブレーク JSON> <反例仕様 JSON> <未検証仕様 JSON> <物理連鎖 JSON> <物理飽和 JSON>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PHYSICS_SEQUENCES, compareFrames, comparePhysics, comparePlayback, formatFailure, physicsSequenceInput, readParameterTolerance, readPhysicsTolerance, readTolerances, withinTolerance } from './karakuri-conformance.mjs';
import { composeParams, expressionRecord, motionTrace, trackValueAt } from './karakuri-playback.mjs';
import { canonicalSpecJson, createBackend, specDigest } from './karakuri-backend.mjs';
import { backendPhysicsRun, backendPhysicsTrace, gate, paramsAfterPhysics, playbackSteps, referenceExpression, referenceMotion, referencePhysicsTrace, runConformance, runPhysicsConformance, runPlaybackConformance, sampleAssets } from './run_conformance.mjs';

const [samplePath, checker, reference, tiebreakPath, counterexamplePath, unverifiedPath, chainPath, saturatingPath] = process.argv.slice(2);
assert.ok(saturatingPath, '使い方: node test_conformance.mjs <サンプル> <チェッカ> <参照実装> <タイブレーク> <反例仕様> <未検証仕様> <物理連鎖> <物理飽和>');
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

// hair_sway は物理の駆動先で set_params では設定できない（ADR 0003 決定 1）ので、代表点は head_yaw だけにする（駆動先を含めても runner が外す）
const OPTS = { checker, reference, extraParams: [{ head_yaw: 15, hair_sway: 0.5 }, { head_yaw: -12.5, hair_sway: 0.0001 }] };

// ---- 正常系: 参照実装 vs バックエンド -------------------------------------------------------------

test('正常系: サンプル仕様が全パラメータの組で合格する（物理のある仕様の frame の比較は step 0 だけ。step > 0 は物理の適合が見る）', () => {
  const res = runConformance(samplePath, OPTS);
  assert.equal(res.stage, 'compare');
  assert.equal(res.gate.verdict, 'verified');
  assert.equal(res.cases.length, 5 * 1);
  assert.deepEqual([...new Set(res.cases.map((c) => c.steps))], [0]);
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

test('CLI: 合格で終了コード 0（frame と物理の両方の適合試験を流す）', () => {
  const r = spawnSync('node', [RUNNER, samplePath, '--checker', checker, '--reference', reference], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /適合試験 合格/);
  assert.match(r.stdout, /物理の適合試験 合格（20 ケース）/);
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
  // frame の比較に使わない許容誤差（parameter_value・physics_output）を変えても合否は変わらない（physics_output は comparePhysics が使う）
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
    assert.equal(res.cases.length, 5); // 物理のある仕様の frame の比較は step 0 だけ
    assert.ok(res.cases.every((c) => !c.ok), `${name}: 全ケースで不合格`);
  }
});


// ---- 段 3-1: 物理の適合（ADR 0003 決定 1。参照実装の積分記録とバックエンドの物理の状態を、ステップごとに physics_output の許容誤差で比べる） ----

const ptol = readPhysicsTolerance(SAMPLE);
const tmpDir = mkdtempSync(join(tmpdir(), 'karakuri-physics-test-'));
const chainDoc = JSON.parse(readFileSync(chainPath, 'utf8'));
const satDoc = JSON.parse(readFileSync(saturatingPath, 'utf8'));

test('物理の適合: サンプルが規定の入力列 4 種 + ランプ × 長さ 2 種（physics_steps と十倍）× trace・frame で合格する', () => {
  const res = runPhysicsConformance(samplePath, OPTS);
  assert.equal(res.stage, 'compare');
  assert.equal(res.ok, true, JSON.stringify(res.cases.filter((c) => !c.ok).map((c) => [c.label, c.steps, c.failures.slice(0, 2)])));
  const base = SAMPLE.spec.validation.physics_steps;
  assert.equal(res.cases.length, PHYSICS_SEQUENCES.length * 2 * 2);
  assert.deepEqual([...new Set(res.cases.map((c) => c.steps))].sort((a, b) => a - b), [base, base * 10]);
  assert.ok(base * 10 >= 10 * base, '長い列は physics_steps の十倍以上');
  assert.deepEqual(PHYSICS_SEQUENCES, ['step_max', 'step_min', 'impulse_max', 'oscillate_full', 'ramp']);
});

test('物理の適合: 連鎖（物理 A の駆動先が物理 B の入力）も参照実装と一致する（入力は各ステップ開始時点の値の写し）', () => {
  const res = runPhysicsConformance(chainPath, OPTS);
  assert.equal(res.ok, true, JSON.stringify(res.cases.filter((c) => !c.ok).map((c) => [c.label, c.steps, c.failures.slice(0, 2)])));
  // 連鎖が実際に効いている（B の入力は A の変位。固定入力列ではない）
  const tr = backendPhysicsTrace(chainDoc, 20, 'step_max');
  assert.equal(tr.physics.length, 2);
  for (let n = 1; n < 20; n++) assert.equal(tr.physics[1].steps[n].input, tr.physics[0].steps[n - 1].pos, `ステップ ${n} の B の入力は、前のステップの A の変位`);
  assert.equal(tr.physics[1].steps[0].input, 0, 'ステップ 0 の B の入力は駆動先の default（0.0）');
});

test('物理の適合: 参照実装の入力列は仕様の式どおり（ramp は周期 100 の 99 等分、長さに依らず同じ値列）', () => {
  const r = referencePhysicsTrace(reference, samplePath, 250, 'ramp');
  const ins = r.physics[0].steps.map((s) => s.input);
  assert.equal(ins[0], -30);
  assert.equal(ins[99], 30);
  assert.equal(ins[100], -30);
  assert.equal(ins[50], -30 + 60 * (50 / 99));
  const r2 = referencePhysicsTrace(reference, samplePath, 120, 'ramp');
  assert.deepEqual(r2.physics[0].steps.map((s) => s.input), ins.slice(0, 120));
  for (const [seq, want] of [['step_max', 30], ['step_min', -30]]) assert.ok(referencePhysicsTrace(reference, samplePath, 5, seq).physics[0].steps.every((s) => s.input === want));
  assert.deepEqual(referencePhysicsTrace(reference, samplePath, 4, 'impulse_max').physics[0].steps.map((s) => s.input), [30, 0, 0, 0]);
  assert.deepEqual(referencePhysicsTrace(reference, samplePath, 4, 'oscillate_full').physics[0].steps.map((s) => s.input), [30, -30, 30, -30]);
  assert.equal(r.step_count, 250);
  assert.equal(r.sequence, 'ramp');
  assert.deepEqual(Object.keys(r), ['format', 'physics', 'saturations', 'sequence', 'spec_digest', 'step_count', 'version']);
});

test('物理の適合: 参照実装は不正な指定・仕様を閉じて拒否する（使い方の誤りは 2、非有限は 1。出力に積分記録を出さない）', () => {
  const run = (args) => spawnSync(reference, args, { encoding: 'utf8' });
  for (const args of [[samplePath, '--steps', '0'], [samplePath, '--steps', 'x'], [samplePath, '--steps', '3', '--sequence', 'nope'], [samplePath, '--sequence', 'ramp'], [samplePath, '--steps', '3', '--step-count', '1']]) {
    const r = run(args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stdout, /"error":"UsageError"/);
    assert.ok(!r.stdout.includes('karakuri-physics-trace'));
  }
  // 駆動先が重複する仕様（フレーム評価は受理するが、積分は拒否する）
  const dup = signedDoc((s) => { s.physics.push({ ...clone(s.physics[0]), id: 'phys_dup' }); });
  const rd = run([dup, '--steps', '3']);
  assert.equal(rd.status, 2);
  assert.match(rd.stdout, /"error":"InvalidSpec"/);
  assert.match(rd.stdout, /重複/);
  // 積分が非有限になる仕様（入力ゲインが巨大）
  const inf = signedDoc((s) => { s.physics[0].input_gain = 1.7e308; s.physics[0].max_acceleration = 1e308; });
  const ri = run([inf, '--steps', '3']);
  assert.equal(ri.status, 1);
  assert.match(ri.stdout, /"error":"NonFiniteState"/);
  assert.ok(!ri.stdout.includes('"steps"'));
});

/** 仕様を書き換えて再署名し、正規 JSON で一時ファイルへ書く（参照実装・チェッカは正規 JSON を要求する）。 */
function signedDoc(mutate) {
  const doc = clone(SAMPLE);
  mutate(doc.spec, doc);
  doc.digest = specDigest(doc);
  const path = join(tmpDir, `spec-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(path, `{"digest":"${doc.digest}",${canonicalSpecJson(doc).slice(1)}`);
  return path;
}

// 比較器の単体: 同じ記録は合格、許容誤差の境界、意図的破壊（超過・飽和順序の入れ替え・NaN）は不合格
const traceOf = (doc, path, steps, seq) => ({ actual: backendPhysicsTrace(doc, steps, seq), reference: referencePhysicsTrace(reference, path, steps, seq) });

test('物理の許容誤差: 変位・速度・加速度それぞれ、上限の半分のずれは合格、2 倍のずれは不合格（要素ごとの上限 abs + rel*|r|）', () => {
  const { actual, reference: ref } = traceOf(SAMPLE, samplePath, 60, 'oscillate_full');
  assert.equal(comparePhysics(SAMPLE, actual, ref).ok, true);
  for (const [key, field] of [['pos', 'position'], ['vel', 'velocity'], ['acc', 'acceleration']]) {
    for (const step of [0, 7, 59]) {
      const r = ref.physics[0].steps[step][key];
      const b = ptol.abs + ptol.rel * Math.abs(r);
      const within = clone(actual);
      within.physics[0].steps[step][key] = r + b * 0.5;
      assert.equal(comparePhysics(SAMPLE, within, ref).ok, true, `${key}/${step} 範囲内`);
      const beyond = clone(actual);
      beyond.physics[0].steps[step][key] = r + b * 2;
      const res = comparePhysics(SAMPLE, beyond, ref);
      assert.equal(res.ok, false, `${key}/${step} 超過`);
      assert.equal(res.failures.length, 1);
      assert.equal(res.failures[0].field, field);
      assert.equal(res.failures[0].part_id, 'phys_hair_sway');
      assert.equal(res.failures[0].tolerance.abs, ptol.abs);
      assert.match(formatFailure(res.failures[0]), new RegExp(`パーツ=phys_hair_sway 欄=${field}`));
    }
  }
  // 許容誤差は仕様の physics_output だけから読まれる（変えると合否が変わる）
  const off = clone(actual);
  off.physics[0].steps[5].pos += 1e-3;
  assert.equal(comparePhysics(SAMPLE, off, ref).ok, false);
  const loose = clone(SAMPLE);
  loose.spec.conformance.tolerances.physics_output = { abs: 1e-2, rel: 0 };
  assert.equal(comparePhysics(loose, off, ref).ok, true);
  const strict = clone(SAMPLE);
  strict.spec.conformance.tolerances.physics_output = { abs: 0, rel: 0 };
  const tiny = clone(actual);
  tiny.physics[0].steps[5].pos += 1e-12;
  assert.equal(comparePhysics(strict, tiny, ref).ok, false);
  // frame 用の許容誤差（vertex_position）を広げても物理の合否は変わらない
  const wideV = clone(SAMPLE);
  wideV.spec.conformance.tolerances.vertex_position = { abs: 1e9, rel: 1e9 };
  assert.equal(comparePhysics(wideV, off, ref).ok, false);
});

test('物理の意図的破壊: NaN・±Infinity・数値でない値は、許容誤差を極端に広げても不合格', () => {
  const huge = clone(SAMPLE);
  huge.spec.conformance.tolerances.physics_output = { abs: 1e300, rel: 1e300 };
  const { actual, reference: ref } = traceOf(SAMPLE, samplePath, 30, 'step_max');
  assert.equal(comparePhysics(huge, actual, ref).ok, true);
  for (const bad of [NaN, Infinity, -Infinity, null, '1', undefined]) {
    for (const key of ['pos', 'vel', 'acc']) {
      const a = clone(actual);
      a.physics[0].steps[10][key] = bad;
      assert.equal(comparePhysics(huge, a, ref).ok, false, `${key}=${String(bad)}`);
    }
  }
  const r = clone(ref);
  r.physics[0].steps[3].pos = NaN;
  assert.equal(comparePhysics(huge, actual, r).ok, false, '参照側が非有限でも不合格');
});

test('物理の意図的破壊: 飽和の順序を入れ替えた誤実装（x を先に飽和 → v）は、飽和する入力列で不合格になる', () => {
  const dir = tmpDir;
  const doc = satDoc;
  const p = doc.spec.physics[0];
  const range = doc.spec.parameters.find((q) => q.id === p.input_param_id);
  const run = (swap, seq, steps) => {
    const inputs = Array.from({ length: steps }, (_, n) => physicsSequenceInput(seq, n, range.min, range.max));
    const out = [];
    const sats = [];
    let x = 0;
    let v = 0;
    inputs.forEach((u, n) => {
      const clamp = (val, lim, limit) => { if (val > lim) { sats.push({ limit, physics_id: p.id, step: n }); return lim; } if (val < -lim) { sats.push({ limit, physics_id: p.id, step: n }); return -lim; } return val; };
      const a = clamp(((0 - p.stiffness) * x - p.damping * v + p.input_gain * u) / p.mass, p.max_acceleration, 'max_acceleration');
      let nv;
      let nx;
      if (!swap) {
        nv = clamp(v + p.dt * a, p.max_velocity, 'max_velocity');
        nx = clamp(x + p.dt * nv, p.max_displacement, 'max_displacement');
      } else {
        const vr = v + p.dt * a;
        nx = clamp(x + p.dt * vr, p.max_displacement, 'max_displacement');
        nv = clamp(vr, p.max_velocity, 'max_velocity');
      }
      x = nx;
      v = nv;
      out.push({ acc: a, input: u, pos: x, step: n, vel: v });
    });
    return { format: 'karakuri-physics-trace', physics: [{ id: p.id, steps: out }], saturations: sats, sequence: seq, spec_digest: doc.digest, step_count: steps, version: 1 };
  };
  let anyFailed = false;
  for (const seq of PHYSICS_SEQUENCES) {
    const ref = referencePhysicsTrace(reference, saturatingPath, 60, seq);
    assert.equal(comparePhysics(doc, run(false, seq, 60), ref).ok, true, `${seq}: 正しい順序の独立計算は参照実装と一致する`);
    assert.equal(comparePhysics(doc, backendPhysicsTrace(doc, 60, seq), ref).ok, true, `${seq}: バックエンドは飽和も含めて参照実装と一致する`);
    if (!comparePhysics(doc, run(true, seq, 60), ref).ok) anyFailed = true;
  }
  assert.ok(anyFailed, '飽和順序の入れ替えが、少なくとも 1 つの入力列で不合格になる');
  assert.equal(comparePhysics(doc, run(true, 'step_max', 60), referencePhysicsTrace(reference, saturatingPath, 60, 'step_max')).ok, false);
  assert.ok(dir.length > 0);
});

test('物理の適合: 飽和記録（ステップ番号・physics_id・どの上限か）も参照実装と完全一致を求める', () => {
  const ref = referencePhysicsTrace(reference, saturatingPath, 60, 'step_max');
  assert.ok(ref.saturations.length >= 3);
  assert.deepEqual(new Set(ref.saturations.map((s) => s.limit)), new Set(['max_acceleration', 'max_velocity', 'max_displacement']));
  const actual = backendPhysicsTrace(satDoc, 60, 'step_max');
  assert.deepEqual(actual.saturations, ref.saturations);
  assert.equal(comparePhysics(satDoc, actual, ref).ok, true);
  const wide = clone(satDoc);
  wide.spec.conformance.tolerances.physics_output = { abs: 1e9, rel: 1e9 };
  const mutations = {
    drop: (a) => { a.saturations.pop(); },
    extra: (a) => { a.saturations.push({ limit: 'max_velocity', physics_id: a.physics[0].id, step: 59 }); },
    step: (a) => { a.saturations[0].step += 1; },
    limit: (a) => { a.saturations[0].limit = 'max_velocity'; },
    id: (a) => { a.saturations[0].physics_id = 'other'; },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const a = clone(actual);
    mutate(a);
    assert.equal(comparePhysics(wide, a, ref).ok, false, `${name}（許容誤差を広げても完全一致）`);
  }
});

test('物理の適合: 入力値・ステップ番号・件数・物理 ID・step_count・sequence・digest・欄の集合は完全一致（広い許容誤差でも緩まない）', () => {
  const wide = clone(SAMPLE);
  wide.spec.conformance.tolerances.physics_output = { abs: 1e9, rel: 1e9 };
  const { actual, reference: ref } = traceOf(SAMPLE, samplePath, 30, 'ramp');
  const mutations = {
    input: (a) => { a.physics[0].steps[4].input += 1e-12; },
    step: (a) => { a.physics[0].steps[4].step = 5; },
    length: (a) => { a.physics[0].steps.pop(); },
    id: (a) => { a.physics[0].id = 'other'; },
    count: (a) => { a.physics.push(clone(a.physics[0])); },
    step_count: (a) => { a.step_count += 1; },
    sequence: (a) => { a.sequence = 'step_max'; },
    digest: (a) => { a.spec_digest = '0'.repeat(64); },
    extra_key: (a) => { a.extra = 1; },
    extra_step_key: (a) => { a.physics[0].steps[0].jerk = 0; },
    missing_step_key: (a) => { delete a.physics[0].steps[0].acc; },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const a = clone(actual);
    mutate(a);
    assert.equal(comparePhysics(wide, a, ref).ok, false, name);
  }
  // 参照側だけに欄が追加・欠落した場合も不合格
  const r = clone(ref);
  r.extra = 1;
  assert.equal(comparePhysics(wide, clone(actual), r).ok, false);
});

test('物理の適合: 統合の破壊（バックエンドの記録の超過・NaN・入れ替え）は、全入力列・両方の長さで拾われ、範囲内のずれは合格する', () => {
  const within = runPhysicsConformance(samplePath, { ...OPTS, tamper: (a) => { a.physics[0].steps[3].pos += ptol.abs * 0.5; return a; } });
  assert.equal(within.ok, true);
  const tampers = {
    超過: (a) => { a.physics[0].steps[3].vel += 1; return a; },
    NaN: (a) => { a.physics[0].steps[3].acc = NaN; return a; },
    Infinity: (a) => { a.physics[0].steps[3].pos = Infinity; return a; },
    入替: (a) => { [a.physics[0].steps[2], a.physics[0].steps[3]] = [a.physics[0].steps[3], a.physics[0].steps[2]]; return a; },
  };
  for (const [name, tamper] of Object.entries(tampers)) {
    const res = runPhysicsConformance(samplePath, { ...OPTS, tamper });
    assert.equal(res.ok, false, name);
    const traceCases = res.cases.filter((c) => !c.label.startsWith('frame:'));
    assert.equal(traceCases.length, PHYSICS_SEQUENCES.length * 2);
    assert.ok(traceCases.every((c) => !c.ok), `${name}: 全入力列・両方の長さで不合格`);
  }
});

test('物理の適合: 前段ゲート（verified の仕様だけ）。飽和する仕様（チェッカが反例）は比較へ進まない', () => {
  const res = runPhysicsConformance(saturatingPath, OPTS);
  assert.equal(res.stage, 'gate');
  assert.equal(res.ok, false);
  assert.equal(res.cases.length, 0);
  assert.equal(gate(saturatingPath, checker).verdict, 'counterexample');
});

test('物理の適合: step の結果が frame に現れる（参照実装に積分記録から作った駆動先の値を渡した frame と完全に近い一致）', () => {
  const r = referencePhysicsTrace(reference, samplePath, 60, 'oscillate_full');
  const params = paramsAfterPhysics(SAMPLE, r, 'oscillate_full');
  assert.deepEqual(Object.keys(params).sort(), ['hair_sway', 'head_yaw']);
  assert.equal(params.hair_sway, r.physics[0].steps[59].pos);
  const run = backendPhysicsRun(SAMPLE, 60, 'oscillate_full');
  assert.equal(run.frame.step_count, 60);
  // 駆動先が実際に動いている（default のままの frame とは違う）
  const idle = createBackend();
  const h = idle.load(SAMPLE, sampleAssets(SAMPLE)).value;
  assert.notDeepEqual(run.frame.commands, idle.frame(h).value.commands);
});

// ---- チェッカの上限検査と実行部の飽和は、同じ式・同じ順序（ADR 0003 決定 1。飽和前の値が上限を超えたら反例） ----

const KIND_TO_LIMIT = { physics_acceleration_limit: 'max_acceleration', physics_velocity_limit: 'max_velocity', physics_displacement_limit: 'max_displacement' };

test('チェッカと実行部: チェッカの反例（規定の入力列・ステップ番号・上限の種別）の最初のステップで、実行部が同じ上限を飽和させる', () => {
  const cases = {
    加速度: { max_acceleration: 5, max_velocity: 100, max_displacement: 1 },
    速度: { max_acceleration: 1000, max_velocity: 0.1, max_displacement: 1 },
    変位: { max_acceleration: 1000, max_velocity: 100, max_displacement: 0.002 },
  };
  const seen = new Set();
  for (const [name, limits] of Object.entries(cases)) {
    const path = signedDoc((s) => { Object.assign(s.physics[0], limits); });
    const doc = JSON.parse(readFileSync(path, 'utf8'));
    const r = spawnSync(checker, [path], { encoding: 'utf8' });
    assert.equal(r.status, 1, `${name}: ${r.stdout.slice(0, 200)}`);
    const out = JSON.parse(r.stdout);
    const ces = out.counterexamples.filter((c) => KIND_TO_LIMIT[c.kind]);
    assert.ok(ces.length > 0, name);
    for (const ce of ces) {
      const limit = KIND_TO_LIMIT[ce.kind];
      seen.add(limit);
      const run = backendPhysicsRun(doc, ce.step + 1, ce.input_sequence_id);
      const first = run.trace.saturations[0];
      assert.ok(first, `${name}/${ce.input_sequence_id}: 実行部も飽和する`);
      assert.deepEqual({ ...first }, { limit, physics_id: ce.target_id, step: ce.step }, `${name}/${ce.input_sequence_id}: 最初の飽和はチェッカの反例のステップ・種別と一致する`);
      assert.equal(run.trace.saturations.filter((s) => s.step < ce.step).length, 0, '反例より前のステップでは飽和しない');
      // チェッカが記録した飽和前の値は、実行部の物理記録の raw と同じ（同じ式・同じ演算順）
      const logRun = (() => {
        const be = createBackend();
        const h = be.load(doc, sampleAssets(doc)).value;
        const range = doc.spec.parameters.find((q) => q.id === doc.spec.physics[0].input_param_id);
        for (let n = 0; n <= ce.step; n++) {
          be.set_params(h, { [range.id]: physicsSequenceInput(ce.input_sequence_id, n, range.min, range.max) });
          be.step(h, doc.spec.step_dt);
        }
        return h.physics_log;
      })();
      const entry = logRun.find((e) => e.step === ce.step && e.limit === limit);
      assert.ok(entry, '物理記録に反例と同じステップ・上限がある');
      assert.equal(entry.raw, ce.observed * (limit === 'max_displacement' && ce.state.position < 0 ? -1 : 1) * (ce.kind === 'physics_acceleration_limit' ? Math.sign(ce.state.acceleration) : ce.kind === 'physics_velocity_limit' ? Math.sign(ce.state.velocity) : 1), '飽和前の値（符号つき）が一致する');
      assert.equal(entry.bound, ce.limit);
    }
  }
  assert.deepEqual([...seen].sort(), ['max_acceleration', 'max_displacement', 'max_velocity'], '3 種の上限すべてを確かめた');
});

test('チェッカと実行部: verified の仕様は、規定の入力列 4 種（validation.physics_steps）で実行部が飽和しない', () => {
  assert.equal(gate(samplePath, checker).verdict, 'verified');
  for (const seq of ['step_max', 'step_min', 'impulse_max', 'oscillate_full']) {
    assert.deepEqual(backendPhysicsTrace(SAMPLE, SAMPLE.spec.validation.physics_steps, seq).saturations, [], seq);
  }
});


// ---- レビュー対応: 入力範囲が 0 を含まないときの impulse_max、物理記録の上限（1024 件）と適合 ----

test('impulse_max の静止値は 0 を入力パラメータの宣言範囲に収めた値（範囲が 0 を含まなくてもハーネスが set_params で落ちない）', () => {
  assert.equal(physicsSequenceInput('impulse_max', 0, 5, 30), 30);
  assert.equal(physicsSequenceInput('impulse_max', 1, 5, 30), 5);
  assert.equal(physicsSequenceInput('impulse_max', 1, -30, -5), -5);
  assert.equal(physicsSequenceInput('impulse_max', 1, -30, 30), 0);
  const path = signedDoc((s) => {
    const q = s.parameters.find((x) => x.id === 'head_yaw');
    q.min = 5;
    q.default = 5;
    s.expressions = []; // head_yaw の範囲が変わると表情・モーションの値が範囲外になる。この試験は物理の入力列だけを見る
    s.motions = [];
  });
  const doc = JSON.parse(readFileSync(path, 'utf8'));
  for (const seq of PHYSICS_SEQUENCES) {
    const r = referencePhysicsTrace(reference, path, 40, seq);
    const a = backendPhysicsTrace(doc, 40, seq);
    assert.equal(comparePhysics(doc, a, r).ok, true, seq);
  }
  const r = referencePhysicsTrace(reference, path, 4, 'impulse_max');
  assert.deepEqual(r.physics[0].steps.map((s) => s.input), [30, 5, 5, 5]);
  // チェッカの入力列も同じ静止値（verified のまま。範囲外の入力で積分しない）
  assert.notEqual(spawnSync(checker, [path], { encoding: 'utf8' }).status, 2);
});

test('物理記録の上限（1024 件）: 古い飽和が落ちても、seq から落ちた件数と総数を求めて保持範囲を完全一致で比べられる', () => {
  const ref = referencePhysicsTrace(reference, saturatingPath, 700, 'step_max');
  assert.ok(ref.saturations.length > 1024, `参照の飽和が 1024 件を超える（${ref.saturations.length}）`);
  const run = backendPhysicsRun(satDoc, 700, 'step_max');
  assert.equal(run.trace.saturations.length, 1024);
  assert.ok(run.saturation_offset > 0);
  assert.equal(run.saturation_total, ref.saturations.length);
  assert.equal(run.saturation_offset + run.trace.saturations.length, ref.saturations.length);
  // 整列せずに比べると（積分が一致していても）不合格になる。整列すれば合格
  assert.equal(comparePhysics(satDoc, run.trace, ref).ok, false);
  const aligned = { ...ref, saturations: ref.saturations.slice(run.saturation_offset) };
  assert.equal(comparePhysics(satDoc, run.trace, aligned).ok, true);
  // 保持範囲の中身が違えば整列後も不合格
  const bad = clone(run.trace);
  bad.saturations[10].step += 1;
  assert.equal(comparePhysics(satDoc, bad, aligned).ok, false);
});

// ---- 段 3-2: 表情・モーション再生の適合（参照実装 --expression / --motion と再生モジュールを tolerances.parameter_value で比べる） ----

test('再生の適合: サンプルの全表情・全モーションが合格する（周期 3 倍超・周期の境目・set_params を通した frame も一致）', () => {
  const res = runPlaybackConformance(samplePath, { checker, reference });
  assert.equal(res.stage, 'compare');
  assert.equal(res.gate.verdict, 'verified');
  assert.ok(res.ok, JSON.stringify(res.cases.filter((c) => !c.ok)));
  const labels = res.cases.map((c) => c.label);
  for (const l of ['expression:calm', 'expression:sleepy', 'motion:nod', 'motion:sweep', 'motion-frame:nod@40', 'motion-frame:sweep@30']) assert.ok(labels.includes(l), l);
  const nod = SAMPLE.spec.motions.find((m) => m.id === 'nod');
  assert.ok(playbackSteps(nod) > 3 * nod.duration_steps, 'ループの境目を 3 回以上またぐ');
});

test('再生の適合: 前段ゲートで verified でない仕様は拒否する', () => {
  const res = runPlaybackConformance(counterexamplePath, { checker, reference });
  assert.equal(res.stage, 'gate');
  assert.equal(res.ok, false);
  assert.deepEqual(res.cases, []);
});

test('再生の適合: 許容誤差は parameter_value だけから読む。判定は |a-r| <= abs + rel*|r| で、非有限は無条件で不合格', () => {
  assert.deepEqual(readParameterTolerance(SAMPLE), SAMPLE.spec.conformance.tolerances.parameter_value);
  const bad = clone(SAMPLE);
  bad.spec.conformance.tolerances.parameter_value.abs = -1;
  assert.throws(() => readParameterTolerance(bad));
  const tol = SAMPLE.spec.conformance.tolerances.parameter_value;
  const r = motionTrace(SAMPLE, 'nod', 50);
  assert.equal(comparePlayback(SAMPLE, 'motion', clone(r), clone(r)).ok, true);
  // 許容誤差の内側のずれは合格、外側は不合格（値 v のずれ d が abs + rel*|v| を超えるか）
  const v = r.tracks[0].values[12];
  const inside = clone(r);
  inside.tracks[0].values[12] = v + (tol.abs + tol.rel * Math.abs(v)) * 0.5;
  const outside = clone(r);
  outside.tracks[0].values[12] = v + (tol.abs + tol.rel * Math.abs(v)) * 2 + 1e-9;
  assert.equal(comparePlayback(SAMPLE, 'motion', inside, r).ok, tol.abs + tol.rel > 0);
  const c = comparePlayback(SAMPLE, 'motion', outside, r);
  assert.equal(c.ok, false);
  assert.equal(c.failures[0].path, 'playback.tracks[0].values[12]');
  assert.equal(c.failures[0].part_id, r.tracks[0].param_id);
  assert.ok(formatFailure(c.failures[0]).includes('不合格'));
  for (const nonFinite of [NaN, Infinity, -Infinity, null, '1', undefined]) {
    const m = clone(r);
    m.tracks[1].values[3] = nonFinite;
    assert.equal(comparePlayback(SAMPLE, 'motion', m, r).ok, false, String(nonFinite));
    assert.equal(comparePlayback(SAMPLE, 'motion', r, m).ok, false, `参照側 ${String(nonFinite)}`);
  }
});

test('再生の適合: 変異（ループの剰余の誤り・1 ステップのずれ・保持の誤り・値の欠け・版・ID・param_id の食い違い）を検出する', () => {
  const nod = SAMPLE.spec.motions.find((m) => m.id === 'nod');
  const n = playbackSteps(nod);
  const ref = referenceMotion(reference, samplePath, 'nod', n);
  const good = motionTrace(SAMPLE, 'nod', n);
  assert.equal(comparePlayback(SAMPLE, 'motion', good, ref).ok, true);
  const mutants = {
    'ループの剰余を duration_steps + 1 にした': (m) => { const keys = SAMPLE.spec.motions[0].tracks[1].keys; m.tracks[1].values = m.tracks[1].values.map((_, k) => trackValueAt(keys, k % (nod.duration_steps + 1))); },
    '1 ステップ遅れた': (m) => { m.tracks[1].values.unshift(m.tracks[1].values[0]); m.tracks[1].values.pop(); },
    '先頭キーより前を 0 にした': (m) => { m.tracks[0].values[0] = 0; },
    '最終キー以降の保持を誤った': (m) => { m.tracks[0].values[nod.duration_steps - 1] = 0.5; },
    '値が 1 個足りない': (m) => { m.tracks[0].values.pop(); },
    'トラックが 1 本足りない': (m) => { m.tracks.pop(); },
    'param_id が違う': (m) => { m.tracks[0].param_id = 'hair_sway'; },
    'motion_id が違う': (m) => { m.motion_id = 'sweep'; },
    'step_count が違う': (m) => { m.step_count += 1; },
    '版が違う': (m) => { m.version = 2; },
    'spec_digest が違う': (m) => { m.spec_digest = '0'.repeat(64); },
    '余分な欄': (m) => { m.extra = 1; },
  };
  for (const [name, mutate] of Object.entries(mutants)) {
    const m = clone(good);
    mutate(m);
    assert.equal(comparePlayback(SAMPLE, 'motion', m, ref).ok, false, name);
  }
  // 参照実装が同じ位置で別の値を返したときも検出する（参照側の改ざんではなく、比較器が両側から見ていることの確認）
  const r2 = clone(ref);
  r2.tracks[0].values[nod.duration_steps] += 1;
  assert.equal(comparePlayback(SAMPLE, 'motion', good, r2).ok, false);
});

test('再生の適合: 表情の値の食い違いを検出し、再生モジュールの出力は参照実装と一致する', () => {
  for (const e of SAMPLE.spec.expressions) {
    const ref = referenceExpression(reference, samplePath, e.id);
    const good = expressionRecord(SAMPLE, e.id);
    assert.equal(comparePlayback(SAMPLE, 'expression', good, ref).ok, true, e.id);
    const m = clone(good);
    m.values[0].value += 0.01;
    assert.equal(comparePlayback(SAMPLE, 'expression', m, ref).ok, false);
    const m2 = clone(good);
    m2.values.pop();
    assert.equal(comparePlayback(SAMPLE, 'expression', m2, ref).ok, false);
    const m3 = clone(good);
    m3.values[0].value = NaN;
    assert.equal(comparePlayback(SAMPLE, 'expression', m3, ref).ok, false);
  }
  assert.throws(() => comparePlayback(SAMPLE, 'nope', {}, {}));
});

test('再生の適合: ランナーの tamper（再生モジュールの出力の書き換え）は不合格になり、どのモーションのどの値かが分かる', () => {
  const res = runPlaybackConformance(samplePath, {
    checker,
    reference,
    tamper: (rec, info) => {
      if (info.label === 'motion:sweep') rec.tracks[0].values[30] += 1e-3; // 周期の終端（duration_steps）の値だけ崩す
      return rec;
    },
  });
  assert.equal(res.ok, false);
  const bad = res.cases.filter((c) => !c.ok);
  assert.deepEqual(bad.map((c) => c.label), ['motion:sweep']);
  assert.equal(bad[0].failures[0].path, 'playback.tracks[0].values[30]');
});

test('再生の適合: 再生した値は物理の駆動先を含まず、複数ステップの合成が範囲内で、境界の set_params を毎ステップ通る', () => {
  const be = createBackend();
  const l = be.load(SAMPLE, sampleAssets(SAMPLE));
  assert.ok(l.ok);
  for (let k = 0; k < 200; k++) {
    const params = composeParams(SAMPLE, { expression: k % 2 === 0 ? 'calm' : 'sleepy', motion: k % 3 === 0 ? 'nod' : 'sweep' }, k);
    assert.equal('hair_sway' in params, false);
    assert.ok(be.set_params(l.value, params).ok, `k=${k}`);
    assert.ok(be.step(l.value, SAMPLE.spec.step_dt).ok);
  }
  assert.deepEqual(l.value.rejection_log, []);
});

console.log(`conformance: ${passed} tests passed`);
