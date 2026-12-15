// 消費側ペイロード一致確認の試験（ADR 0100 決定 2・4）。外部依存なし。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyPayloadCheck, expectedDependencies, payloadMismatch } from './karakuri-attest-payload.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`ok: ${name}`); };

const manifest = {
  format: 'karakuri-bundle', version: 1, spec_name: 'siji_minimal',
  spec_digest: 'a'.repeat(64),
  generator: {
    exporter: { id: 'karakuri-exporter', sha256: 'b'.repeat(64) },
    checker: { id: 'karakuri-checker', sha256: 'c'.repeat(64) },
    reference_impl: 'sigil-karakuri-ref', spec_version: 3,
  },
  source: { repo: 'goodnasubi/sigil-karakuri-stage', commit: 'd'.repeat(40) },
  files: [],
};
const goodPayload = () => ({
  artifact_kind: 'karakuri-bundle', artifact_name: 'siji_minimal', artifact_version: 'a'.repeat(64),
  artifact_sha256: 'e'.repeat(64), built_at: '2026-12-16T00:00:00Z',
  source_repo: 'goodnasubi/sigil-karakuri-stage', source_commit: 'd'.repeat(40),
  dependencies: [
    { name: 'karakuri-exporter', source: 'goodnasubi/sigil-karakuri-stage', pin: 'd'.repeat(40), sha256: 'b'.repeat(64) },
    { name: 'karakuri-checker', source: 'goodnasubi/sigil-karakuri-stage', pin: 'd'.repeat(40), sha256: 'c'.repeat(64) },
    { name: 'karakuri-spec', source: 'karakuri-bundle/spec.json', pin: 'spec-v3', sha256: 'a'.repeat(64) },
  ],
});

test('一致するペイロードは通る（dependencies の順序違いも可）', () => {
  assert.equal(payloadMismatch(goodPayload(), manifest), null);
  const p = goodPayload();
  p.dependencies = [...p.dependencies].reverse();
  assert.equal(payloadMismatch(p, manifest), null);
  assert.deepEqual(applyPayloadCheck('Verified', goodPayload(), manifest), { code: 'Verified', mismatch: null });
});

test('種別・仕様名・ダイジェスト・source の不一致は遮断', () => {
  for (const [k, v] of [['artifact_kind', 'manifest'], ['artifact_name', 'other'], ['artifact_version', 'f'.repeat(64)],
    ['source_repo', 'goodnasubi/other'], ['source_commit', '0'.repeat(40)]]) {
    const p = goodPayload(); p[k] = v;
    assert.ok(payloadMismatch(p, manifest), k);
    assert.equal(applyPayloadCheck('Verified', p, manifest).code, 'PolicyError', k);
  }
});

test('dependencies の欠落・余剰・値違い・余剰欄は遮断', () => {
  const cases = [
    (p) => { p.dependencies = p.dependencies.slice(0, 2); },
    (p) => { p.dependencies = [...p.dependencies, { name: 'x', source: 'y', pin: 'z', sha256: '0'.repeat(64) }]; },
    (p) => { p.dependencies[0] = { ...p.dependencies[0], sha256: '0'.repeat(64) }; },
    (p) => { p.dependencies[2] = { ...p.dependencies[2], pin: 'spec-v2' }; },
    (p) => { p.dependencies[1] = { ...p.dependencies[1], extra: 1 }; },
    (p) => { p.dependencies = null; },
  ];
  for (const mutate of cases) {
    const p = goodPayload(); mutate(p);
    assert.ok(payloadMismatch(p, manifest));
  }
});

test('source が空の束・ペイロード欠落は遮断。Verified 以外の結果は変えない', () => {
  const empty = { ...manifest, source: { repo: '', commit: '' } };
  assert.equal(expectedDependencies(empty), null);
  assert.ok(payloadMismatch(goodPayload(), empty));
  assert.ok(payloadMismatch(null, manifest));
  assert.deepEqual(applyPayloadCheck('Unsigned', null, manifest), { code: 'Unsigned', mismatch: null });
  assert.deepEqual(applyPayloadCheck('InvalidSignature', goodPayload(), manifest), { code: 'InvalidSignature', mismatch: null });
});

test('CLI: 一致で 0、不一致・証明なしで 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'karakuri-payload-'));
  writeFileSync(join(dir, 'bundle.json'), JSON.stringify(manifest));
  const cli = join(ROOT, 'browser/check_attest_payload.mjs');
  let r = spawnSync('node', [cli, dir], { encoding: 'utf8' });
  assert.equal(r.status, 1, '証明なし');
  writeFileSync(join(dir, 'bundle.json.attest.json'), JSON.stringify({ payload: goodPayload() }));
  execFileSync('node', [cli, dir]);
  const bad = goodPayload(); bad.artifact_name = 'tampered';
  writeFileSync(join(dir, 'bundle.json.attest.json'), JSON.stringify({ payload: bad }));
  r = spawnSync('node', [cli, dir], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /PolicyError/);
});

test('欠落欄が両側で欠けても一致扱いにならない', () => {
  const noName = { ...manifest }; delete noName.spec_name;
  const p1 = goodPayload(); delete p1.artifact_name;
  assert.ok(payloadMismatch(p1, noName));
  const empty = { ...manifest, spec_name: '', spec_digest: '' };
  const p2 = goodPayload(); p2.artifact_name = ''; p2.artifact_version = '';
  assert.ok(payloadMismatch(p2, empty));
  const noVer = { ...manifest, generator: { ...manifest.generator } }; delete noVer.generator.spec_version;
  assert.equal(expectedDependencies(noVer), null);
  const nullSha = { ...manifest, generator: { ...manifest.generator, exporter: { id: 'x', sha256: null } } };
  assert.equal(expectedDependencies(nullSha), null);
  assert.ok(payloadMismatch(goodPayload(), nullSha));
});

console.log(`ok: ${passed} 件`);
