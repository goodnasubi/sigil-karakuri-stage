// Karakuri 段 3-3: 入力適用の層（browser/karakuri-input.mjs）・口パク／顔追従の入力写像・適合・静的プライバシー・優先順位の試験。
// 使い方: node browser/test_input.mjs <サンプル JSON> <チェッカ> <参照実装> <物理駆動先への入力写像の反例 JSON>
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as backend from './karakuri-backend.mjs';
import { compareInputTrace } from './karakuri-conformance.mjs';
import { applyInputs, createInputLayer, evalInputMapping, inputTrace } from './karakuri-input.mjs';
import { composeParams, expressionValues, motionValues } from './karakuri-playback.mjs';
import { linspaceSeries, referenceInputTrace, runInputConformance, sampleAssets } from './run_conformance.mjs';

const [samplePath, checker, reference, drivenPath] = process.argv.slice(2);
assert.ok(drivenPath, '使い方: node test_input.mjs <サンプル> <チェッカ> <参照実装> <反例 JSON>');
const SAMPLE = JSON.parse(readFileSync(samplePath, 'utf8'));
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

const SAMPLE_FREE = (() => {
  const s = clone(SAMPLE);
  s.spec.physics = []; // 物理の駆動先 hair_sway を set_params で触れる版（段 2・3-2 の試験と同じ）
  s.digest = backend.specDigest(s);
  return s;
})();

test('版と境界: karakuri-spec は v3 のまま、境界 4 呼び出しの名前は変わらない', () => {
  assert.equal(SAMPLE.version, 3);
  for (const fn of ['load', 'set_params', 'step', 'frame']) assert.equal(typeof backend[fn], 'function', fn);
  assert.equal(backend.load.length, 2);
  assert.equal(backend.set_params.length, 2);
  assert.equal(backend.step.length, 2);
  assert.equal(backend.frame.length, 1);
  assert.ok(!('play_motion' in backend) && !('apply_inputs' in backend), '境界に再生・入力適用の呼び出しを足さない');
});

test('口パク: 開き度スカラー mouth_open_level [0, 1] が mouth_open へ区分線形に写る', () => {
  const m = SAMPLE.spec.input_mappings.find((x) => x.input_name === 'mouth_open_level');
  assert.deepEqual([m.input_min, m.input_max, m.target_param_id], [0, 1, 'mouth_open']);
  const v = (x) => applyInputs(SAMPLE, { mouth_open_level: x }).value.mouth_open;
  assert.equal(v(0), 0);
  assert.equal(v(0.5), 0.7);
  assert.equal(v(1), 1);
  assert.ok(Math.abs(v(0.25) - 0.35) < 1e-12);
  assert.ok(Math.abs(v(0.75) - 0.85) < 1e-12);
  assert.equal(evalInputMapping(m, 2), 1); // 写像単体はキー範囲外を端の値で保つ（入力範囲の検査は applyInputs が持つ）
});

test('顔追従: マウス位置 pointer_x [-1, 1] が head_yaw へ写る。camera_head_x（トラッカー数値）も同じ規則', () => {
  const y = (name, x) => applyInputs(SAMPLE, { [name]: x }).value.head_yaw;
  for (const name of ['pointer_x', 'camera_head_x']) {
    assert.equal(y(name, -1), -30);
    assert.equal(y(name, 0), 0);
    assert.equal(y(name, 0.5), 15);
    assert.equal(y(name, 1), 30);
  }
  // 口パクと顔追従は別の駆動先なので同時に与えられる
  const both = applyInputs(SAMPLE, { pointer_x: 0.5, mouth_open_level: 1 });
  assert.deepEqual(both, { ok: true, value: { head_yaw: 15, mouth_open: 1 } });
});

