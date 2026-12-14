// Karakuri 段 2-5: WebGL2 最小レンダラの試験（偽 GL。Node.js のみで動く）。
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { sha256Hex } from './karakuri-backend.mjs';
import { createRenderer, WEBGL2_UNAVAILABLE_MESSAGE } from './karakuri-renderer.mjs';
import { makeFakeCanvas } from './fake_gl.mjs';

const here = dirname(fileURLToPath(import.meta.url));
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

const bytesA = new Uint8Array([1, 2, 3]);
const bytesB = new Uint8Array([4, 5, 6]);
const assets = { a: { bytes: bytesA, sha256: sha256Hex(bytesA) }, b: { bytes: bytesB, sha256: sha256Hex(bytesB) } };
const decode = async () => ({ fake: 'bitmap' });
const cmd = (over = {}) => ({
  part_id: 'p', asset_id: 'a', asset_sha256: assets.a.sha256, draw_order: 1, opacity: 1,
  vertices: [[-1, -1], [1, -1], [-1, 1], [1, 1]], uvs: [[0, 0], [1, 0], [0, 1], [1, 1]], triangles: [[0, 1, 2], [1, 3, 2]], ...over,
});
const drawCount = (calls) => calls.filter((c) => c[0] === 'drawElements').length;

await test('WebGL2 を取得できないときは明示的に失敗し、Canvas2D へ落ちない', async () => {
  const f = makeFakeCanvas({ webgl2: false });
  const r = await createRenderer(f.canvas, assets, { decode });
  eq(r.ok, false);
  eq(r.error.kind, 'WebGL2Unavailable');
  eq(r.error.reason, WEBGL2_UNAVAILABLE_MESSAGE);
  eq(WEBGL2_UNAVAILABLE_MESSAGE, 'WebGL2未対応（描画不可）');
  eq(f.requested, ['webgl2'], '要求したコンテキストは webgl2 だけ（2d・webgl を試さない）');
});

await test('getContext が例外を投げても WebGL2Unavailable で失敗する', async () => {
  const f = makeFakeCanvas();
  f.canvas.getContext = () => {
    throw new Error('boom');
  };
  const r = await createRenderer(f.canvas, assets, { decode });
  eq(r.error.kind, 'WebGL2Unavailable');
});

await test('作成時にコンテキストが失われていれば ContextLost で失敗する', async () => {
  const f = makeFakeCanvas({ contextLost: true });
  const r = await createRenderer(f.canvas, assets, { decode });
  eq(r.ok, false);
  eq(r.error.kind, 'ContextLost');
});

await test('描画中のコンテキスト喪失（webglcontextlost）後は描かずに ContextLost で失敗する', async () => {
  const f = makeFakeCanvas();
  const r = await createRenderer(f.canvas, assets, { decode });
  eq(r.ok, true);
  eq(r.value.draw({ commands: [cmd()] }).ok, true);
  const before = drawCount(f.calls);
  f.loseContext();
  const d = r.value.draw({ commands: [cmd()] });
  eq(d.ok, false);
  eq(d.error.kind, 'ContextLost');
  eq(drawCount(f.calls), before, '喪失後に描画呼び出しが増えていない');
});

await test('描画順は commands の順のまま・通常アルファ合成・深度テストなし', async () => {
  const f = makeFakeCanvas();
  const r = (await createRenderer(f.canvas, assets, { decode })).value;
  const frame = { commands: [cmd({ part_id: 'p1', asset_id: 'b', asset_sha256: assets.b.sha256, draw_order: 30 }), cmd({ part_id: 'p2', draw_order: 10, opacity: 0.5 })] };
  eq(r.draw(frame).ok, true);
  const draws = f.calls.filter((c) => c[0] === 'drawElements' || c[0] === 'uniform1f' || c[0] === 'blendFunc' || c[0] === 'enable' || c[0] === 'disable');
  const seq = draws.map((c) => c[0] + (c[1] !== undefined ? ':' + c[1] : ''));
  truthy(seq.includes('blendFunc:SRC_ALPHA'), 'blendFunc(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)');
  eq(f.calls.find((c) => c[0] === 'blendFunc').slice(1), ['SRC_ALPHA', 'ONE_MINUS_SRC_ALPHA']);
  truthy(!f.calls.some((c) => c[0] === 'enable' && c[1] === 'DEPTH_TEST'), '深度テストを有効にしない');
  eq(f.calls.filter((c) => c[0] === 'uniform1f').map((c) => c[2]), [1, 0.5], 'opacity は commands の順に渡る（並べ替えない）');
  // テクスチャの束縛順 = commands の素材順（b → a）
  const texIds = f.calls.filter((c) => c[0] === 'bindTexture' && c[2] && c[2].tex !== undefined).map((c) => c[2].tex);
  const lastTwo = texIds.slice(-2);
  truthy(lastTwo[0] !== lastTwo[1], '素材ごとに別のテクスチャ');
  eq(drawCount(f.calls), 2);
});

