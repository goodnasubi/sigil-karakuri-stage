// Karakuri 段 4-1: 検査結果 karakuri-check-result v1 の契約（docs/spec-format.md §4.1）と、
// 連携束 karakuri-bundle v1 の形式の文書固定（§6）への、既存チェッカ出力の適合を確かめる形式試験。
// 使い方: node browser/test_check_result_contract.mjs <チェッカ> <spec.json> [<他の仕様 JSON>...]
// 先頭の仕様は verified、続く仕様は何でもよい（出力が契約に適合すればよい）。壊れた入力・存在しないファイルも自前で作る。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as backend from './karakuri-backend.mjs';

const [checker, ...specPaths] = process.argv.slice(2);
assert.ok(checker && specPaths.length >= 1, '使い方: node test_check_result_contract.mjs <チェッカ> <spec.json>...');
const DOC = readFileSync(fileURLToPath(new URL('../docs/spec-format.md', import.meta.url)), 'utf8');

const TOP_KEYS = [
  'counterexamples', 'coverage', 'format', 'has_unverified_scope', 'layers', 'reason',
  'spec_digest', 'spec_name', 'unverified_scope', 'verdict', 'verdict_ja', 'version',
];
const VERDICTS = ['counterexample', 'unverified', 'verified'];
const VERDICT_JA = { verified: '検証済み', counterexample: '反例あり', unverified: '未検証' };
const EXIT = { verified: 0, counterexample: 1, unverified: 2 };
const LAYERS_OF_CE = ['exhaustive', 'static'];
const HEX64 = /^[0-9a-f]{64}$/;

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

function run(path) {
  const r = spawnSync(checker, [path], { encoding: 'utf8' });
  assert.equal(r.error, undefined);
  return { code: r.status, stdout: r.stdout, json: JSON.parse(r.stdout) };
}

// 契約（§4.1）への適合を確かめる。違反は assert で落ちる。
function assertContract(res, label) {
  const o = res.json;
  // spec_name は verified・counterexample のときだけ出る（unverified の出力には欄が無い。§4.1）
  const expectKeys = o.verdict === 'unverified' ? TOP_KEYS.filter((k) => k !== 'spec_name') : TOP_KEYS;
  assert.deepEqual(Object.keys(o).sort(), expectKeys, `${label}: トップレベルの欄の集合`);
  assert.equal(o.format, 'karakuri-check-result', label);
  assert.equal(o.version, 1, label);
  assert.ok(VERDICTS.includes(o.verdict), `${label}: verdict は閉集合 (${o.verdict})`);
  assert.equal(o.verdict_ja, VERDICT_JA[o.verdict], label);
  assert.equal(res.code, EXIT[o.verdict], `${label}: 終了コードは verdict に対応`);
  assert.equal(typeof o.reason, 'string', label);
  assert.equal(typeof o.has_unverified_scope, 'boolean', label);
  assert.ok(Array.isArray(o.unverified_scope) && o.unverified_scope.every((x) => typeof x === 'string'), label);
  if (o.has_unverified_scope) assert.ok(o.unverified_scope.length >= 1, `${label}: 未検証の範囲の説明`);
  assert.ok(o.spec_digest === '' || HEX64.test(o.spec_digest), `${label}: spec_digest は空か 64 桁 16 進`);
  if (o.verdict !== 'unverified') assert.equal(typeof o.spec_name, 'string', label);

  assert.ok(Array.isArray(o.counterexamples), label);
  assert.equal(o.counterexamples.length >= 1, o.verdict === 'counterexample', `${label}: 反例は counterexample のときだけ`);
  for (const ce of o.counterexamples) {
    for (const k of ['kind', 'layer', 'target_id', 'detail']) assert.equal(typeof ce[k], 'string', `${label}: 反例の ${k}`);
    assert.ok(ce.kind.length > 0, label);
    assert.ok(LAYERS_OF_CE.includes(ce.layer), `${label}: 反例の layer (${ce.layer})`);
  }

  assert.deepEqual(Object.keys(o.layers).sort(), ['exhaustive', 'runtime', 'static'], label);
  for (const name of ['static', 'exhaustive']) {
    const layer = o.layers[name];
    assert.ok(VERDICTS.includes(layer.verdict), `${label}: ${name} の verdict`);
    assert.ok(Array.isArray(layer.checks), label);
    for (const c of layer.checks) {
      assert.deepEqual(Object.keys(c).sort(), ['id', 'reason', 'verdict'], label);
      assert.ok(VERDICTS.includes(c.verdict), `${label}: ${name}/${c.id} の verdict`);
    }
  }
  assert.ok(VERDICTS.includes(o.layers.runtime.verdict), label);
  assert.equal(typeof o.layers.runtime.reason, 'string', label);

  if (o.coverage === null) {
    assert.equal(o.verdict, 'unverified', `${label}: coverage が null になるのは unverified だけ`);
  } else {
    assert.equal(typeof o.coverage, 'object', label);
    assert.equal(typeof o.coverage.random_seed, 'number', label);
  }
}