test('拒否: 範囲外・NaN・±Infinity・数値でない値・未知の入力名は部分適用せず全件列挙して拒否し、拒否ログに残る', () => {
  const layer = createInputLayer(SAMPLE);
  const before = JSON.stringify(layer.apply({ pointer_x: 0.1 }));
  const r = layer.apply({ pointer_x: 1.0001, mouth_open_level: NaN, nope: 1, camera_head_x: '0.5' });
  assert.equal(r.ok, false);
  assert.equal(r.value, undefined);
  assert.equal(r.error.kind, 'InputViolations');
  const kinds = Object.fromEntries(r.error.violations.map((v) => [v.input_name, v.kind]));
  assert.deepEqual(kinds, { pointer_x: 'out_of_range', mouth_open_level: 'non_finite', nope: 'unknown', camera_head_x: 'non_finite' });
  for (const bad of [Infinity, -Infinity, NaN, null, undefined, '0', [], {}, true]) {
    assert.equal(layer.apply({ mouth_open_level: bad }).ok, false, String(bad));
  }
  assert.equal(layer.apply({ mouth_open_level: -0.0001 }).ok, false);
  assert.equal(layer.apply({ mouth_open_level: 1.0001 }).ok, false);
  const log = layer.rejection_log;
  assert.equal(log.length, 12);
  assert.deepEqual(log[0].violations.map((v) => v.kind).sort(), ['non_finite', 'non_finite', 'out_of_range', 'unknown']);
  assert.deepEqual(log.map((e) => e.seq), [...Array(12).keys()].map((i) => i + 1));
  // 拒否のあとも成功する入力は従来どおり（層は状態を持たない）
  assert.equal(JSON.stringify(layer.apply({ pointer_x: 0.1 })), before);
  assert.equal(layer.rejection_log.length, 12);
});

