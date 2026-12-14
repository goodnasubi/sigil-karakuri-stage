// Karakuri 段 2-3: ブラウザバックエンド境界（browser/karakuri-backend.mjs）の単体テスト。
// 使い方: node browser/test_backend.mjs <書き出し器の出力 JSON> [<Sigil 参照実装の実行ファイル> [<タイブレーク用バリアント JSON>]]
// （test.sh が書き出し器の出力を渡す。このテスト自体は Node.js 固有 API を使ってよいが、被試験モジュールは使わない。）
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as backend from './karakuri-backend.mjs';
import { canonicalFloat, canonicalString, compareUtf8, createBackend, frame, load, set_params, sha256Hex, specDigest, step } from './karakuri-backend.mjs';

const [samplePath, referencePath, tiebreakPath] = process.argv.slice(2);
assert.ok(samplePath, '使い方: node test_backend.mjs <サンプル JSON> [<参照実装> [<タイブレーク JSON>]]');
const sampleText = readFileSync(samplePath, 'utf8');
const SAMPLE = JSON.parse(sampleText);
const enc = new TextEncoder();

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

// ---- 補助 -----------------------------------------------------------------

const clone = (v) => structuredClone(v);
function sampleAssets(spec = SAMPLE) {
  // 書き出し器の素材ハッシュは "karakuri:sample:siji:<素材ID>:v1" の SHA-256（sigil/karakuri/sample_spec.sigil）
  const out = {};
  for (const a of spec.spec.assets) out[a.id] = { bytes: enc.encode(`karakuri:sample:siji:${a.id}:v1`), sha256: a.sha256 };
  return out;
}
function signed(mutate) {
  const spec = clone(SAMPLE);
  mutate(spec.spec, spec);
  spec.digest = specDigest(spec);
  return spec;
}
function loaded(spec = SAMPLE, assets = sampleAssets(spec)) {
  const r = load(spec, assets);
  assert.ok(r.ok, JSON.stringify(r.error));
  return r.value;
}
function expectErr(r, type, kind) {
  assert.equal(r.ok, false, '拒否されるべき');
  assert.equal(r.error.type, type);
  assert.equal(r.error.kind, kind, JSON.stringify(r.error));
  assert.ok(typeof r.error.reason === 'string' && r.error.reason.length > 0);
  return r.error;
}
const expectLoad = (r, kind) => expectErr(r, 'LoadError', kind);
const byId = (arr, id) => arr.find((x) => x.id === id);

// ---- SHA-256 ---------------------------------------------------------------

