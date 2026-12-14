// Karakuri 段 2-5: プレビュー用データ（仕様・素材・チェッカ結果・出自）を作る。
// 経路: 合成 PSD「シジ（仮）」→ tools/psd_import.py → 見本仕様の素材ハッシュ差し替えと再署名 → 段 1 チェッカ（verified を要求）。
// 使い方: node browser/preview/build_preview_data.mjs <見本仕様.json> --checker <チェッカ> --out <出力ディレクトリ>
//   見本仕様は書き出し器（`sigil/karakuri/export.sigil`）の既定出力。出力ディレクトリは存在しないか空であること。
// 終了コード: 0 = 作成、1 = 失敗（取り込み拒否・チェッカが verified でない・対応が取れない等）、2 = 使い方の誤り。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { canonicalSpecJson, sha256Hex, specDigest, utf8Encode } from '../karakuri-backend.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

export class BuildError extends Error {}

function run(cmd, args, what) {
  const r = spawnSync(cmd, args, { encoding: 'utf8' });
  if (r.error) throw new BuildError(`${what}を起動できない: ${r.error.message}`);
  return r;
}

/**
 * 見本仕様の素材（asset id = 取り込み側のレイヤー名）を、PSD 取り込みで得た PNG のハッシュへ差し替えて再署名する。
 * 素材 ID・メッシュ・パラメータ・物理・conformance など他の欄は変えない（変えるのは `assets[].sha256` と `parts[].asset_hash` と digest だけ）。
 */
export function rebindSpec(sampleDoc, importedParts) {
  const byName = new Map(importedParts.parts.map((p) => [p.name, p]));
  const spec = JSON.parse(JSON.stringify(sampleDoc.spec));
  const mapping = [];
  for (const a of spec.assets) {
    const p = byName.get(a.id);
    if (!p) throw new BuildError(`見本仕様の素材 ${a.id} に対応する PSD レイヤー（名前一致）が無い`);
    mapping.push({ asset_id: a.id, psd_layer: p.name, from_sha256: a.sha256, to_sha256: p.asset_sha256 });
    a.sha256 = p.asset_sha256;
  }
  const newHash = new Map(mapping.map((m) => [m.asset_id, m.to_sha256]));
  for (const part of spec.parts) {
    if (!newHash.has(part.asset_id)) throw new BuildError(`パーツ ${part.id} の素材 ${part.asset_id} が仕様の素材一覧に無い`);
    part.asset_hash = newHash.get(part.asset_id);
  }
  const doc = { format: sampleDoc.format, spec, version: sampleDoc.version };
  const digest = specDigest(doc);
  const text = '{"digest":"' + digest + '",' + canonicalSpecJson(doc).slice(1);
  return { text, digest, mapping };
}

