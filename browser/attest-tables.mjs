// 束 bundle.json から forge-attest verify 用の依存ロック表・許可表を作る（ADR 0100 決定 4）。
// 使い方: node browser/attest-tables.mjs <bundle-dir> <out-dir>
// dep-lock.json / dep-allowlist.json を out-dir へ書く。source が空の束は失敗（署名しない）。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectedDependencies } from './karakuri-attest-payload.mjs';

const [bundleDir, outDir] = process.argv.slice(2);
if (!bundleDir || !outDir) { console.error('使い方: node browser/attest-tables.mjs <bundle-dir> <out-dir>'); process.exit(2); }
const manifest = JSON.parse(readFileSync(join(bundleDir, 'bundle.json'), 'utf8'));
const deps = expectedDependencies(manifest);
if (!deps) { console.error('source が空の束には署名しません（Unsigned）'); process.exit(1); }
mkdirSync(outDir, { recursive: true });
const canon = (o) => `${JSON.stringify(o, null, 2)}\n`;
writeFileSync(join(outDir, 'dep-lock.json'), canon({ version: 'v1', entries: deps }));
writeFileSync(join(outDir, 'dep-allowlist.json'), canon({
  version: 'v1',
  entries: deps.map((d) => ({ name: d.name, source_prefix: d.source, pins: [d.pin] })),
}));
console.log('ok: dep-lock.json / dep-allowlist.json');