const mk = mkdtempSync(join(tmpdir(), 'karakuri-contract-'));
const results = specPaths.map((p) => ({ path: p, ...run(p) }));

test('契約: 先頭の仕様は verified で、既存出力が欄の集合・閉集合・終了コードに適合する', () => {
  assert.equal(results[0].json.verdict, 'verified');
  assert.equal(results[0].json.has_unverified_scope, true, 'verified でも未検証の範囲あり');
  for (const r of results) assertContract(r, r.path);
});

test('契約: 渡した全ての仕様の出力が適合し、少なくとも 1 件は反例ありまたは未検証を含む', () => {
  assert.ok(results.length >= 1);
  const verdicts = new Set(results.map((r) => r.json.verdict));
  assert.ok(verdicts.has('verified'));
  if (results.length > 1) assert.ok(verdicts.size >= 2, `判定の異なる入力が要る: ${[...verdicts]}`);
});

test('契約: spec_digest は検査した仕様の digest と一致し、spec_name は仕様名', () => {
  for (const r of results) {
    const spec = JSON.parse(readFileSync(r.path, 'utf8'));
    if (r.json.verdict === 'unverified') continue; // 入力が壊れた結果は仕様と結び付かない
    assert.equal(r.json.spec_digest, spec.digest, r.path);
    assert.equal(r.json.spec_name, spec.spec.name, r.path);
  }
});

test('契約: 決定的 — 同じ入力は同じバイト列', () => {
  for (const r of results) assert.equal(run(r.path).stdout, r.stdout, r.path);
});

test('契約: 壊れた入力・存在しないファイルは unverified（終了コード 2）で契約に適合する', () => {
  const bad = join(mk, 'bad.json');
  writeFileSync(bad, '{bad');
  const r1 = { path: bad, ...run(bad) };
  assertContract(r1, 'broken-json');
  assert.equal(r1.json.verdict, 'unverified');
  assert.equal(r1.json.coverage, null);
  assert.equal(r1.json.spec_digest, '');
  const r2 = { path: 'none', ...run(join(mk, 'nofile.json')) };
  assertContract(r2, 'no-file');
  assert.equal(r2.json.verdict, 'unverified');
  const wrongVersion = join(mk, 'v2.json');
  const base = JSON.parse(readFileSync(specPaths[0], 'utf8'));
  base.version = 2;
  writeFileSync(wrongVersion, JSON.stringify(base));
  const r3 = { path: wrongVersion, ...run(wrongVersion) };
  assertContract(r3, 'version-mismatch');
  assert.equal(r3.json.verdict, 'unverified');
});

test('版: 境界と仕様・検査結果の版は変わらない（karakuri-spec v3、check-result v1、境界 4 呼び出し）', () => {
  const base = JSON.parse(readFileSync(specPaths[0], 'utf8'));
  assert.equal(base.format, 'karakuri-spec');
  assert.equal(base.version, 3);
  assert.equal(results[0].json.version, 1);
  for (const fn of ['load', 'set_params', 'step', 'frame']) assert.equal(typeof backend[fn], 'function', fn);
  assert.ok(!('bundle' in backend), '境界に束の呼び出しを足さない');
});

// 文書固定の確認: 欄の集合・閉集合・上限の値が docs/spec-format.md の本文と食い違わない
test('文書: §4.1 は契約の欄の集合と 3 値の閉集合を載せている', () => {
  const sec = DOC.slice(DOC.indexOf('### 4.1 '), DOC.indexOf('## 5. '));
  for (const k of TOP_KEYS) assert.ok(sec.includes(`\`${k}\``), `§4.1 に欄 ${k}`);
  for (const v of VERDICTS) assert.ok(sec.includes(`"${v}"`), `§4.1 に verdict ${v}`);
});

test('文書: §6 は束の 3 ファイル・マニフェスト欄・拒否理由の語・上限の値を固定している', () => {
  const sec = DOC.slice(DOC.indexOf('## 6. '));
  for (const f of ['spec.json', 'check-result.json', 'bundle.json', 'bundle.json.attest.json']) assert.ok(sec.includes(`\`${f}\``), f);
  for (const k of ['format', 'version', 'files', 'spec_digest', 'spec_name', 'generator', 'source']) assert.ok(sec.includes(`\`${k}\``), `欄 ${k}`);
  for (const w of ['BundleDigestMismatch', 'SpecDigestMismatch', 'UnknownFormat', 'MissingField', 'ExtraFile', 'PathEscape', 'SizeLimitExceeded']) {
    assert.ok(sec.includes(`\`${w}\``), `理由の語 ${w}`);
  }
  for (const n of ['65536', '1048576', '16777216']) assert.ok(sec.includes(n), `上限 ${n}`);
  // 既存の出力は束の上限に収まる
  for (const r of results) assert.ok(Buffer.byteLength(r.stdout) <= 1048576, r.path);
  for (const p of specPaths) assert.ok(readFileSync(p).length <= 16777216, p);
});

console.log(`ok: ${passed} 件`);
