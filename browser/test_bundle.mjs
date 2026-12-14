// Karakuri 段 4-2: 連携束の書き出し CLI（sigil/karakuri/bundle.sigil）と検証（browser/karakuri-bundle.mjs）の試験。
// 使い方: node browser/test_bundle.mjs <書き出しCLI> <書き出し器> <チェッカ> <verified の仕様> <反例ありの仕様> <ダイジェスト改ざんの仕様>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SIZE_LIMITS, verifyBundle } from './karakuri-bundle.mjs';

const [writer, exporter, checker, okSpec, ceSpec, badSpec] = process.argv.slice(2);
assert.ok(badSpec, '使い方: node test_bundle.mjs <書き出しCLI> <書き出し器> <チェッカ> <ok仕様> <反例仕様> <改ざん仕様>');
const tmp = mkdtempSync(join(tmpdir(), 'karakuri-bundle-'));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const fileSha = (p) => sha(readFileSync(p));
const EXP = fileSha(exporter);
const CHK = fileSha(checker);
let n = 0;
const fresh = () => join(tmp, `d${(n += 1)}`);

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

function runChecker(specPath) {
  const r = spawnSync(checker, [specPath], { encoding: 'buffer' });
  const out = join(tmp, `res_${(n += 1)}.json`);
  writeFileSync(out, r.stdout);
  return { path: out, code: r.status };
}
function write(spec, res, out, extra = []) {
  return spawnSync(writer, [spec, res, out, '--exporter-sha256', EXP, '--checker-sha256', CHK, ...extra], { encoding: 'utf8' });
}
const OK_RES = runChecker(okSpec);
const CE_RES = runChecker(ceSpec);
const BAD_RES = runChecker(badSpec);
assert.deepEqual([OK_RES.code, CE_RES.code, BAD_RES.code], [0, 1, 2]);

function makeBundle(spec = okSpec, res = OK_RES.path, extra = []) {
  const out = fresh();
  const r = write(spec, res, out, extra);
  assert.equal(r.status, 0, r.stderr);
  return out;
}
const reasonOf = (dir) => {
  const v = verifyBundle(dir);
  return v.ok ? 'OK' : v.reason;
};
// マニフェストを書き換えて保存する（正規 JSON: キーを辞書順・compact）
const canon = (v) => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
function editManifest(dir, fn) {
  const m = JSON.parse(readFileSync(join(dir, 'bundle.json'), 'utf8'));
  fn(m);
  writeFileSync(join(dir, 'bundle.json'), canon(m));
}
// ファイルを差し替えて、マニフェストの sha256・bytes も合わせる（結び付け 1 を通して他の拒否を試すため）
function replaceFile(dir, name, buf) {
  writeFileSync(join(dir, name), buf);
  editManifest(dir, (m) => {
    const f = m.files.find((x) => x.path === name);
    f.sha256 = sha(buf);
    f.bytes = buf.length;
  });
}

test('書き出し: 3 ファイルを決定的に書く（同じ入力から同じバイト列）。ソース指定ありでも同様', () => {
  for (const extra of [[], ['--source-repo', 'goodnasubi/sigil-karakuri-stage', '--source-commit', 'a'.repeat(40)]]) {
    const a = makeBundle(okSpec, OK_RES.path, extra);
    const b = makeBundle(okSpec, OK_RES.path, extra);
    assert.deepEqual(readdirSync(a).sort(), ['bundle.json', 'check-result.json', 'spec.json']);
    for (const f of readdirSync(a)) assert.ok(readFileSync(join(a, f)).equals(readFileSync(join(b, f))), f);
  }
});

test('書き出し: spec.json・check-result.json は元の出力とバイト列が一致し、マニフェストは §6.2 の形で受理される', () => {
  for (const [spec, res] of [[okSpec, OK_RES.path], [ceSpec, CE_RES.path]]) {
    const dir = makeBundle(spec, res);
    assert.ok(readFileSync(join(dir, 'spec.json')).equals(readFileSync(spec)));
    assert.ok(readFileSync(join(dir, 'check-result.json')).equals(readFileSync(res)));
    const m = JSON.parse(readFileSync(join(dir, 'bundle.json'), 'utf8'));
    assert.equal(m.format, 'karakuri-bundle');
    assert.equal(m.version, 1);
    assert.deepEqual(m.files.map((f) => [f.path, f.role]), [['check-result.json', 'check_result'], ['spec.json', 'spec']]);
    assert.deepEqual(m.source, { commit: '', repo: '' });
    assert.equal(m.generator.exporter.sha256, EXP);
    assert.equal(m.generator.checker.sha256, CHK);
    assert.equal(readFileSync(join(dir, 'bundle.json'), 'utf8'), canon(m), 'マニフェストは正規 JSON（キー辞書順・compact・末尾改行なし）');
    assert.deepEqual(verifyBundle(dir), { ok: true });
  }
});