test('SHA-256 既知ベクトル（FIPS 180-4・NIST）', () => {
  assert.equal(sha256Hex(new Uint8Array(0)), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(sha256Hex(enc.encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(
    sha256Hex(enc.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')),
    '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1',
  );
  assert.equal(sha256Hex(enc.encode('a'.repeat(1000000))), 'cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0');
});

test('SHA-256 は node:crypto と全長 0〜300（パディング境界を含む）で一致する', () => {
  for (let n = 0; n <= 300; n++) {
    const data = randomBytes(n);
    assert.equal(sha256Hex(new Uint8Array(data)), createHash('sha256').update(data).digest('hex'), `length ${n}`);
  }
});

// ---- 正規 JSON（Sigil の json.stringify の実出力に合わせる） -------------------

test('Float の正規表現は Sigil json.stringify の実出力と一致する（厳密な 10 進展開）', () => {
  // 期待値は Sigil（json.stringify）の実出力から採った。JS の String(x) / JSON.stringify とは異なる。
  const v = [
    [1, '1.0'],
    [-0.5, '-0.5'],
    [123456789.125, '123456789.125'],
    [1e21, '1000000000000000000000.0'],
    [1e22, '10000000000000000000000.0'],
    [1e-7, '0.0000000999999999999999954748111825886258685613938723690807819366455078125'],
    [100, '100.0'],
    [0.1, '0.1000000000000000055511151231257827021181583404541015625'],
    [1e15, '1000000000000000.0'],
    [0.00003, '0.00003000000000000000076002572291233860823922441340982913970947265625'],
    [-0.0000000025, '-0.00000000250000000000000005230640207532118168831658522321959026157855987548828125'],
    [2 ** 128, '340282366920938463463374607431768211456.0'],
    [1 / 3, '0.333333333333333314829616256247390992939472198486328125'],
    [0.016, '0.01600000000000000033306690738754696212708950042724609375'],
    [0.5 / 1e39, '0.0000000000000000000000000000000000000005000000000000000462127455499216290850439989252378312832552193369780468719585099964485893826045316838853349583615681694936938583850860595703125'],
    [0, '0.0'],
    [-0, '0.0'],
  ];
  for (const [x, text] of v) assert.equal(canonicalFloat(x), text);
  assert.notEqual(JSON.stringify(1), canonicalFloat(1)); // JSON.stringify は 1.0 を 1 と書く
  assert.throws(() => canonicalFloat(NaN));
  assert.throws(() => canonicalFloat(Infinity));
});

test('文字列の正規表現は Sigil json.stringify の実出力と一致する', () => {
  assert.equal(canonicalString('a"b\\c'), '"a\\"b\\\\c"');
  assert.equal(canonicalString('l1\nl2\tt\rr'), '"l1\\u000al2\\u0009t\\u000dr"'); // \n \t \r も \u00xx（小文字 16 進）
  assert.equal(canonicalString('\u0001x\u001fy\u007fz\u0008\u000c'), '"\\u0001x\\u001fy\u007fz\\u0008\\u000c"');
  assert.equal(canonicalString('é日本😀'), '"é日本😀"');
  assert.equal(canonicalString('a/b'), '"a/b"');
  assert.equal(canonicalString('  \u0085'), '"  \u0085"');
});

test('UTF-8 バイト辞書順は UTF-16 コード単位順と異なりうる', () => {
  const a = '～'; // UTF-8: EF BD 9E / UTF-16: FF5E
  const b = '😀'; // UTF-8: F0 9F 98 80 / UTF-16: D83D DE00
  assert.ok(a > b, 'UTF-16 コード単位順では b が先');
  assert.ok(compareUtf8(a, b) < 0, 'UTF-8 バイト順では a が先');
  assert.ok(compareUtf8('a', 'ab') < 0 && compareUtf8('b', 'ab') > 0 && compareUtf8('x', 'x') === 0);
});

// ---- ブラウザ互換性（Node.js 固有 API への非依存） ---------------------------------

test('被試験モジュールは Node.js 固有 API に依存しない（静的確認）', () => {
  const src = readFileSync(fileURLToPath(new URL('./karakuri-backend.mjs', import.meta.url)), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/(^|[^:])\/\/ .*$/gm, '$1');
  for (const re of [/\bnode:/, /\bprocess\b/, /\bBuffer\b/, /\brequire\s*\(/, /\bimport\s*\(/, /\bglobalThis\.process\b/, /\bfrom\s+['"][^.]/, /\b__dirname\b/, /\bcrypto\b/, /\bTextEncoder\b/, /\bsetTimeout\b/]) {
    assert.ok(!re.test(code), `禁止の記述: ${re}`);
  }
  assert.ok(!/^\s*import\s/m.test(code), 'import を持たない（外部依存なし）');
  assert.deepEqual(Object.keys(backend).sort(), ['canonicalFloat', 'canonicalSpecJson', 'canonicalString', 'compareUtf8', 'createBackend', 'frame', 'load', 'set_params', 'sha256Bytes', 'sha256Hex', 'specDigest', 'step', 'utf8Encode']);
});

// ---- load: 正常系 -----------------------------------------------------------

test('load: 書き出し器が生成したサンプル仕様を読み込め、ダイジェストが一致する', () => {
  const h = loaded();
  assert.equal(h.spec_digest, SAMPLE.digest);
  assert.equal(h.step_count, 0);
  assert.deepEqual(h.rejection_log, []);
  assert.equal(specDigest(SAMPLE), SAMPLE.digest);
  // 手作業で再構成した正規 JSON でも一致する（digest 欄を除き、キー順は UTF-8 バイト辞書順）
  const body = sampleText.replace(/\n$/, '').replace(/^\{"digest":"[0-9a-f]{64}",/, '{');
  assert.equal(createHash('sha256').update(body).digest('hex'), SAMPLE.digest);
});

test('load: 呼び出し側の仕様・素材を後から書き換えてもハンドルの状態は変わらない', () => {
  const spec = clone(SAMPLE);
  const assets = sampleAssets();
  const h = loaded(spec, assets);
  const before = JSON.stringify(frame(h).value);
  spec.spec.parts[0].draw_order = 999;
  spec.spec.meshes[0].vertices[0][0] = 12345;
  assets.face_base.bytes[0] ^= 0xff;
  assert.equal(JSON.stringify(frame(h).value), before);
});

test('load: Map の素材表も受け付ける。余分な素材は無視する', () => {
  const m = new Map(Object.entries(sampleAssets()));
  m.set('unused_extra', { bytes: new Uint8Array(1), sha256: '0'.repeat(64) });
  assert.ok(load(SAMPLE, m).ok);
});

// ---- load: 拒否系 -----------------------------------------------------------

test('load: 形式・版の不一致（UnsupportedFormat / UnsupportedVersion）', () => {
  for (const f of ['karakuri-spec-x', '', null, 2]) {
    const s = clone(SAMPLE);
    s.format = f;
    expectLoad(load(s, sampleAssets()), 'UnsupportedFormat');
  }
  for (const v of [1, 3, 99, '2', null]) {
    const s = clone(SAMPLE);
    s.version = v;
    const e = expectLoad(load(s, sampleAssets()), 'UnsupportedVersion');
    assert.equal(e.expected, '2');
  }
  expectLoad(load(null, sampleAssets()), 'InvalidSpec');
  expectLoad(load([], sampleAssets()), 'InvalidSpec');
});

test('load: ダイジェスト不一致・欠落・形式不正（DigestMismatch）。ハンドルは発行されない', () => {
  for (const d of ['0'.repeat(64), SAMPLE.digest.toUpperCase(), SAMPLE.digest.slice(1), '', null, undefined, 5]) {
    const s = clone(SAMPLE);
    if (d === undefined) delete s.digest;
    else s.digest = d;
    const r = load(s, sampleAssets());
    const e = expectLoad(r, 'DigestMismatch');
    assert.equal(r.value, undefined);
    assert.equal(e.target, 'digest');
  }
  // 本体の改ざん（digest は元のまま）
  const t = clone(SAMPLE);
  t.spec.name = 'siji_tampered';
  const e = expectLoad(load(t, sampleAssets()), 'DigestMismatch');
  assert.equal(e.expected, SAMPLE.digest);
  assert.equal(e.actual, specDigest(t));
  assert.notEqual(e.actual, e.expected);
  // 数値 1 つの改ざんも見逃さない
  const u = clone(SAMPLE);
  u.spec.deformers[0].transform_keys[0].tx += 1e-9;
  expectLoad(load(u, sampleAssets()), 'DigestMismatch');
});

test('load: 素材の欠落（MissingAsset）', () => {
  for (const id of ['face_base', 'hair_front', 'ribbon_top']) {
    const a = sampleAssets();
    delete a[id];
    const e = expectLoad(load(SAMPLE, a), 'MissingAsset');
    assert.equal(e.target, id);
  }
  expectLoad(load(SAMPLE, {}), 'MissingAsset');
  expectLoad(load(SAMPLE, new Map()), 'MissingAsset');
  expectLoad(load(SAMPLE, null), 'MissingAsset');
  const a = sampleAssets();
  a.face_base = { bytes: 'not bytes', sha256: a.face_base.sha256 };
  expectLoad(load(SAMPLE, a), 'MissingAsset');
});

test('load: 素材ハッシュの不一致（AssetHashMismatch。仕様内 sha256 と AssetBlob.sha256 の両方）', () => {
  const a = sampleAssets();
  a.hair_front.bytes = enc.encode('tampered');
  const e = expectLoad(load(SAMPLE, a), 'AssetHashMismatch');
  assert.equal(e.target, 'hair_front');
  assert.equal(e.expected, byId(SAMPLE.spec.assets, 'hair_front').sha256);
  assert.equal(e.actual, sha256Hex(enc.encode('tampered')));
  // bytes は正しいが AssetBlob.sha256 が違う
  const b = sampleAssets();
  b.ribbon_top.sha256 = '1'.repeat(64);
  const e2 = expectLoad(load(SAMPLE, b), 'AssetHashMismatch');
  assert.equal(e2.target, 'ribbon_top');
  assert.equal(e2.expected, '1'.repeat(64));
  // 仕様内 assets[].sha256 と parts[].asset_hash が両方改ざん済み（ダイジェストは再署名）でも、バイト列と合わなければ拒否
  const s = signed((sp) => {
    sp.assets[0].sha256 = '2'.repeat(64);
    for (const p of sp.parts) if (p.asset_id === sp.assets[0].id) p.asset_hash = '2'.repeat(64);
  });
  expectLoad(load(s, sampleAssets()), 'AssetHashMismatch');
});

test('load: conformance / step_dt の不正（InvalidConformance）', () => {
  const cases = {
    'step_dt = 0': (s) => { s.step_dt = 0; for (const p of s.physics) p.dt = 0; },
    'step_dt < 0': (s) => { s.step_dt = -0.016; for (const p of s.physics) p.dt = -0.016; },
    'physics[].dt != step_dt': (s) => { s.physics[0].dt = 0.017; },
    '許容誤差が負': (s) => { s.conformance.tolerances.vertex_position.abs = -1; },
    '許容誤差 rel が負': (s) => { s.conformance.tolerances.draw_order.rel = -1e-9; },
    '参照実装 digest が不正': (s) => { s.conformance.reference_impl.digest = 'not-a-valid-sha256-digest'; },
    '参照実装 name が空': (s) => { s.conformance.reference_impl.name = ''; },
    '参照実装 version が空': (s) => { s.conformance.reference_impl.version = ''; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    expectLoad(load(signed(mutate), sampleAssets()), 'InvalidConformance');
    passedCase(name);
  }
  // 非有限（JSON では表せないが、パース済みオブジェクトでは起こりうる）と欠落
  for (const [name, mutate] of Object.entries({
    'step_dt NaN': (s) => { s.step_dt = NaN; },
    'step_dt Infinity': (s) => { s.step_dt = Infinity; },
    '許容誤差 NaN': (s) => { s.conformance.tolerances.parameter_value.abs = NaN; },
    '許容誤差 null': (s) => { s.conformance.tolerances.physics_output.rel = null; },
    'step_dt 欠落': (s) => { delete s.step_dt; },
    'conformance 欠落': (s) => { delete s.conformance; },
    'tolerances 欄の欠落': (s) => { delete s.conformance.tolerances.draw_order; },
  })) {
    const spec = clone(SAMPLE);
    mutate(spec.spec);
    expectLoad(load(spec, sampleAssets()), 'InvalidConformance');
    passedCase(name);
  }
});
function passedCase() {}

test('load: 仕様内部参照・値域の不整合（InvalidSpec）はハンドルを発行しない', () => {
  const cases = {
    '素材 ID が空': (s) => { s.assets[0].id = ''; },
    '素材 ID が重複': (s) => { s.assets[1].id = s.assets[0].id; },
    'パラメータ ID が重複': (s) => { s.parameters[1].id = s.parameters[0].id; },
    'メッシュ ID が空': (s) => { s.meshes[0].id = ''; },
    'メッシュ ID が重複': (s) => { s.meshes[1].id = s.meshes[0].id; },
    'デフォーマ ID が重複': (s) => { s.deformers[1].id = s.deformers[0].id; },
    'パーツ ID が空': (s) => { s.parts[0].id = ''; },
    'パーツ ID が重複': (s) => { s.parts[1].id = s.parts[0].id; },
    '入力写像 ID が重複': (s) => { s.input_mappings.push(clone(s.input_mappings[0])); },
    '入力写像が未知のパラメータを参照': (s) => { s.input_mappings[0].target_param_id = 'nope'; },
    '入力写像のキーが入力範囲を覆わない': (s) => { s.input_mappings[0].input_max = 5; },
    'パーツが未知の素材を参照': (s) => { s.parts[0].asset_id = 'nope'; },
    'パーツ asset_hash が素材と不一致': (s) => { s.parts[0].asset_hash = '3'.repeat(64); },
    'パーツが未知のメッシュを参照': (s) => { s.parts[0].mesh_id = 'nope'; },
    'パーツが未知のデフォーマを参照': (s) => { s.parts[0].deformer_id = 'nope'; },
    'パーツ opacity が範囲外': (s) => { s.parts[0].opacity = 1.5; },
    'パーツ opacity が負': (s) => { s.parts[0].opacity = -0.1; },
    'デフォーマが未知の親を参照': (s) => { s.deformers[1].parent_id = 'nope'; },
    'デフォーマが未知のパラメータを参照': (s) => { s.deformers[0].param_id = 'nope'; },
    'デフォーマ木に循環': (s) => { s.deformers[0].parent_id = 'def_hair_warp'; },
    'デフォーマが自分を親にする': (s) => { s.deformers[0].parent_id = s.deformers[0].id; },
    'デフォーマ種別が未対応': (s) => { s.deformers[0].kind = 'bone'; },
    '変換デフォーマのキーが 1 点': (s) => { s.deformers[0].transform_keys.length = 1; },
    '変換デフォーマのキーが非昇順': (s) => { s.deformers[0].transform_keys[1].param = -30; },
    'ワープの格子がない': (s) => { s.deformers[1].warp_grid = null; },
    'ワープの格子範囲が不正': (s) => { s.deformers[1].warp_grid.x_min = s.deformers[1].warp_grid.x_max; },
    'ワープのキーが非昇順': (s) => { s.deformers[1].warp_grid.keys[1].param = -1; },
    'ワープのキーが 1 点': (s) => { s.deformers[1].warp_grid.keys.length = 1; },
    '変換デフォーマが格子を持つ': (s) => { s.deformers[0].warp_grid = clone(s.deformers[1].warp_grid); },
    '三角形インデックスが範囲外': (s) => { s.meshes[0].triangles[0][2] = 4; },
    '三角形インデックスが負': (s) => { s.meshes[0].triangles[0][0] = -1; },
    '三角形インデックスが重複': (s) => { s.meshes[0].triangles[0] = [0, 0, 1]; },
    '退化三角形（辺長 0）': (s) => { s.meshes[0].vertices[1] = [...s.meshes[0].vertices[0]]; },
    'uvs の数が頂点数と不一致': (s) => { s.meshes[0].uvs.pop(); },
    '頂点が 3 つ未満': (s) => { s.meshes[0].vertices = s.meshes[0].vertices.slice(0, 2); s.meshes[0].uvs = s.meshes[0].uvs.slice(0, 2); s.meshes[0].triangles = [[0, 1, 0]]; },
    'パラメータ default が範囲外': (s) => { s.parameters[0].default = 99; },
    'パラメータ min > max': (s) => { s.parameters[0].min = 99; },
    '素材 sha256 の形式不正': (s) => { s.assets[0].sha256 = 'zz'; s.parts[0].asset_hash = 'zz'; },
    'spec.name が空': (s) => { s.name = ''; },
    '物理が未知のパラメータを参照': (s) => { s.physics[0].target_param_id = 'nope'; },
    '重なり順不変条件が未知のパーツを参照': (s) => { s.invariants.order_invariants[0].front_part_id = 'nope'; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const spec = signed(mutate);
    const r = load(spec, sampleAssets());
    assert.equal(r.ok, false, name);
    assert.equal(r.value, undefined, name);
    expectLoad(r, 'InvalidSpec');
  }
});

test('load: 型・欄・表現の不正は InvalidSpec で拒否する（黙って無視・近似しない）', () => {
  const cases = {
    '未知の欄（spec）': (s) => { s.extra = 1; },
    '未知の欄（部品）': (s) => { s.parts[0].extra = 1; },
    '必須欄の欠落（opacity）': (s) => { delete s.parts[0].opacity; },
    'uvs の欠落': (s) => { delete s.meshes[0].uvs; },
    '文字列欄が数値': (s) => { s.name = 5; },
    'Float 欄が文字列': (s) => { s.parameters[0].max = '30'; },
    'Float 欄が NaN': (s) => { s.parameters[0].max = NaN; },
    'Float 欄が Infinity': (s) => { s.meshes[0].vertices[0][0] = Infinity; },
    'Int 欄が小数': (s) => { s.validation.grid_steps = 5.5; },
    'Int 欄が安全範囲外': (s) => { s.validation.random_seed = 2 ** 60; },
    '配列欄がオブジェクト': (s) => { s.parts = {}; },
    '頂点の次元が違う': (s) => { s.meshes[0].vertices[0] = [1, 2, 3]; },
    '孤立サロゲートを含む文字列': (s) => { s.name = 'a\uD800b'; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const spec = clone(SAMPLE);
    mutate(spec.spec);
    const r = load(spec, sampleAssets());
    assert.equal(r.ok, false, name);
    expectLoad(r, 'InvalidSpec');
  }
  const s = clone(SAMPLE);
  s.extra_top = 1;
  expectLoad(load(s, sampleAssets()), 'InvalidSpec');
});

// ---- set_params ------------------------------------------------------------

test('set_params: 正常値は適用され、frame に反映される', () => {
  const h = loaded();
  const before = frame(h).value;
  assert.ok(set_params(h, { head_yaw: 15 }).ok);
  const after = frame(h).value;
  assert.notDeepEqual(after.commands[0].vertices, before.commands[0].vertices);
  assert.deepEqual(h.rejection_log, []);
  // Map も受け付ける。部分指定は未指定のパラメータを変えない（マージ）
  assert.ok(set_params(h, new Map([['hair_sway', 0.5]])).ok);
  const merged = frame(h).value;
  const h2 = loaded();
  assert.ok(set_params(h2, { head_yaw: 15, hair_sway: 0.5 }).ok);
  assert.deepEqual(merged, frame(h2).value);
  // 範囲の端は受理する
  assert.ok(set_params(h, { head_yaw: 30, hair_sway: -1 }).ok);
  assert.ok(set_params(h, {}).ok);
});

test('set_params: 範囲外・NaN・±Infinity・未知 ID・型違いは原子拒否し、全件を拒否ログへ残す', () => {
  const h = loaded();
  assert.ok(set_params(h, { head_yaw: 10 }).ok);
  const stateBefore = JSON.stringify(frame(h).value);
  // 正常値と違反値の混在、複数違反の全件列挙
  const r = set_params(h, { hair_sway: 0.25, head_yaw: 30.0001, unknown_param: 1, bad_nan: NaN });
  const e = expectErr(r, 'ParamError', 'ParamViolations');
  const kinds = Object.fromEntries(e.violations.map((v) => [v.param_id, v]));
  assert.deepEqual(Object.keys(kinds).sort(), ['bad_nan', 'head_yaw', 'unknown_param']);
  assert.deepEqual({ ...kinds.head_yaw }, { param_id: 'head_yaw', kind: 'out_of_range', value: 30.0001, value_text: '30.0001', min: -30, max: 30 });
  assert.deepEqual({ ...kinds.unknown_param }, { param_id: 'unknown_param', kind: 'unknown', value: 1, value_text: '1', min: null, max: null });
  assert.equal(kinds.bad_nan.kind, 'unknown'); // 未知 ID は値に関わらず unknown（許容範囲なし）
  assert.equal(kinds.bad_nan.min, null);
  assert.equal(JSON.stringify(frame(h).value), stateBefore, '正常値（hair_sway）も含め部分適用されない');
  // 拒否ログ
  assert.equal(h.rejection_log.length, 1);
  const entry = h.rejection_log[0];
  assert.equal(entry.seq, 1);
  assert.equal(entry.op, 'set_params');
  assert.equal(entry.outcome, 'rejected');
  assert.equal(entry.step_count, 0);
  assert.equal(entry.violations.length, 3);
  assert.deepEqual(entry.violations.map((v) => v.param_id).sort(), ['bad_nan', 'head_yaw', 'unknown_param']);
  // 既知 ID の非有限値・型違い
  for (const [bad, kind, text] of [[NaN, 'non_finite', 'NaN'], [Infinity, 'non_finite', 'Infinity'], [-Infinity, 'non_finite', '-Infinity'], ['5', 'invalid_type', 'string'], [null, 'invalid_type', 'null'], [undefined, 'invalid_type', 'undefined']]) {
    const err = expectErr(set_params(h, { head_yaw: bad }), 'ParamError', 'ParamViolations');
    const v = err.violations[0];
    assert.equal(v.kind, kind);
    assert.equal(v.value_text, text);
    assert.equal(v.min, -30);
    assert.equal(v.max, 30);
    assert.equal(JSON.stringify(frame(h).value), stateBefore);
  }
  assert.equal(h.rejection_log.length, 7);
  assert.deepEqual(h.rejection_log.map((x) => x.seq), [1, 2, 3, 4, 5, 6, 7]);
  // -Infinity / 下限側
  expectErr(set_params(h, { head_yaw: -30.0001 }), 'ParamError', 'ParamViolations');
  expectErr(set_params(h, { hair_sway: 1.0000001 }), 'ParamError', 'ParamViolations');
  assert.equal(JSON.stringify(frame(h).value), stateBefore);
});

test('set_params: 拒否ログは読み取り専用で、利用者が書き換えられない', () => {
  const h = loaded();
  set_params(h, { nope: 1 });
  const log = h.rejection_log;
  assert.ok(Object.isFrozen(log) && Object.isFrozen(log[0]) && Object.isFrozen(log[0].violations) && Object.isFrozen(log[0].violations[0]));
  assert.throws(() => log.push({}), TypeError);
  assert.throws(() => { log[0].op = 'x'; }, TypeError);
  assert.throws(() => { h.rejection_log = []; }, TypeError);
  assert.throws(() => { h.step_count = 5; }, TypeError);
  assert.equal(h.rejection_log.length, 1);
  // エラー値も凍結されている
  const r = set_params(h, { nope: 1 });
  assert.throws(() => { r.error.kind = 'x'; }, TypeError);
});

test('set_params: 拒否ログは上限（1024 件）を超えると古いものから落とし、seq は単調増加する', () => {
  const h = loaded();
  for (let i = 0; i < 1030; i++) set_params(h, { nope: i });
  const log = h.rejection_log;
  assert.equal(log.length, 1024);
  assert.equal(log[0].seq, 7);
  assert.equal(log[1023].seq, 1030);
});

test('set_params: params が Map でも plain object でもなければ InvalidArgument', () => {
  const h = loaded();
  for (const bad of [null, undefined, 5, 'x', [], [['head_yaw', 1]]]) expectErr(set_params(h, bad), 'ParamError', 'InvalidArgument');
});

test('set_params: __proto__ など Object.prototype の名前を既知の ParamId と取り違えない', () => {
  const h = loaded();
  const params = JSON.parse('{"__proto__": 1, "constructor": 2, "toString": 3}');
  const e = expectErr(set_params(h, params), 'ParamError', 'ParamViolations');
  assert.equal(e.violations.length, 3);
  assert.ok(e.violations.every((v) => v.kind === 'unknown'));
});

// ---- ハンドルの検査 ---------------------------------------------------------------

test('無効なハンドル（未発行・偽造・別バックエンド発行）は各エラー型の InvalidHandle で拒否する', () => {
  const other = createBackend();
  const foreign = other.load(SAMPLE, sampleAssets()).value;
  const own = loaded();
  const fakes = [null, undefined, 0, 'handle', {}, [], { spec_digest: SAMPLE.digest }, Object.create(own), foreign];
  for (const f of fakes) {
    expectErr(set_params(f, { head_yaw: 0 }), 'ParamError', 'InvalidHandle');
    expectErr(step(f, 0.016), 'StepError', 'InvalidHandle');
    expectErr(frame(f), 'FrameError', 'InvalidHandle');
  }
  // ハンドルから発行手段（constructor・原型）へ到達して、未検査の状態を正規のハンドルとして登録することはできない
  assert.equal(own.constructor, undefined);
  const proto = Object.getPrototypeOf(own);
  assert.equal(proto.constructor, undefined);
  assert.ok(Object.isFrozen(proto));
  const viaProto = Object.create(proto);
  expectErr(frame(viaProto), 'FrameError', 'InvalidHandle');
  expectErr(set_params(viaProto, { head_yaw: 0 }), 'ParamError', 'InvalidHandle');
  assert.throws(() => viaProto.step_count, TypeError);
  for (const tryForge of [() => new own.constructor({ digest: 'x' }), () => new proto.constructor({})]) assert.throws(tryForge, TypeError);
  // 別バックエンドの呼び出しは自分のハンドルだけを受け付ける
  assert.ok(other.frame(foreign).ok);
  expectErr(other.frame(own), 'FrameError', 'InvalidHandle');
  assert.ok(frame(own).ok);
  // 拒否が自分のハンドルの状態を変えていない
  assert.equal(own.step_count, 0);
  assert.deepEqual(own.rejection_log, []);
});

// ---- step ------------------------------------------------------------------

test('step: spec.step_dt と厳密一致のときだけ進み、それ以外は状態を進めず InvalidDeltaTime', () => {
  const h = loaded();
  assert.equal(SAMPLE.spec.step_dt, 0.016);
  assert.ok(step(h, 0.016).ok);
  assert.ok(step(h, 0.016).ok);
  assert.equal(h.step_count, 2);
  assert.equal(frame(h).value.step_count, 2);
  for (const bad of [0.017, 0.0160000001, 0.015999999999999997, 0, -0.016, NaN, Infinity, -Infinity, '0.016', null, undefined, 1, 0.032]) {
    const e = expectErr(step(h, bad), 'StepError', 'InvalidDeltaTime');
    assert.equal(e.expected, 0.016);
    assert.ok(Object.is(e.actual, bad), `actual を保つ: ${String(bad)}`);
    assert.equal(h.step_count, 2, `${String(bad)} で進まない`);
  }
  assert.ok(step(h, 0.016).ok);
  assert.equal(h.step_count, 3);
  // step は有効パラメータを変えない
  assert.deepEqual(frame(h).value.commands, frame(loaded()).value.commands);
});

// ---- frame -----------------------------------------------------------------

test('frame: 同一入力で 2 回続けて完全一致する（決定的）', () => {
  const run = () => {
    const h = loaded();
    assert.ok(set_params(h, { head_yaw: 17.3, hair_sway: -0.37 }).ok);
    for (let i = 0; i < 5; i++) assert.ok(step(h, 0.016).ok);
    return JSON.stringify(frame(h).value);
  };
  assert.equal(run(), run());
  const h = loaded();
  assert.equal(JSON.stringify(frame(h).value), JSON.stringify(frame(h).value));
  const f = frame(h).value;
  assert.deepEqual(Object.keys(f), ['spec_digest', 'step_count', 'commands']);
  assert.deepEqual(Object.keys(f.commands[0]), ['part_id', 'asset_id', 'asset_sha256', 'draw_order', 'opacity', 'vertices', 'uvs', 'triangles']);
  assert.deepEqual(f.commands.map((c) => c.part_id), ['part_face', 'part_hair', 'part_ribbon']);
  // 返した値を書き換えても内部状態は変わらない
  f.commands[0].vertices[0][0] = 1e9;
  assert.notEqual(frame(h).value.commands[0].vertices[0][0], 1e9);
});

// 変形評価の検証用に、手計算できる仕様を作る。
function evalSpec(mutate) {
  return signed((s) => {
    s.parameters = [
      { default: 0, id: 'p_t', max: 10, min: -10, type: 'Float', unit: 'px' },
      { default: 0, id: 'p_w', max: 1, min: -1, type: 'Float', unit: 'ratio' },
    ];
    s.input_mappings = [];
    s.physics = [];
    s.invariants.order_invariants = [];
    s.deformers = [
      {
        id: 'd_root', kind: 'transform', parent_id: '', param_id: 'p_t', warp_grid: null,
        transform_keys: [
          { param: 0, tx: 0, ty: 0, rot_deg: 0, sx: 1, sy: 1, dz: 0 },
          { param: 10, tx: 100, ty: 20, rot_deg: 0, sx: 1, sy: 1, dz: 5 },
        ],
      },
      {
        id: 'd_child', kind: 'warp', parent_id: 'd_root', param_id: 'p_w', transform_keys: [],
        warp_grid: {
          x_min: -100, x_max: 100, y_min: -100, y_max: 100,
          keys: [
            { param: -1, offsets: [[0, 0], [0, 0], [0, 0], [0, 0]] },
            { param: 1, offsets: [[2, 0], [2, 0], [2, 0], [2, 0]] },
          ],
        },
      },
    ];
    for (const p of s.parts) p.deformer_id = 'd_child';
    mutate(s);
  });
}
const vertexOf = (frameValue, partId, i) => frameValue.commands.find((c) => c.part_id === partId).vertices[i];

test('frame: 親子の連鎖（ワープ → 親の変換）・キー補間・dz の加算', () => {
  const spec = evalSpec(() => {});
  const h = loaded(spec);
  // p_w = 1 → ワープ変位 (+2, 0)、p_t = 5 → 親の平行移動 (50, 10)、dz = 2.5
  assert.ok(set_params(h, { p_t: 5, p_w: 1 }).ok);
  const f = frame(h).value;
  const face = f.commands.find((c) => c.part_id === 'part_face');
  assert.deepEqual(face.vertices[0], [-100 + 2 + 50, -100 + 10]); // 先にワープ、次に親の変換
  assert.deepEqual(face.vertices[3], [100 + 2 + 50, 100 + 10]);
  assert.equal(face.draw_order, 10 + 2.5);
  assert.equal(f.commands.find((c) => c.part_id === 'part_ribbon').draw_order, 30 + 2.5);
  // p_w = 0 は補間の中点（キー -1 と 1 の間）: 変位 +1
  assert.ok(set_params(h, { p_t: 0, p_w: 0 }).ok);
  assert.deepEqual(vertexOf(frame(h).value, 'part_face', 0), [-100 + 1, -100]);
  // キー範囲外はそれぞれ端のキーで止まる（p_t の上限は 10 = 最後のキー）
  assert.ok(set_params(h, { p_t: 10, p_w: -1 }).ok);
  const e = frame(h).value;
  assert.deepEqual(vertexOf(e, 'part_face', 0), [-100 + 100, -100 + 20]);
  assert.equal(e.commands[0].draw_order, 15);
});

test('frame: 変換デフォーマは 拡縮 → 回転 → 平行移動 の順に適用する', () => {
  const spec = evalSpec((s) => {
    s.deformers = [{
      id: 'd_root', kind: 'transform', parent_id: '', param_id: 'p_t', warp_grid: null,
      transform_keys: [
        { param: 0, tx: 7, ty: 3, rot_deg: 90, sx: 2, sy: 3, dz: 0 },
        { param: 10, tx: 7, ty: 3, rot_deg: 90, sx: 2, sy: 3, dz: 0 },
      ],
    }];
    for (const p of s.parts) p.deformer_id = 'd_root';
    s.meshes[0].vertices = [[1, 0], [0, 1], [1, 1], [-1, 0]];
  });
  const f = frame(loaded(spec)).value;
  const v = f.commands.find((c) => c.part_id === 'part_face').vertices;
  // (1,0) → 拡縮 (2,0) → 90° 回転 (0,2) → 平行移動 (7,5)。90° の正弦・余弦は Taylor 級数なので近似値（参照実装と同一）
  assert.ok(Math.abs(v[0][0] - 7) < 1e-9 && Math.abs(v[0][1] - 5) < 1e-9, JSON.stringify(v[0]));
  // (0,1) → (0,3) → (-3,0) → (4,3)
  assert.ok(Math.abs(v[1][0] - 4) < 1e-9 && Math.abs(v[1][1] - 3) < 1e-9, JSON.stringify(v[1]));
});

test('frame: effective_draw_order の昇順に整列し、同点は基準 draw_order、さらに part_id の UTF-8 バイト順', () => {
  // ① effective_draw_order: dz で順序が入れ替わる
  const swap = evalSpec((s) => {
    s.parts[0].deformer_id = 'd_child'; // part_face: 基準 10、dz が加わる
    s.parts[1].deformer_id = ''; // part_hair: 基準 20、dz なし
    s.parts[2].deformer_id = ''; // part_ribbon: 基準 30
  });
  const h = loaded(swap);
  assert.deepEqual(frame(h).value.commands.map((c) => c.part_id), ['part_face', 'part_hair', 'part_ribbon']);
  assert.ok(set_params(h, { p_t: 10 }).ok); // part_face の実効順 10 + 5 = 15（まだ hair の 20 より前）
  assert.deepEqual(frame(h).value.commands.map((c) => c.part_id), ['part_face', 'part_hair', 'part_ribbon']);
  const swap2 = evalSpec((s) => {
    s.parts[0].draw_order = 18; // part_face: 18 → p_t = 10 で 23 となり hair(20) の後ろへ
    s.parts[1].deformer_id = '';
    s.parts[2].deformer_id = '';
  });
  const h2 = loaded(swap2);
  assert.deepEqual(frame(h2).value.commands.map((c) => c.part_id), ['part_face', 'part_hair', 'part_ribbon']);
  assert.ok(set_params(h2, { p_t: 10 }).ok);
  assert.deepEqual(frame(h2).value.commands.map((c) => c.part_id), ['part_hair', 'part_face', 'part_ribbon']);

  // ② 実効順が同点で基準 draw_order が違う: 基準の昇順（さらに同点は part_id 順）
  const tie3 = evalSpec((s) => {
    // 実効順は同点 (20) だが基準が違う: part_a は基準 15 + dz 5（p_t = 10）、part_b は基準 20
    s.parts[0].id = 'part_a'; s.parts[0].draw_order = 15; s.parts[0].deformer_id = 'd_root';
    s.parts[1].id = 'part_b'; s.parts[1].draw_order = 20; s.parts[1].deformer_id = '';
    s.parts[2].id = 'part_c'; s.parts[2].draw_order = 20; s.parts[2].deformer_id = '';
  });
  const h3 = loaded(tie3);
  assert.ok(set_params(h3, { p_t: 10 }).ok);
  // 実効順: a = 20, b = 20, c = 20。基準: a = 15 < b = c = 20。b と c は part_id で b < c
  assert.deepEqual(frame(h3).value.commands.map((c) => c.part_id), ['part_a', 'part_b', 'part_c']);
  const tie4 = evalSpec((s) => {
    s.parts[0].id = 'part_z'; s.parts[0].draw_order = 15; s.parts[0].deformer_id = 'd_root';
    s.parts[1].id = 'part_b'; s.parts[1].draw_order = 20; s.parts[1].deformer_id = '';
    s.parts[2].id = 'part_a'; s.parts[2].draw_order = 20; s.parts[2].deformer_id = '';
  });
  const h4 = loaded(tie4);
  assert.ok(set_params(h4, { p_t: 10 }).ok);
  // 基準 draw_order（15 < 20）が part_id より優先される: z（基準 15）が a・b（基準 20）より先
  assert.deepEqual(frame(h4).value.commands.map((c) => c.part_id), ['part_z', 'part_a', 'part_b']);
});

test('frame: part_id の整列は UTF-8 バイト辞書順（UTF-16 コード単位順と結果が異なる ID の組）', () => {
  const idA = '～'; // UTF-8: EF BD 9E
  const idB = '😀'; // UTF-8: F0 9F 98 80（UTF-16 では D83D が FF5E より小さい）
  const mk = (first, second) =>
    signed((s) => {
      s.parts[0].id = first;
      s.parts[1].id = second;
      s.parts[0].draw_order = 10;
      s.parts[1].draw_order = 10;
      s.parts[2].draw_order = 99;
      s.invariants.order_invariants = [];
    });
  for (const [x, y] of [[idA, idB], [idB, idA]]) {
    const f = frame(loaded(mk(x, y))).value;
    assert.deepEqual(f.commands.map((c) => c.part_id).slice(0, 2), [idA, idB], '定義順に依らず UTF-8 バイト順');
    assert.ok(idA > idB, 'UTF-16 コード単位順なら逆になる');
  }
  // 参照実装・書き出し器の draw_order_tiebreak バリアントがあれば、それも同順で整列する
  if (tiebreakPath) {
    const v = JSON.parse(readFileSync(tiebreakPath, 'utf8'));
    const h = loaded(v, Object.fromEntries(v.spec.assets.map((a) => [a.id, { bytes: enc.encode(`karakuri:sample:siji:${a.id}:v1`), sha256: a.sha256 }])));
    assert.ok(set_params(h, { head_yaw: 30 }).ok); // test.sh の参照実装試験 9b と同じ姿勢: 全パーツの実効順が 20.0 で同点
    const f = frame(h).value;
    assert.deepEqual(f.commands.map((c) => c.draw_order), [20, 20, 20]);
    assert.deepEqual(f.commands.map((c) => c.part_id), ['part_z', 'part_a', 'part_b']); // 基準 draw_order 10 → 20 → 30
  }
});

test('frame: 非有限の評価結果は描画指示を出さず FrameError（NonFiniteOutput）で失敗を閉じる', () => {
  // 頂点座標のオーバーフロー（1e308 × 1e308）
  const big = evalSpec((s) => {
    s.deformers[0].transform_keys[0].sx = 1e308;
    s.deformers[0].transform_keys[1].sx = 1e308;
    s.meshes[0].vertices = [[1e308, 0], [0, 1], [1, 1], [-1, 0]];
  });
  const h = loaded(big);
  const e = expectErr(frame(h), 'FrameError', 'NonFiniteOutput');
  assert.equal(e.part_id, 'part_face');
  assert.equal(e.target, 'part_face');
  assert.ok(e.detail.includes('頂点'));
  assert.equal(frame(h).value, undefined);
  // 実効描画順のオーバーフロー（基準 1.7e308 + dz 1.7e308）
  const order = evalSpec((s) => {
    s.deformers[0].transform_keys[1].dz = 1.7e308;
    s.deformers[0].transform_keys[0].dz = 1.7e308;
    s.parts[0].deformer_id = 'd_root';
    s.parts[0].draw_order = 1.7e308;
  });
  const e2 = expectErr(frame(loaded(order)), 'FrameError', 'NonFiniteOutput');
  assert.ok(e2.detail.includes('実効描画順'));
  // 拒否の後も、同じハンドルは正常な入力に戻れば frame できる（状態を壊さない）
  const h3 = loaded(evalSpec(() => {}));
  assert.ok(frame(h3).ok);
});

test('frame: -0.0 は 0.0 に正規化して返す（正規 JSON と同じ）', () => {
  const spec = evalSpec((s) => {
    s.meshes[0].vertices = [[-0.0, -0.0], [0, 1], [1, 1], [-1, 0]];
    s.parts[0].deformer_id = '';
    s.parts[0].draw_order = -0.0;
  });
  const f = frame(loaded(spec)).value;
  const c = f.commands.find((x) => x.part_id === 'part_face');
  assert.ok(Object.is(c.vertices[0][0], 0) && Object.is(c.vertices[0][1], 0));
  assert.ok(Object.is(c.draw_order, 0));
});

// ---- Sigil 参照実装との一致（参照実装が渡されたとき。2-4 の自動比較ではなく、評価規則の共有の確認） -----------

if (referencePath) {
  test('frame: Sigil 参照実装の出力と完全一致する（複数の姿勢・step_count）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'karakuri-backend-'));
    const poses = [
      {},
      { head_yaw: 17.3, hair_sway: -0.37 },
      { head_yaw: -30, hair_sway: 1 },
      { head_yaw: 30, hair_sway: -1 },
      { head_yaw: -12.5, hair_sway: 0.0001 },
    ];
    for (const [i, pose] of poses.entries()) {
      const paramsFile = join(dir, `pose${i}.json`);
      writeFileSync(paramsFile, JSON.stringify(pose));
      const args = [samplePath, '--step-count', String(i), ...(i === 0 ? [] : ['--params', paramsFile])];
      const ref = JSON.parse(execFileSync(referencePath, args, { encoding: 'utf8' }));
      const h = loaded();
      if (i > 0) assert.ok(set_params(h, pose).ok);
      for (let k = 0; k < i; k++) assert.ok(step(h, 0.016).ok);
      assert.deepEqual(frame(h).value, ref, `姿勢 ${i}`);
    }
  });
}

console.log(`browser backend: ${passed} tests passed`);