test('拒否: 同じ駆動先に複数の入力が写る組は部分適用せず target_conflict で拒否する', () => {
  const r = applyInputs(SAMPLE, { pointer_x: 0.2, camera_head_x: -0.2, mouth_open_level: 0.5 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.error.violations.map((v) => [v.kind, v.target_param_id]), [['target_conflict', 'head_yaw']]);
  assert.equal(applyInputs(SAMPLE, { pointer_x: 0.2 }).ok, true);
  assert.equal(applyInputs(SAMPLE, {}).ok, true);
  assert.deepEqual(applyInputs(SAMPLE, {}).value, {});
});

test('拒否: 同じ入力名・同じ駆動先の写像が 2 つある仕様も、後勝ちにせず target_conflict で拒否する（参照実装と同じ）', () => {
  const doc = clone(SAMPLE);
  const dup = clone(doc.spec.input_mappings.find((x) => x.input_name === 'pointer_x'));
  dup.id = 'pointer_head_yaw_dup';
  dup.keys = dup.keys.map((k) => ({ input: k.input, value: -k.value }));
  doc.spec.input_mappings.push(dup);
  doc.digest = backend.specDigest(doc);
  const r = applyInputs(doc, { pointer_x: 0.5 });
  assert.equal(r.ok, false);
  assert.deepEqual(r.error.violations.map((v) => [v.kind, v.mapping_id, v.target_param_id]), [['target_conflict', 'pointer_head_yaw_dup', 'head_yaw']]);
  assert.equal(applyInputs(doc, { mouth_open_level: 0.5 }).ok, true); // 重なる写像が同時に有効にならない組は受理する
  assert.equal(inputTrace(doc, { pointer_x: [0.5] }).ok, false);
  const dir = mkdtempSync(join(tmpdir(), 'karakuri-input-test-'));
  const path = join(dir, 'dup.json');
  writeFileSync(path, `{"digest":"${doc.digest}",${backend.canonicalSpecJson(doc).slice(1)}`);
  assert.equal(referenceInputTrace(reference, path, { pointer_x: [0.5] }, dir).code, 1); // 参照実装も拒否する
});

test('入力名・駆動先が toString・__proto__ でも継承に左右されない（own プロパティだけを見る）', () => {
  const doc = clone(SAMPLE);
  doc.spec.input_mappings.push({ id: 'ts', input_name: 'toString', input_min: 0, input_max: 1, target_param_id: 'mouth_open', keys: [{ input: 0, value: 0 }, { input: 1, value: 1 }] });
  doc.spec.input_mappings = doc.spec.input_mappings.filter((x) => x.input_name !== 'mouth_open_level');
  // toString の入力が与えられていない列でも例外を投げない（in 演算子は継承の toString で真になっていた）
  const t = inputTrace(doc, { pointer_x: [0, 0.5] });
  assert.equal(t.ok, true);
  assert.deepEqual(t.value.mappings.map((m) => m.input_name), ['pointer_x']);
  assert.equal(inputTrace(doc, { toString: [0, 1] }).value.mappings[0].mapping_id, 'ts');
  assert.deepEqual(applyInputs(doc, { toString: 1 }).value, { mouth_open: 1 });
  // 未知の入力名 __proto__ は拒否をすり抜けない（own プロパティとして与える）
  const own = Object.fromEntries([['__proto__', 0.5]]);
  const r = applyInputs(SAMPLE, own);
  assert.equal(r.ok, false);
  assert.deepEqual(r.error.violations.map((v) => [v.input_name, v.kind]), [['__proto__', 'unknown']]);
  assert.equal(inputTrace(SAMPLE, Object.fromEntries([['__proto__', [0.5]]])).ok, false);
  assert.equal(JSON.stringify(applyInputs(SAMPLE, Object.fromEntries([['pointer_x', 0.5], ['__proto__', 1]])).ok), 'false');
  // 駆動先 __proto__ の値は黙って消えず、own プロパティとして返る
  const pd = clone(SAMPLE);
  pd.spec.input_mappings = [{ id: 'pp', input_name: 'pointer_x', input_min: -1, input_max: 1, target_param_id: '__proto__', keys: [{ input: -1, value: 0 }, { input: 1, value: 1 }] }];
  const v = applyInputs(pd, { pointer_x: 0 }).value;
  assert.deepEqual(Object.keys(v), ['__proto__']);
  assert.equal(Object.getOwnPropertyDescriptor(v, '__proto__').value, 0.5);
  assert.equal(Object.getPrototypeOf(v), Object.prototype);
});

test('composeParams: パラメータ ID が __proto__ でも、既定値・表情・入力・モーションの値が own プロパティとして残る（段 3-3 再レビューの観測。段 3-4 で修正）', () => {
  const doc = clone(SAMPLE);
  doc.spec.parameters.push({ default: 0.25, id: '__proto__', max: 1, min: -1, type: 'Float', unit: 'ratio' });
  doc.spec.expressions.push({ id: 'proto_e', values: [{ param_id: '__proto__', value: 0.5 }] });
  doc.spec.motions.push({ id: 'proto_m', loop: false, duration_steps: 10, tracks: [{ param_id: '__proto__', keys: [{ step: 0, value: -1 }, { step: 10, value: 1 }] }] });
  const own = (o) => Object.getOwnPropertyDescriptor(o, '__proto__')?.value;
  const base = composeParams(doc, {}, 0);
  assert.equal(own(base), 0.25, '既定値');
  assert.equal(Object.getPrototypeOf(base), Object.prototype, 'プロトタイプは変わらない');
  assert.equal(own(composeParams(doc, { expression: 'proto_e' }, 0)), 0.5, '表情');
  assert.equal(own(composeParams(doc, { expression: 'proto_e', inputs: Object.fromEntries([['__proto__', 0.75]]) }, 0)), 0.75, '入力が表情を上書きする');
  assert.equal(own(composeParams(doc, { motion: 'proto_m' }, 5)), 0, 'モーション（中点）');
  assert.equal(own(composeParams(doc, { expression: 'proto_e', inputs: Object.fromEntries([['__proto__', 0.75]]), motion: 'proto_m' }, 10)), 1, 'モーションが最後に勝つ');
  assert.deepEqual(Object.keys(expressionValues(doc, 'proto_e')), ['__proto__']);
  assert.deepEqual(Object.keys(motionValues(doc, 'proto_m', 3)), ['__proto__']);
  // 通常の ID のときの出力は従来と同じ
  assert.deepEqual(composeParams(SAMPLE, {}, 0), { eye_open: 1, head_yaw: 0, mouth_open: 0 });
});

test('拒否ログは最大 1024 件で古い順に落とし、seq は通し番号のまま', () => {
  const layer = createInputLayer(SAMPLE);
  for (let i = 0; i < 1030; i++) layer.apply({ nope: i });
  const log = layer.rejection_log;
  assert.equal(log.length, 1024);
  assert.equal(log[0].seq, 7);
  assert.equal(log[1023].seq, 1030);
});

test('駆動の優先順位: 既定値 < 表情 < 入力写像 < モーション（上書きのみ）。物理の駆動先は含めない', () => {
  const inputs = applyInputs(SAMPLE, { pointer_x: 1, mouth_open_level: 1 }).value; // head_yaw 30, mouth_open 1
  const defaults = composeParams(SAMPLE, {}, 0);
  assert.deepEqual(defaults, { eye_open: 1, head_yaw: 0, mouth_open: 0 });
  // 表情 sleepy（eye_open 0.2, head_yaw -5）より入力（head_yaw 30）が強い。表情が触れない mouth_open は入力の値
  assert.deepEqual(composeParams(SAMPLE, { expression: 'sleepy', inputs }, 0), { eye_open: 0.2, head_yaw: 30, mouth_open: 1 });
  // 入力より モーション（nod の head_yaw・eye_open）が強い。モーションが触れない mouth_open は入力のまま
  const n = 10;
  const mo = motionValues(SAMPLE, 'nod', n);
  assert.deepEqual(composeParams(SAMPLE, { expression: 'sleepy', inputs, motion: 'nod' }, n), { eye_open: mo.eye_open, head_yaw: mo.head_yaw, mouth_open: 1 });
  assert.equal(mo.head_yaw, 15);
  assert.deepEqual(expressionValues(SAMPLE, 'sleepy'), { eye_open: 0.2, head_yaw: -5 });
  for (const p of [defaults, composeParams(SAMPLE, { inputs, motion: 'nod' }, 3)]) assert.equal('hair_sway' in p, false);
});

test('入力適用 → set_params: 写した値は境界に通り、frame に反映される。不正な入力は set_params に届かない', () => {
  const be = backend.createBackend();
  const l = be.load(SAMPLE_FREE, sampleAssets(SAMPLE_FREE));
  assert.ok(l.ok);
  const h = l.value;
  const layer = createInputLayer(SAMPLE_FREE);
  const first = JSON.stringify(be.frame(h).value);
  for (let k = 0; k < 40; k++) {
    const r = layer.apply({ pointer_x: Math.sin(k) , mouth_open_level: (k % 11) / 10 });
    assert.ok(r.ok);
    assert.ok(be.set_params(h, composeParams(SAMPLE_FREE, { inputs: r.value }, k)).ok, `k=${k}`);
    assert.ok(be.step(h, SAMPLE_FREE.spec.step_dt).ok);
  }
  assert.notEqual(JSON.stringify(be.frame(h).value), first);
  assert.deepEqual(h.rejection_log, []);
  // 拒否された入力は set_params を呼ばず、状態は変わらない。層を通らない値は set_params が二重に拒否する
  const keep = JSON.stringify(be.frame(h).value);
  assert.equal(layer.apply({ pointer_x: 5 }).ok, false);
  assert.equal(JSON.stringify(be.frame(h).value), keep);
  assert.equal(be.set_params(h, { head_yaw: 31 }).ok, false);
  assert.equal(be.set_params(h, { mouth_open: NaN }).ok, false);
  assert.equal(JSON.stringify(be.frame(h).value), keep);
});

test('静的検査: 入力写像の駆動先が物理の駆動先なら、チェッカは反例（input_mapping_physics_driven）、ブラウザ load は InvalidSpec', () => {
  const r = spawnSync(checker, [drivenPath], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.verdict, 'counterexample');
  assert.ok(out.counterexamples.some((c) => c.kind === 'input_mapping_physics_driven'));
  const doc = JSON.parse(readFileSync(drivenPath, 'utf8'));
  const l = backend.load(doc, sampleAssets(doc));
  assert.equal(l.ok, false);
  assert.equal(l.error.kind, 'InvalidSpec');
  // サンプル（物理の駆動先は hair_sway だけ）はどの写像も駆動していない
  const ok = spawnSync(checker, [samplePath], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.ok(JSON.parse(ok.stdout).layers.static.checks.some((c) => c.id === 'input_mapping_targets' && c.verdict === 'verified'));
});

test('適合: 固定の数値列（等分・キー点・同時入力）で、参照実装と入力適用層が parameter_value の許容誤差内で一致する', () => {
  const res = runInputConformance(samplePath, { checker, reference });
  assert.equal(res.stage, 'compare');
  assert.ok(res.ok, JSON.stringify(res.cases.filter((c) => !c.ok)));
  const labels = res.cases.map((c) => c.label);
  for (const l of ['input:mouth_open_level:linspace', 'input:pointer_x:keys', 'input:group', 'input-frame:group@32']) assert.ok(labels.includes(l), l);
});

test('適合: 意図的破壊（許容誤差超過・NaN・1 ステップのずれ・写像の取り違え・欠け）が不合格になり、前段ゲートで verified でない仕様は拒否する', () => {
  const dir = mkdtempSync(join(tmpdir(), 'karakuri-input-test-'));
  const series = { mouth_open_level: linspaceSeries(0, 1), pointer_x: linspaceSeries(-1, 1) };
  const ref = referenceInputTrace(reference, samplePath, series, dir);
  assert.equal(ref.code, 0);
  const good = inputTrace(SAMPLE, series).value;
  assert.equal(compareInputTrace(SAMPLE, good, ref.body).ok, true);
  const tol = SAMPLE.spec.conformance.tolerances.parameter_value;
  const bound = (v) => tol.abs + tol.rel * Math.abs(v);
  const mutants = {
    '許容誤差を超える': (t) => { t.mappings[0].values[5] += bound(t.mappings[0].values[5]) * 2 + 1e-9; },
    NaN: (t) => { t.mappings[1].values[3] = NaN; },
    Infinity: (t) => { t.mappings[1].values[3] = Infinity; },
    '1 ステップのずれ': (t) => { t.mappings[1].values.unshift(t.mappings[1].values[0]); t.mappings[1].values.pop(); },
    '写像の ID の取り違え': (t) => { t.mappings[0].mapping_id = 'lip_mouth_open'; },
    '駆動先の取り違え': (t) => { t.mappings[0].param_id = 'eye_open'; },
    '値の欠け': (t) => { t.mappings[0].values.pop(); },
    '写像の欠け': (t) => { t.mappings.pop(); },
    '余分な欄': (t) => { t.extra = 1; },
    'spec_digest の食い違い': (t) => { t.spec_digest = '0'.repeat(64); },
  };
  for (const [name, mutate] of Object.entries(mutants)) {
    const t = clone(good);
    mutate(t);
    assert.equal(compareInputTrace(SAMPLE, t, ref.body).ok, false, name);
  }
  // 許容誤差の内側のずれは合格（許容誤差は仕様の parameter_value から読む）
  if (tol.abs + tol.rel > 0) {
    const t = clone(good);
    t.mappings[0].values[5] += bound(t.mappings[0].values[5]) * 0.5;
    assert.equal(compareInputTrace(SAMPLE, t, ref.body).ok, true);
  }
  const tampered = runInputConformance(samplePath, {
    checker,
    reference,
    tamper: (t, info) => { if (info.label === 'input:mouth_open_level:keys') t.mappings[0].values[2] += 1e-3; return t; },
  });
  assert.equal(tampered.ok, false);
  assert.deepEqual(tampered.cases.filter((c) => !c.ok).map((c) => c.label), ['input:mouth_open_level:keys']);
  assert.equal(runInputConformance(drivenPath, { checker, reference }).stage, 'gate');
});

test('参照実装の入力適用も、範囲外・未知の入力名・長さ不一致・同じ駆動先の重複を拒否する（終了コード 1、値は出さない）', () => {
  const dir = mkdtempSync(join(tmpdir(), 'karakuri-input-test-'));
  for (const bad of [{ nope: [0] }, { pointer_x: [1.5] }, { mouth_open_level: [-0.1] }, { pointer_x: [0.1], camera_head_x: [0.1] }, { pointer_x: [0.1, 0.2], mouth_open_level: [0.1] }, { pointer_x: 'a' }, { pointer_x: [] }, {}]) {
    const r = referenceInputTrace(reference, samplePath, bad, dir);
    assert.equal(r.code, 1, JSON.stringify(bad));
    assert.equal(r.body.error, 'InputRejected');
    assert.equal(r.body.mappings, undefined);
  }
  // 入力適用層も同じ入力を同じ理由で拒否する
  for (const bad of [{ nope: [0] }, { pointer_x: [1.5] }, { pointer_x: [0.1], camera_head_x: [0.1] }, { pointer_x: [0.1, 0.2], mouth_open_level: [0.1] }]) {
    assert.equal(inputTrace(SAMPLE, bad).ok, false, JSON.stringify(bad));
  }
});

test('静的なプライバシー試験: 入力処理のソースに fetch・XMLHttpRequest・WebSocket・sendBeacon・MediaRecorder・getUserMedia・toDataURL・toBlob・外部 URL が無い', () => {
  const forbidden = ['fetch', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'MediaRecorder', 'getUserMedia', 'toDataURL', 'toBlob', 'AudioContext', 'MediaStream', 'navigator', 'EventSource', 'localStorage', 'indexedDB', 'Worker('];
  const files = ['karakuri-input.mjs', 'karakuri-playback.mjs'];
  for (const f of files) {
    const text = readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
    // コメント行（// …）は除いて調べる（説明の中の語を数えない）。import は同じ層の相対ファイルだけ
    const code = text.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const word of forbidden) assert.ok(!code.includes(word), `${f} に ${word} が含まれる`);
    assert.ok(!/https?:\/\//.test(code), `${f} に外部 URL が含まれる`);
    assert.ok(!/\bimport\s*\(/.test(code), `${f} に動的 import が含まれる`);
    for (const m of code.matchAll(/^import .* from '([^']+)'/gm)) assert.ok(m[1].startsWith('./'), `${f} が外部を import している: ${m[1]}`);
  }
  // 音声・映像のバイト列を受け取る経路が無い: 入力は有限な数値だけ（バイト列・配列・文字列は拒否）
  for (const bytes of [new Uint8Array([1, 2, 3]), new Float32Array([0.1]), 'AAAA', new ArrayBuffer(8), [0.1]]) {
    assert.equal(applyInputs(SAMPLE, { mouth_open_level: bytes }).ok, false);
  }
});

console.log(`input: ${passed} tests passed`);