test('書き出し: 検査結果が unverified のときは束を作らない（出力ディレクトリも作らない）', () => {
  const out = fresh();
  const r = write(badSpec, BAD_RES.path, out);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /束を作らない/);
  assert.equal(existsSync(out), false);
});

test('書き出し: 別仕様の検査結果・source の片方だけ・形式不正の引数は拒否する（束を作らない）', () => {
  const o1 = fresh();
  const r1 = write(okSpec, CE_RES.path, o1);
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /SpecDigestMismatch/);
  assert.equal(existsSync(o1), false);
  const o2 = fresh();
  assert.equal(write(okSpec, OK_RES.path, o2, ['--source-repo', 'x/y']).status, 2);
  assert.equal(write(okSpec, OK_RES.path, o2, ['--source-repo', 'x/y', '--source-commit', 'ABC']).status, 2);
  assert.equal(spawnSync(writer, [okSpec, OK_RES.path, o2, '--exporter-sha256', 'zz', '--checker-sha256', CHK]).status, 2);
  assert.equal(existsSync(o2), false);
});

test('書き出し: 空でない既存の出力ディレクトリへは何も書かず終了コード 2 で拒否し、既存ファイルも変えない。空の既存ディレクトリへは書ける', () => {
  const dir = fresh();
  mkdirSync(dir);
  writeFileSync(join(dir, 'notes.txt'), '前回の残り');
  const r = write(okSpec, OK_RES.path, dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /空でない/);
  assert.deepEqual(readdirSync(dir), ['notes.txt']);
  assert.equal(readFileSync(join(dir, 'notes.txt'), 'utf8'), '前回の残り');
  // 既存の束への再書き出しも拒否する（上書きしない）
  const bundle = makeBundle();
  const before = readFileSync(join(bundle, 'bundle.json'));
  assert.equal(write(okSpec, OK_RES.path, bundle).status, 2);
  assert.ok(readFileSync(join(bundle, 'bundle.json')).equals(before));
  // 空の既存ディレクトリには書ける
  const empty = fresh();
  mkdirSync(empty);
  assert.equal(write(okSpec, OK_RES.path, empty).status, 0);
  assert.equal(reasonOf(empty), 'OK');
});

test('検証: 受理（証明ファイル bundle.json.attest.json があっても中身を見ず受理する）', () => {
  const dir = makeBundle();
  assert.equal(reasonOf(dir), 'OK');
  writeFileSync(join(dir, 'bundle.json.attest.json'), '証明（検証の対象外。中身は何でもよい）');
  assert.equal(reasonOf(dir), 'OK');
});

test('拒否 BundleDigestMismatch: 検査結果・仕様・マニフェストの改ざん', () => {
  let dir = makeBundle();
  writeFileSync(join(dir, 'check-result.json'), readFileSync(join(dir, 'check-result.json'), 'utf8').replace('verified', 'verifieD'));
  assert.equal(reasonOf(dir), 'BundleDigestMismatch');
  dir = makeBundle();
  writeFileSync(join(dir, 'spec.json'), `${readFileSync(join(dir, 'spec.json'), 'utf8')} `);
  assert.equal(reasonOf(dir), 'BundleDigestMismatch');
  dir = makeBundle();
  editManifest(dir, (m) => { m.files[1].sha256 = '0'.repeat(64); });
  assert.equal(reasonOf(dir), 'BundleDigestMismatch');
  dir = makeBundle();
  editManifest(dir, (m) => { m.files[0].bytes += 1; });
  assert.equal(reasonOf(dir), 'BundleDigestMismatch');
});

