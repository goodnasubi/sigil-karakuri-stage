// Karakuri 段 2-5: プレビュー経路の試験（合成 PSD → 取り込み → 再署名 → チェッカ verified → バックエンド → レンダラ）。Node.js と python3 だけで動く。
// 使い方: node browser/test_preview.mjs <書き出し器の出力 JSON> <チェッカ>
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createBackend, sha256Hex } from './karakuri-backend.mjs';
import { makeFakeCanvas } from './fake_gl.mjs';
import { BuildError, buildPreviewData } from './preview/build_preview_data.mjs';
import { createPreviewModel } from './preview/preview-model.mjs';
import { esc, renderErrorHtml, renderStatusHtml } from './preview/preview-view.mjs';

const [samplePath, checkerPath] = process.argv.slice(2);
if (!samplePath || !checkerPath) {
  console.error('使い方: node browser/test_preview.mjs <書き出し器の出力 JSON> <チェッカ>');
  process.exit(2);
}
let n = 0;
const test = async (name, fn) => {
  try {
    await fn();
    n++;
    console.log(`ok: ${name}`);
  } catch (e) {
    console.error(`NG: ${name}\n${e && e.stack ? e.stack : e}`);
    process.exit(1);
  }
};
const eq = (a, b, m) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${m ?? ''} 期待 ${JSON.stringify(b)} 実際 ${JSON.stringify(a)}`);
};
const truthy = (v, m) => {
  if (!v) throw new Error(m);
};
const decode = async () => ({ fake: 'bitmap' });
const drawCount = (calls) => calls.filter((c) => c[0] === 'drawElements').length;

const out = join(mkdtempSync(join(tmpdir(), 'karakuri-test-preview-')), 'out');
const built = buildPreviewData({ samplePath, checkerPath, outDir: out });
const specDoc = JSON.parse(readFileSync(join(out, 'spec.json'), 'utf8'));
const loadAssets = () => {
  const assets = {};
  for (const [id, path] of Object.entries(built.provenance.asset_files)) {
    const bytes = new Uint8Array(readFileSync(join(out, path)));
    assets[id] = { bytes, sha256: built.provenance.asset_mapping.find((m) => m.asset_id === id).to_sha256 };
  }
  return assets;
};

await test('データ生成: 取り込み素材のハッシュで再署名した仕様をチェッカが verified とし、未検証の範囲を伴う', () => {
  eq(built.checkResult.verdict, 'verified');
  eq(built.checkResult.has_unverified_scope, true);
  truthy(built.checkResult.unverified_scope.length > 0, 'unverified_scope が空でない');
  eq(built.provenance.material.kind, 'synthetic');
  truthy(built.provenance.material.reason.length > 0, '合成素材の理由を記録する');
  eq(built.provenance.spec_digest, specDoc.digest);
  eq(built.checkResult.spec_digest, specDoc.digest);
  eq(built.provenance.asset_mapping.length, 3);
  for (const m of built.provenance.asset_mapping) truthy(m.from_sha256 !== m.to_sha256, `${m.asset_id}: 素材ハッシュが差し替わっている`);
});

await test('データ生成: 2 回生成して同じダイジェスト・同じ素材（決定的）', () => {
  const out2 = join(mkdtempSync(join(tmpdir(), 'karakuri-test-preview-')), 'out');
  const b2 = buildPreviewData({ samplePath, checkerPath, outDir: out2 });
  eq(b2.specDigest, built.specDigest);
  eq(readFileSync(join(out2, 'spec.json'), 'utf8'), readFileSync(join(out, 'spec.json'), 'utf8'));
});

await test('データ生成: 出力先が空でない・チェッカが verified を返さない場合は失敗する', () => {
  let err = null;
  try {
    buildPreviewData({ samplePath, checkerPath, outDir: out });
  } catch (e) {
    err = e;
  }
  truthy(err instanceof BuildError, '空でない出力先を上書きしない');
  err = null;
  try {
    buildPreviewData({ samplePath, checkerPath: 'false', outDir: join(mkdtempSync(join(tmpdir(), 'karakuri-test-preview-')), 'o') });
  } catch (e) {
    err = e;
  }
  truthy(err instanceof BuildError && /verified/.test(err.message), 'チェッカが verified でなければ失敗');
});

await test('end-to-end: load → set_params → step → frame → draw（偽 GL）で全パーツが commands の順に描かれる', async () => {
  const f = makeFakeCanvas();
  const made = await createPreviewModel({ specDoc, assets: loadAssets(), canvas: f.canvas, decode });
  eq(made.ok, true);
  const model = made.value;
  eq(model.setParams({ head_yaw: 15 }).ok, true); // hair_sway は物理の駆動先（段 3-1）なので set_params では設定しない
  eq(model.step(3).ok, true);
  const r = model.render();
  eq(r.ok, true);
  eq(r.value.step_count, 3);
  eq(r.value.commands.map((c) => c.part_id), ['part_face', 'part_hair', 'part_ribbon']);
  eq(drawCount(f.calls), 3);
  // 描画指示の素材ハッシュは取り込んだ PNG のハッシュ（仕様の素材と一致）
  const byId = Object.fromEntries(built.provenance.asset_mapping.map((m) => [m.asset_id, m.to_sha256]));
  for (const c of r.value.commands) eq(c.asset_sha256, byId[c.asset_id]);
});

await test('プレビュー経路でパラメータの NaN・範囲外・未知 ID・文字列は拒否され、直前の状態と描画指示が保たれる', async () => {
  const f = makeFakeCanvas();
  const model = (await createPreviewModel({ specDoc, assets: loadAssets(), canvas: f.canvas, decode })).value;
  eq(model.setParams({ head_yaw: 10 }).ok, true);
  const before = JSON.stringify(model.render().value);
  const cases = {
    NaN: { head_yaw: NaN },
    Infinity: { head_yaw: Infinity },
    範囲外: { head_yaw: 31 },
    未知: { head_xx: 1 },
    文字列: { head_yaw: '5' },
    部分適用なし: { hair_sway: 0.2, head_yaw: 99 },
    物理の駆動先: { hair_sway: 0.2 },
  };
  let i = 0;
  for (const [label, p] of Object.entries(cases)) {
    const r = model.setParams(p);
    eq(r.ok, false, label);
    eq(r.error.kind, 'ParamViolations', label);
    i++;
    eq(model.rejections.length, i, `${label}: 拒否が記録される`);
    eq(JSON.stringify(model.render().value), before, `${label}: 描画指示が変わらない`);
  }
  eq(model.params.head_yaw, 10);
  eq(model.params.hair_sway, 0, '部分適用されていない');
  const kinds = model.rejections.flatMap((r) => r.error.violations.map((v) => v.kind));
  for (const k of ['non_finite', 'out_of_range', 'unknown', 'invalid_type', 'physics_driven']) truthy(kinds.includes(k), `違反の種別 ${k}`);
});

await test('WebGL2 未対応・コンテキスト喪失は描画せずに型付きエラーで失敗し、画面に理由を出せる', async () => {
  const f = makeFakeCanvas({ webgl2: false });
  const made = await createPreviewModel({ specDoc, assets: loadAssets(), canvas: f.canvas, decode });
  eq(made.ok, false);
  eq(made.error.kind, 'WebGL2Unavailable');
  eq(made.error.stage, 'renderer');
  const html = renderErrorHtml(made.error);
  truthy(html.includes('id="render-error"') && html.includes('WebGL2未対応（描画不可）'), 'エラー表示に理由');
  const g = makeFakeCanvas();
  const model = (await createPreviewModel({ specDoc, assets: loadAssets(), canvas: g.canvas, decode })).value;
  g.loseContext();
  const r = model.render();
  eq(r.ok, false);
  eq(r.error.kind, 'ContextLost');
  eq(r.error.stage, 'draw');
});

await test('仕様の読み込み失敗（ダイジェスト不一致・素材ハッシュ不一致）は描画に進まない', async () => {
  const bad = JSON.parse(JSON.stringify(specDoc));
  bad.spec.name = 'tampered';
  const f = makeFakeCanvas();
  const made = await createPreviewModel({ specDoc: bad, assets: loadAssets(), canvas: f.canvas, decode });
  eq(made.ok, false);
  eq(made.error.stage, 'load');
  eq(made.error.kind, 'DigestMismatch');
  const a = loadAssets();
  a.face_base = { ...a.face_base, bytes: new Uint8Array([0]) };
  const g = makeFakeCanvas();
  const made2 = await createPreviewModel({ specDoc, assets: a, canvas: g.canvas, decode });
  eq(made2.ok, false);
  eq(drawCount(g.calls), 0);
});

await test('has_unverified_scope が true なら未検証の範囲の表示要素が出て、false なら出ない', () => {
  const html = renderStatusHtml({ checkResult: built.checkResult, provenance: built.provenance, digest: specDoc.digest });
  truthy(html.includes('id="unverified-scope"'), '未検証の範囲の要素');
  for (const t of built.checkResult.unverified_scope) truthy(html.includes(esc(t)), `未検証項目の表示: ${t}`);
  truthy(html.includes('id="verdict"') && html.includes('data-verdict="verified"'), '判定の表示');
  truthy(html.includes('id="material-note"') && html.includes('合成素材'), '合成素材の表示');
  const none = renderStatusHtml({ checkResult: { ...built.checkResult, has_unverified_scope: false, unverified_scope: [] }, provenance: built.provenance, digest: specDoc.digest });
  truthy(!none.includes('id="unverified-scope"'), 'false なら出さない');
  // has_unverified_scope が欠落・真偽以外でも、未検証の範囲を隠さない側には倒さない（true のときだけ出す、は仕様どおり。ここでは出ないことを確認）
  truthy(!renderStatusHtml({ checkResult: { verdict: 'verified' } }).includes('id="unverified-scope"'), '欠落なら出さない');
});

await test('表示用 HTML は値を無害化する（仕様・結果由来の文字列をそのまま埋め込まない）', () => {
  const html = renderStatusHtml({
    checkResult: { verdict: 'verified', verdict_ja: '<img src=x onerror=alert(1)>', has_unverified_scope: true, unverified_scope: ['<script>x</script>'] },
    provenance: { material: { kind: 'synthetic', name: '"><b>', reason: '&' } },
    digest: '<d>',
  });
  truthy(!/<script>|<img |<b>|<d>/.test(html), '生のタグが残らない');
  truthy(html.includes('&lt;script&gt;'), 'エスケープされる');
  truthy(renderErrorHtml({ kind: '<k>', stage: '"s', reason: '<r>' }).indexOf('<r>') < 0, '失敗表示も無害化');
});

console.log(`preview: ${n} 件合格`);