export function buildPreviewData({ samplePath, checkerPath, outDir }) {
  if (existsSync(outDir) && readdirSync(outDir).length > 0) throw new BuildError('出力ディレクトリが空でない（上書きしない）');
  const work = mkdtempSync(join(tmpdir(), 'karakuri-preview-'));
  const psd = join(work, 'siji.psd');
  const imp = join(work, 'imp');

  let r = run('python3', ['-I', join(repoRoot, 'tools', 'make_siji_psd.py'), psd], '合成 PSD 生成');
  if (r.status !== 0) throw new BuildError(`合成 PSD の生成に失敗: ${r.stderr.slice(0, 300)}`);
  r = run('python3', ['-I', join(repoRoot, 'tools', 'psd_import.py'), psd, '--out', imp], 'PSD 取り込み');
  if (r.status !== 0) throw new BuildError(`PSD 取り込みが拒否または失敗（終了コード ${r.status}）: ${r.stdout.slice(0, 400)}`);

  const importedParts = JSON.parse(readFileSync(join(imp, 'parts.json'), 'utf8'));
  const sampleDoc = JSON.parse(readFileSync(samplePath, 'utf8'));
  const { text, digest, mapping } = rebindSpec(sampleDoc, importedParts);

  mkdirSync(join(outDir, 'assets'), { recursive: true });
  const specPath = join(outDir, 'spec.json');
  writeFileSync(specPath, text);

  const assetFiles = {};
  for (const m of mapping) {
    const bytes = readFileSync(join(imp, 'assets', `${m.to_sha256}.png`));
    if (sha256Hex(new Uint8Array(bytes)) !== m.to_sha256) throw new BuildError(`取り込み素材 ${m.asset_id} の SHA-256 が parts.json と一致しない`);
    writeFileSync(join(outDir, 'assets', `${m.asset_id}.png`), bytes);
    assetFiles[m.asset_id] = `assets/${m.asset_id}.png`;
  }

  // 前段ゲート: 段 1 チェッカが verified（終了コード 0）を返した仕様だけを使う
  const c = run(checkerPath, [specPath], 'チェッカ');
  let result = null;
  try {
    result = JSON.parse(c.stdout);
  } catch {
    result = null;
  }
  if (c.status !== 0 || !result || result.verdict !== 'verified') {
    throw new BuildError(`チェッカが verified を返さない（終了コード ${c.status}, verdict ${result ? result.verdict : '不明'}）`);
  }
  writeFileSync(join(outDir, 'check-result.json'), c.stdout);

  const provenance = {
    format: 'karakuri-preview-provenance',
    version: 1,
    material: {
      kind: 'synthetic',
      name: 'シジ（仮）',
      reason: '実物のシジの PSD がリポジトリ内外に見当たらないため、見本仕様の素材 ID・メッシュの大きさに合わせた合成素材を tools/make_siji_psd.py で生成した（絵は仮の幾何学図形で、最終的な見た目を表さない）',
    },
    pipeline: ['tools/make_siji_psd.py', 'tools/psd_import.py', 'rebind（assets[].sha256 / parts[].asset_hash を PNG のハッシュへ差し替え・再署名）', 'checker（verified）', 'browser backend（load / set_params / step / frame）', 'browser renderer（WebGL2）'],
    psd_parts_sha256: sha256Hex(utf8Encode(JSON.stringify(importedParts))),
    spec_digest: digest,
    asset_mapping: mapping,
    asset_files: assetFiles,
    checker: { verdict: result.verdict, has_unverified_scope: result.has_unverified_scope === true, exit_code: c.status },
  };
  writeFileSync(join(outDir, 'provenance.json'), JSON.stringify(provenance, null, 2) + '\n');
  // ページは data/preview-data.mjs を import して読む（ページのソースに fetch を持たない。段 3-4 の静的プライバシー試験の対象にするため）。
  // 中身は仕様・チェッカ結果・出自・素材（base64）で、実行コードを含まない JSON のリテラルだけ。
  const assetBase64 = {};
  for (const [id, path] of Object.entries(assetFiles)) assetBase64[id] = readFileSync(join(outDir, path)).toString('base64');
  const lit = (v) => JSON.stringify(v).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  writeFileSync(
    join(outDir, 'preview-data.mjs'),
    `// build_preview_data.mjs が生成（手で編集しない）。\nexport const specDoc = ${lit(JSON.parse(text))};\nexport const checkResult = ${lit(result)};\nexport const provenance = ${lit(provenance)};\nexport const assetBase64 = ${lit(assetBase64)};\n`,
  );
  return { outDir, specDigest: digest, provenance, checkResult: result };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  let samplePath = null;
  let checkerPath = null;
  let outDir = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--checker') checkerPath = argv[++i];
    else if (argv[i] === '--out') outDir = argv[++i];
    else if (samplePath === null) samplePath = argv[i];
    else {
      samplePath = null;
      break;
    }
  }
  if (!samplePath || !checkerPath || !outDir) {
    console.error('使い方: node browser/preview/build_preview_data.mjs <見本仕様.json> --checker <チェッカ> --out <出力ディレクトリ>');
    process.exit(2);
  }
  try {
    const r = buildPreviewData({ samplePath, checkerPath, outDir });
    console.log(JSON.stringify({ status: 'ok', spec_digest: r.specDigest, verdict: r.checkResult.verdict, has_unverified_scope: r.provenance.checker.has_unverified_scope }));
  } catch (e) {
    if (!(e instanceof BuildError)) throw e;
    console.error(`失敗: ${e.message}`);
    process.exit(1);
  }
}