test('拒否 SpecDigestMismatch: 別仕様の検査結果への入れ替え、仕様の digest 改ざん、マニフェストの spec_digest 不一致', () => {
  let dir = makeBundle();
  replaceFile(dir, 'check-result.json', readFileSync(CE_RES.path)); // 別仕様（反例ありの仕様）の検査結果。結び付け 1 は通る
  assert.equal(reasonOf(dir), 'SpecDigestMismatch');
  dir = makeBundle();
  replaceFile(dir, 'spec.json', readFileSync(badSpec)); // digest 欄を改ざんした仕様。結び付け 1 は通る
  assert.equal(reasonOf(dir), 'SpecDigestMismatch');
  dir = makeBundle();
  editManifest(dir, (m) => { m.spec_digest = 'f'.repeat(64); });
  assert.equal(reasonOf(dir), 'SpecDigestMismatch');
});

test('拒否（結び付け 1 を通したうえで各欄だけを破る）: 仕様名の不一致・spec_version・unverified の検査結果', () => {
  // マニフェストの spec_name だけを書き換える（実測の SHA-256 はマニフェスト自体を対象にしない）
  let dir = makeBundle();
  editManifest(dir, (m) => { m.spec_name = 'forged_name'; });
  assert.equal(reasonOf(dir), 'SpecDigestMismatch');
  // 検査結果の spec_name だけを書き換え、マニフェストの sha256・bytes を合わせる
  dir = makeBundle();
  const res0 = JSON.parse(readFileSync(join(dir, 'check-result.json'), 'utf8'));
  res0.spec_name = 'forged_name';
  replaceFile(dir, 'check-result.json', Buffer.from(JSON.stringify(res0)));
  assert.equal(reasonOf(dir), 'SpecDigestMismatch');
  // generator.spec_version の改ざん
  dir = makeBundle();
  editManifest(dir, (m) => { m.generator.spec_version = 2; });
  assert.equal(reasonOf(dir), 'UnknownFormat');
  // 検査結果の verdict を unverified に差し替える（spec_digest は一致のまま）。手作りの束でも読み手が拒否する
  for (const verdict of ['unverified', 'bogus']) {
    dir = makeBundle();
    const res = JSON.parse(readFileSync(join(dir, 'check-result.json'), 'utf8'));
    res.verdict = verdict;
    replaceFile(dir, 'check-result.json', Buffer.from(JSON.stringify(res)));
    assert.equal(reasonOf(dir), 'UnknownFormat', verdict);
  }
});

test('拒否 UnknownFormat: 未知のマニフェスト版・形式名、検査結果・仕様の未知の版', () => {
  let dir = makeBundle();
  editManifest(dir, (m) => { m.version = 2; });
  assert.equal(reasonOf(dir), 'UnknownFormat');
  dir = makeBundle();
  editManifest(dir, (m) => { m.format = 'karakuri-bundle-x'; });
  assert.equal(reasonOf(dir), 'UnknownFormat');
  dir = makeBundle();
  const res = JSON.parse(readFileSync(join(dir, 'check-result.json'), 'utf8'));
  res.version = 2;
  replaceFile(dir, 'check-result.json', Buffer.from(JSON.stringify(res)));
  assert.equal(reasonOf(dir), 'UnknownFormat');
  dir = makeBundle();
  const spec = JSON.parse(readFileSync(join(dir, 'spec.json'), 'utf8'));
  spec.version = 2;
  replaceFile(dir, 'spec.json', Buffer.from(JSON.stringify(spec)));
  assert.equal(reasonOf(dir), 'UnknownFormat');
});

