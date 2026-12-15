// Atelier が読む検証結果ファイル karakuri-attest-result-v1 を作る。
// 使い方: node browser/make-attest-result.mjs <bundle-dir> <verify-report.json> <out-file>
// verify レポートの result が Verified のときだけ作る（それ以外は失敗で止める）。
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [bundleDir, reportFile, outFile] = process.argv.slice(2);
if (!bundleDir || !reportFile || !outFile) { console.error('使い方: node browser/make-attest-result.mjs <bundle-dir> <report> <out>'); process.exit(2); }
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const report = JSON.parse(readFileSync(reportFile, 'utf8'));
const result = report.result?.name ?? report.result;
if (result !== 'Verified') { console.error(`検証結果が Verified でないため結果ファイルを作りません: ${result}`); process.exit(1); }
const attest = JSON.parse(readFileSync(join(bundleDir, 'bundle.json.attest.json'), 'utf8'));
writeFileSync(outFile, `${JSON.stringify({
  schema: 'karakuri-attest-result-v1', result,
  bundle_sha256: sha(join(bundleDir, 'bundle.json')),
  attest_sha256: sha(join(bundleDir, 'bundle.json.attest.json')),
  payload: attest.payload,
}, null, 2)}\n`);
console.log('ok: attest-result');