await test('頂点・UV・三角形は GPU に渡す前に検査し、不正なら 1 つも描かない', async () => {
  const bad = {
    '非有限の頂点': cmd({ vertices: [[NaN, 0], [1, 0], [0, 1], [1, 1]] }),
    '非有限の UV': cmd({ uvs: [[0, 0], [Infinity, 0], [0, 1], [1, 1]] }),
    '範囲外のインデックス': cmd({ triangles: [[0, 1, 9]] }),
    '負のインデックス': cmd({ triangles: [[0, 1, -1]] }),
    '小数のインデックス': cmd({ triangles: [[0, 1, 1.5]] }),
    'opacity が 1 超': cmd({ opacity: 2 }),
    'opacity が NaN': cmd({ opacity: NaN }),
    '頂点と UV の数が違う': cmd({ uvs: [[0, 0], [1, 0], [0, 1]] }),
    '未知の素材': cmd({ asset_id: 'zzz' }),
    '素材ハッシュ不一致': cmd({ asset_sha256: assets.b.sha256 }),
    '三角形なし': cmd({ triangles: [] }),
  };
  for (const [label, c] of Object.entries(bad)) {
    const f = makeFakeCanvas();
    const r = (await createRenderer(f.canvas, assets, { decode })).value;
    // 1 件目が正常でも、2 件目が不正なら全体を描かない
    const d = r.draw({ commands: [cmd(), c] });
    eq(d.ok, false, label);
    eq(d.error.kind, 'InvalidFrame', label);
    eq(drawCount(f.calls), 0, `${label}: 描画呼び出しなし`);
  }
  const f = makeFakeCanvas();
  const r = (await createRenderer(f.canvas, assets, { decode })).value;
  eq(r.draw(null).error.kind, 'InvalidFrame');
  eq(r.draw({}).error.kind, 'InvalidFrame');
});

await test('素材のバイト列が宣言ハッシュと違う・形式不正・復号失敗なら作成が失敗する', async () => {
  const f1 = makeFakeCanvas();
  eq((await createRenderer(f1.canvas, { a: { bytes: bytesB, sha256: assets.a.sha256 } }, { decode })).error.kind, 'AssetError');
  const f2 = makeFakeCanvas();
  eq((await createRenderer(f2.canvas, { a: { bytes: 'x', sha256: 'y' } }, { decode })).error.kind, 'AssetError');
  const f3 = makeFakeCanvas();
  const r3 = await createRenderer(f3.canvas, assets, { decode: async () => { throw new Error('bad png'); } });
  eq(r3.error.kind, 'AssetError');
});

await test('view の不正値は描かずに失敗し、dispose 後は描けない', async () => {
  const f = makeFakeCanvas();
  const r = (await createRenderer(f.canvas, assets, { decode })).value;
  eq(r.draw({ commands: [cmd()] }, { scale: 0 }).error.kind, 'InvalidView');
  eq(r.draw({ commands: [cmd()] }, { cx: NaN }).error.kind, 'InvalidView');
  r.dispose();
  eq(r.draw({ commands: [cmd()] }).error.kind, 'Disposed');
});

await test('外部ライブラリ・CDN に依存しない（import は相対パスか node: だけ。Canvas2D も使わない）', () => {
  for (const file of ['karakuri-renderer.mjs', 'preview/preview-model.mjs', 'preview/preview-view.mjs', 'preview/preview.mjs']) {
    const src = readFileSync(join(here, file), 'utf8');
    for (const m of src.matchAll(/(?:^|\n)\s*import\s[^;]*?from\s+'([^']+)'/g)) {
      truthy(m[1].startsWith('./') || m[1].startsWith('../') || m[1].startsWith('node:'), `${file}: 外部の import ${m[1]}`);
    }
    truthy(!/import\s*\(/.test(src), `${file}: 動的 import は使わない`);
    truthy(!/https?:\/\//.test(src), `${file}: URL を含まない`);
  }
  const html = readFileSync(join(here, 'preview/index.html'), 'utf8');
  truthy(!/https?:\/\//.test(html), 'index.html に外部 URL がない');
  truthy(!/<script(?![^>]*type="module"[^>]*src="\.\/)/.test(html.replace(/<script type="module" src="\.\/preview\.mjs"><\/script>/, '')), '外部スクリプトを読まない');
  const r = readFileSync(join(here, 'karakuri-renderer.mjs'), 'utf8');
  truthy(!/['"`]2d['"`]/.test(r), 'レンダラは 2d コンテキストを要求しない');
});

console.log(`renderer: ${n} 件合格`);