test('拒否 MissingField: 必須欄の欠落・余分な欄・files の集合の違反・source の片方だけ空・ファイル欠落', () => {
  const cases = {
    'マニフェストの欄の欠落': (m) => { delete m.generator; },
    'マニフェストの余分な欄': (m) => { m.extra = 1; },
    'generator の余分な欄': (m) => { m.generator.extra = 1; },
    'files の重複（spec.json を 2 回）': (m) => { m.files[0] = { ...m.files[1] }; },
    'files の欠落': (m) => { m.files.pop(); },
    'files の余分な要素': (m) => { m.files.push({ ...m.files[1] }); },
    'files の role の入れ替え': (m) => { [m.files[0].role, m.files[1].role] = [m.files[1].role, m.files[0].role]; },
    'files の余分な欄': (m) => { m.files[0].extra = 1; },
    'source の片方だけ空': (m) => { m.source = { commit: '', repo: 'x/y' }; },
    'source.commit の形式不正': (m) => { m.source = { commit: 'xyz', repo: 'x/y' }; },
    'sha256 の形式不正': (m) => { m.generator.exporter.sha256 = 'abc'; },
  };
  for (const [name, fn] of Object.entries(cases)) {
    const dir = makeBundle();
    editManifest(dir, fn);
    assert.equal(reasonOf(dir), 'MissingField', name);
  }
  const dir = makeBundle();
  writeFileSync(join(dir, 'bundle.json'), '{bad');
  assert.equal(reasonOf(dir), 'MissingField');
  const dir2 = makeBundle();
  unlinkSync(join(dir2, 'check-result.json')); // 束のファイルの欠落
  assert.equal(reasonOf(dir2), 'MissingField');
});

test('拒否 ExtraFile: 余剰ファイル・ディレクトリ（bundle.json.attest.json は例外）', () => {
  let dir = makeBundle();
  writeFileSync(join(dir, 'notes.txt'), 'x');
  assert.equal(reasonOf(dir), 'ExtraFile');
  dir = makeBundle();
  mkdirSync(join(dir, 'sub'));
  assert.equal(reasonOf(dir), 'ExtraFile');
  dir = makeBundle();
  writeFileSync(join(dir, 'bundle.json.attest.json'), 'x');
  writeFileSync(join(dir, 'bundle.json.attest.json.bak'), 'x');
  assert.equal(reasonOf(dir), 'ExtraFile');
});

test('拒否 PathEscape: マニフェストの path の .. ・絶対パス・サブディレクトリ、束内のリンク', () => {
  for (const p of ['../spec.json', '/etc/passwd', 'sub/spec.json', '..\\spec.json']) {
    const dir = makeBundle();
    editManifest(dir, (m) => { m.files[1].path = p; });
    assert.equal(reasonOf(dir), 'PathEscape', p);
  }
  // 束の中のファイルがリンクに置き換わっている（束の外を指せる）場合も拒否する
  const dir = makeBundle();
  const real = join(tmp, 'outside.json');
  writeFileSync(real, readFileSync(join(dir, 'spec.json')));
  unlinkSync(join(dir, 'spec.json'));
  symlinkSync(real, join(dir, 'spec.json'));
  assert.equal(reasonOf(dir), 'PathEscape');
});

test('拒否 SizeLimitExceeded: §6.3 の上限（64 KiB・1 MiB・16 MiB）を超える入力', () => {
  assert.deepEqual(SIZE_LIMITS, { 'bundle.json': 65536, 'check-result.json': 1048576, 'spec.json': 16777216 });
  for (const [name, limit] of Object.entries(SIZE_LIMITS)) {
    const dir = makeBundle();
    writeFileSync(join(dir, name), Buffer.alloc(limit + 1, 32)); // 読む前にサイズで拒否する（マニフェストと食い違っていてもサイズが先）
    assert.equal(reasonOf(dir), 'SizeLimitExceeded', name);
  }
  // 上限ちょうどは SizeLimitExceeded にならない（別の理由で拒否される）
  const dir = makeBundle();
  writeFileSync(join(dir, 'bundle.json'), Buffer.alloc(SIZE_LIMITS['bundle.json'], 32));
  assert.notEqual(reasonOf(dir), 'SizeLimitExceeded');
});

test('検証 CLI: 受理は終了コード 0、拒否は 1 で理由の語を JSON で出す', () => {
  const cli = new URL('./verify_bundle.mjs', import.meta.url).pathname;
  const good = makeBundle();
  const r0 = spawnSync('node', [cli, good], { encoding: 'utf8' });
  assert.equal(r0.status, 0);
  assert.deepEqual(JSON.parse(r0.stdout), { ok: true });
  writeFileSync(join(good, 'stray.txt'), 'x');
  const r1 = spawnSync('node', [cli, good], { encoding: 'utf8' });
  assert.equal(r1.status, 1);
  assert.equal(JSON.parse(r1.stdout).reason, 'ExtraFile');
  assert.equal(spawnSync('node', [cli], { encoding: 'utf8' }).status, 2);
});

console.log(`ok: ${passed} 件`);
