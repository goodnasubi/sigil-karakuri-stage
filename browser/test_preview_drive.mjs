// Karakuri 段 3-4: プレビューの駆動（時計・入力・表情・モーション・物理）と、プレビュー全体の静的プライバシー試験。
// 使い方: node browser/test_preview_drive.mjs <書き出し器の出力 JSON> <チェッカ>
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBackend } from './karakuri-backend.mjs';
import { MAX_CATCH_UP_STEPS, advanceClock, newClock } from './karakuri-clock.mjs';
import { composeParams } from './karakuri-playback.mjs';
import { makeFakeCanvas } from './fake_gl.mjs';
import { buildPreviewData } from './preview/build_preview_data.mjs';
import { MOUTH_HOLD_STEPS, MOUTH_SEQUENCE, createPreviewDriver, mouthSequenceAt, normalizePointer } from './preview/preview-driver.mjs';
import { createPreviewModel } from './preview/preview-model.mjs';
import { parseRawValue, renderDriveInfo } from './preview/preview-view.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const [samplePath, checkerPath] = process.argv.slice(2);
assert.ok(samplePath && checkerPath, '使い方: node browser/test_preview_drive.mjs <サンプル JSON> <チェッカ>');
let passed = 0;
async function test(name, fn) {
  try {
    await fn();
  } catch (e) {
    console.error(`FAIL: ${name}`);
    throw e;
  }
  passed += 1;
  console.log(`ok: ${name}`);
}

const out = join(mkdtempSync(join(tmpdir(), 'karakuri-test-drive-')), 'out');
const built = buildPreviewData({ samplePath, checkerPath, outDir: out });
const specDoc = JSON.parse(readFileSync(join(out, 'spec.json'), 'utf8'));
const loadAssets = () => {
  const assets = {};
  for (const [id, path] of Object.entries(built.provenance.asset_files)) {
    assets[id] = { bytes: new Uint8Array(readFileSync(join(out, path))), sha256: built.provenance.asset_mapping.find((m) => m.asset_id === id).to_sha256 };
  }
  return assets;
};
const make = async () => {
  const made = await createPreviewModel({ specDoc, assets: loadAssets(), canvas: makeFakeCanvas().canvas, decode: async () => ({ fake: 'bitmap' }), backend: createBackend() });
  assert.ok(made.ok, JSON.stringify(made.error));
  return { model: made.value, driver: createPreviewDriver({ model: made.value, specDoc }) };
};
const frameOf = (model) => JSON.stringify(model.handle && model.render({ cx: 0, cy: 0, scale: 1 }).value);
const DT = specDoc.spec.step_dt;
const MS = DT * 1000;

await test('時計: 経過時間を蓄積して step_dt ごとに 1 ステップ。端数は持ち越し、非有限・負は 0 として扱う', () => {
  assert.equal(MAX_CATCH_UP_STEPS, 5);
  let c = newClock();
  let r = advanceClock(c, MS, DT);
  assert.deepEqual([r.steps, r.dropped], [1, 0]);
  // 半分ずつ 2 回で 1 ステップ
  r = advanceClock(newClock(), MS / 2, DT);
  assert.deepEqual([r.steps, r.dropped], [0, 0]);
  r = advanceClock(r.clock, MS / 2, DT);
  assert.deepEqual([r.steps, r.dropped], [1, 0]);
  for (const bad of [NaN, Infinity, -Infinity, -5, undefined, 'x', null]) {
    const k = advanceClock({ acc: 0.004 }, bad, DT);
    // 負・NaN・文字列は 0 扱い。Infinity は非有限なので 0 扱い（無限のステップを要求しない）
    assert.equal(k.steps, 0, String(bad));
    assert.equal(k.clock.acc, 0.004);
  }
  const before = { acc: 0.004 };
  advanceClock(before, 100, DT);
  assert.deepEqual(before, { acc: 0.004 }, '引数の状態は変えない');
  assert.throws(() => advanceClock(newClock(), 16, 0));
  assert.throws(() => advanceClock(newClock(), 16, NaN));
  assert.throws(() => advanceClock(newClock(), 16, DT, 0));
});

await test('時計: 追い上げの上限は 1 フレーム 5 ステップ。超えた分は捨てて dropped に数え、端数だけ持ち越す', () => {
  const r = advanceClock(newClock(), MS * 5, DT);
  assert.deepEqual([r.steps, r.dropped], [5, 0]);
  const over = advanceClock(newClock(), MS * 8 + MS / 4, DT);
  assert.deepEqual([over.steps, over.dropped], [5, 3]);
  assert.ok(over.clock.acc >= 0 && over.clock.acc < DT, '端数だけ持ち越す');
  const huge = advanceClock(newClock(), 1e9, DT); // 裏タブから戻った場合など
  assert.equal(huge.steps, 5);
  assert.ok(huge.dropped > 1000);
  assert.ok(huge.clock.acc < DT);
  const custom = advanceClock(newClock(), MS * 8, DT, 2);
  assert.deepEqual([custom.steps, custom.dropped], [2, 6]);
});

await test('ポインタの正規化: キャンバス内の位置を [-1, 1]（y は上向き）にし、外は端に丸め、非有限・不正な矩形は null', () => {
  const rect = { left: 100, top: 50, width: 400, height: 200 };
  assert.deepEqual(normalizePointer(300, 150, rect), { x: 0, y: 0 });
  assert.deepEqual(normalizePointer(100, 50, rect), { x: -1, y: 1 });
  assert.deepEqual(normalizePointer(500, 250, rect), { x: 1, y: -1 });
  assert.deepEqual(normalizePointer(-9999, 9999, rect), { x: -1, y: -1 });
  assert.deepEqual(normalizePointer(9999, -9999, rect), { x: 1, y: 1 });
  for (const bad of [[NaN, 0], [0, Infinity], ['1', 0], [undefined, 0]]) assert.equal(normalizePointer(bad[0], bad[1], rect), null);
  assert.equal(normalizePointer(0, 0, { ...rect, width: 0 }), null);
  assert.equal(normalizePointer(0, 0, { ...rect, height: -1 }), null);
  assert.equal(normalizePointer(0, 0, { ...rect, left: NaN }), null);
});

await test('口の開き度の固定列は、ステップ番号だけで決まる（各値を MOUTH_HOLD_STEPS ステップ保って周回）', () => {
  assert.deepEqual([...MOUTH_SEQUENCE], [0, 0.3, 0.7, 1, 0.7, 0.3]);
  assert.equal(mouthSequenceAt(0), 0);
  assert.equal(mouthSequenceAt(MOUTH_HOLD_STEPS - 1), 0);
  assert.equal(mouthSequenceAt(MOUTH_HOLD_STEPS), 0.3);
  assert.equal(mouthSequenceAt(MOUTH_HOLD_STEPS * MOUTH_SEQUENCE.length), 0);
  for (let k = 0; k < 200; k++) assert.ok(mouthSequenceAt(k) >= 0 && mouthSequenceAt(k) <= 1);
});

await test('駆動: マウス位置（pointer_x）が head_yaw を動かし、物理が hair_sway を揺らして描画指示が変わる。pointer_y は写像が無いので適用しない', async () => {
  const { model, driver } = await make();
  const base = frameOf(model);
  driver.setPointer({ x: 1, y: 0.5 });
  assert.deepEqual(driver.inputsAt(0), { pointer_x: 1, mouth_open_level: 0 }, 'pointer_y は写像が無いので渡さない');
  for (let i = 0; i < 30; i++) assert.ok(driver.stepOnce().ok);
  assert.equal(model.params.head_yaw, 30);
  assert.equal(driver.state.k, 30);
  const moved = frameOf(model);
  assert.notEqual(moved, base, '描画指示が変わる（head_yaw と、それに追従する物理の hair_sway）');
  // 物理の駆動先は set_params に渡していない（渡すと physics_driven で拒否される）
  assert.deepEqual(model.rejections, []);
  driver.setPointer({ x: -1, y: 0 });
  for (let i = 0; i < 30; i++) assert.ok(driver.stepOnce().ok);
  assert.equal(model.params.head_yaw, -30);
  assert.notEqual(frameOf(model), moved);
});

await test('駆動: 口の開き度（固定列または操作）が mouth_open に写り、既定値 < 表情 < 入力 < モーションの順で上書きされる', async () => {
  const { model, driver } = await make();
  driver.setMouth(0.5);
  assert.ok(driver.stepOnce().ok);
  assert.ok(Math.abs(model.params.mouth_open - 0.7) < 1e-12, '写像 lip_mouth_open: 0.5 → 0.7');
  driver.setMouthSequence(true);
  for (let k = driver.state.k; k < MOUTH_HOLD_STEPS * 3 + 1; k++) assert.ok(driver.stepOnce().ok);
  assert.ok(Math.abs(model.params.mouth_open - 1) < 1e-12 || Math.abs(model.params.mouth_open - 0.7) < 1e-12, '固定列の値');
  // 表情 sleepy（head_yaw -5）より入力（pointer_x = 1 → 30）が強く、入力より モーション nod（head_yaw）が強い
  driver.selectExpression('sleepy');
  assert.ok(driver.stepOnce().ok);
  assert.equal(model.params.head_yaw, -5);
  driver.setPointer({ x: 1, y: 0 });
  assert.ok(driver.stepOnce().ok);
  assert.equal(model.params.head_yaw, 30);
  driver.selectMotion('nod');
  for (let i = 0; i < 11; i++) assert.ok(driver.stepOnce().ok); // 最後の set_params はモーションのステップ 10 の値
  assert.equal(driver.state.n, 11);
  assert.equal(model.params.head_yaw, 15, 'モーションが入力を上書きする');
  assert.equal(model.params.eye_open, 0.5, 'モーションが表情を上書きする（step 10 の中点）');
  assert.equal(composeParams(specDoc, { expression: 'sleepy', inputs: { head_yaw: 30 }, motion: 'nod' }, 10).head_yaw, 15);
  assert.throws(() => driver.selectMotion('nope'));
  assert.throws(() => driver.selectExpression('nope'));
});

await test('駆動: 範囲外・非有限・文字列のマウス入力は部分適用せず拒否され、拒否ログに残り、プレビューは壊れない', async () => {
  const { model, driver } = await make();
  assert.ok(driver.stepOnce().ok);
  const before = JSON.stringify(model.params);
  for (const bad of [{ x: 2, y: 0 }, { x: NaN, y: 0 }, { x: Infinity, y: 0 }, { x: '0.5', y: 0 }]) {
    driver.setPointer(bad);
    const r = driver.stepOnce();
    assert.ok(r.ok, '拒否されたステップも進む（入力を適用しないだけ）');
    assert.equal(r.value.rejected, true);
  }
  assert.equal(driver.rejection_log.length, 4);
  assert.deepEqual(driver.rejection_log.map((e) => e.violations[0].input_name), ['pointer_x', 'pointer_x', 'pointer_x', 'pointer_x']);
  assert.equal(JSON.stringify(model.params), before, '拒否された入力は何も適用されない');
  driver.setPointer(null);
  assert.equal(driver.stepOnce().value.rejected, false);
  assert.deepEqual(model.rejections, [], 'set_params の拒否は起きていない（二重防御の手前で止まる）');
});

await test('実時間とステップ刻み: フレームの切り方によらず、同じステップ数なら同じ状態（決定的）。追い上げ上限で 1 フレームの処理量が頭打ちになる', async () => {
  const run = async (deltas) => {
    const { model, driver } = await make();
    driver.setPointer({ x: 0.6, y: 0 });
    driver.setMouthSequence(true);
    driver.selectMotion('nod');
    let steps = 0;
    for (const d of deltas) {
      const t = driver.tick(d);
      assert.ok(t.ok);
      assert.ok(t.steps <= MAX_CATCH_UP_STEPS);
      steps += t.steps;
    }
    return { steps, k: driver.state.k, frame: frameOf(model), params: JSON.stringify(model.params) };
  };
  // 合計 64 ステップ分の時間を、細かい刻み・粗い刻み・不規則な刻みで与える
  const total = MS * 64;
  const fine = await run(Array(64).fill(MS));
  const coarse = await run(Array(16).fill(MS * 4));
  const irregular = await run([MS * 0.5, MS * 2.25, MS * 3, MS * 0.25, MS * 5, MS * 4, MS * 1, MS * 5, MS * 3, MS * 5, MS * 5, MS * 5, MS * 5, MS * 5, MS * 5, MS * 5, MS * 0.0]);
  assert.equal(fine.steps, 64);
  assert.equal(coarse.steps, 64);
  assert.ok(irregular.steps <= 64 && irregular.k === irregular.steps);
  assert.deepEqual(fine, { ...coarse });
  // 同じ k なら同じ状態: 不規則な刻みで k ステップ進めた状態は、細かい刻みで k ステップ進めた状態と一致する
  const ref = await run(Array(irregular.k).fill(MS));
  assert.equal(ref.steps, irregular.k);
  assert.deepEqual({ frame: ref.frame, params: ref.params }, { frame: irregular.frame, params: irregular.params });
  assert.ok(total > 0);
  // 長い停止（裏タブ）から戻っても、1 フレームで進むのは 5 ステップまで
  const { driver } = await make();
  const t = driver.tick(60 * 60 * 1000);
  assert.deepEqual([t.steps, t.ok], [5, true]);
  assert.ok(t.dropped > 1000);
  assert.equal(driver.state.k, 5);
  assert.ok(driver.state.acc < DT);
});

await test('「任意の値を送る」フォーム: 空欄を黙って 0 にしない（段 2-5 引き継ぎ指摘）。NaN・Infinity は検査用にそのまま通す', () => {
  for (const empty of ['', '   ', '\t\n']) assert.equal(parseRawValue(empty).ok, false);
  assert.equal(parseRawValue('').reason.includes('空'), true);
  assert.deepEqual(parseRawValue('0'), { ok: true, value: 0 });
  assert.deepEqual(parseRawValue(' 12.5 '), { ok: true, value: 12.5 });
  assert.ok(Number.isNaN(parseRawValue('NaN').value));
  assert.equal(parseRawValue('Infinity').value, Infinity);
  assert.equal(parseRawValue('-Infinity').value, -Infinity);
  assert.ok(Number.isNaN(parseRawValue('abc').value), '数値でない文字列は NaN（set_params が拒否する）');
  assert.match(renderDriveInfo({ k: 3, n: 2, dropped: 1, rejected: 4, running: true }), /再生中.*ステップ 3.*捨てた.*1.*拒否 4/);
});

/**
 * コメントを除く（文字列リテラル '…' "…" `…` の中の `//`・`/*` はコメントとして扱わない）。行数は保つ。
 * 正規表現リテラルは区別しない（ページのソースには `/'/` のような引用符を含む正規表現を置かない前提。置けば検査の対象が増える側に倒れる）。
 */
export function stripComments(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const d = text[i + 1];
    if (c === '/' && d === '/') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '/' && d === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/**
 * 静的な import 先を取り出す（import 'x' / import … from 'x' / export … from 'x'、単一・二重引用符）。
 * `import`・`export … from` の語を数え、取り出せなかった形（追跡できない import）が 1 つでもあれば `unparsed` に数える（試験が落ちる）。
 */
export function importSpecifiers(code) {
  const specs = [];
  const q = `(['"])([^'"\n]+)\\1`;
  const forms = [new RegExp(`(?:^|[^\\w$.])import\\s*${q}`, 'g'), new RegExp(`(?:^|[^\\w$.])import\\s+[^;'"]*?\\bfrom\\s*${q}`, 'g'), new RegExp(`(?:^|[^\\w$.])export\\s+[^;'"]*?\\bfrom\\s*${q}`, 'g')];
  for (const re of forms) for (const m of code.matchAll(re)) specs.push(m[2]);
  const keywords = [...code.matchAll(/(?:^|[^\w$.])import\b(?!\s*\()/g)].length + [...code.matchAll(/(?:^|[^\w$.])export\s+[^;'"]*?\bfrom\b/g)].length;
  return { specs, unparsed: keywords - specs.length };
}

await test('静的試験の道具: コメント除去は文字列を尊重し、import は両引用符・副作用・再輸出を追い、追えない形は落とす（クマ P2）', () => {
  const hidden = 'const s = " // "; fetch(s);';
  assert.ok(stripComments(hidden).includes('fetch'), '文字列内の // 以降をコメントとして消さない');
  assert.ok(stripComments("const u = 'http://x'; // fetch(1)\n").includes('http://x'));
  assert.ok(!stripComments("a(); // fetch(1)\nb();").includes('fetch'));
  assert.ok(!stripComments('/* fetch\n fetch */ x();').includes('fetch'));
  assert.equal(stripComments('/* a\nb */ x').split('\n').length, 2, '行数を保つ');
  assert.ok(stripComments('const t = `// fetch`;').includes('fetch'), 'テンプレート文字列の中');
  const spec = (src) => importSpecifiers(stripComments(src));
  assert.deepEqual(spec("import './x.mjs';"), { specs: ['./x.mjs'], unparsed: 0 }, '副作用 import');
  assert.deepEqual(spec('import { a } from "./y.mjs";'), { specs: ['./y.mjs'], unparsed: 0 }, '二重引用符');
  assert.deepEqual(spec("export { a } from './z.mjs';"), { specs: ['./z.mjs'], unparsed: 0 }, '再輸出');
  assert.deepEqual(spec("export * from './w.mjs';"), { specs: ['./w.mjs'], unparsed: 0 }, 'export *');
  assert.deepEqual(spec("import a, { b as c } from './v.mjs';\nimport * as d from \"../u.mjs\";"), { specs: ['./v.mjs', '../u.mjs'], unparsed: 0 });
  assert.deepEqual(spec("import {\n  a,\n  b,\n} from './m.mjs';"), { specs: ['./m.mjs'], unparsed: 0 }, '複数行');
  assert.deepEqual(spec("// import './no.mjs';\nconst x = 1;"), { specs: [], unparsed: 0 }, 'コメントの import は数えない');
  assert.ok(spec('import x from y;').unparsed > 0, '追えない形は unparsed に数える');
  assert.ok(spec("import x = require('y');").unparsed > 0);
  assert.ok(spec("export { a } from `./t.mjs`;").unparsed > 0, '引用符以外');
});

await test('静的なプライバシー試験（プレビュー全体）: ページが読む全ソースに fetch・XMLHttpRequest・WebSocket・sendBeacon・MediaRecorder・getUserMedia・toDataURL・toBlob・外部 URL が無い', () => {
  const forbidden = ['fetch', 'XMLHttpRequest', 'WebSocket', 'sendBeacon', 'MediaRecorder', 'getUserMedia', 'toDataURL', 'toBlob', 'EventSource', 'AudioContext', 'MediaStream', 'navigator', 'localStorage', 'sessionStorage', 'indexedDB', 'Worker(', 'postMessage', 'eval(', 'new Function'];
  // ページの入口から静的 import（副作用・再輸出・両引用符を含む）をたどった全ファイル。追えない import の形があれば落とす（黙って検査から外さない）。
  // data/preview-data.mjs は生成データなので別に確かめる。
  const entry = resolve(here, 'preview/preview.mjs');
  const seen = new Set();
  const queue = [entry];
  const code = new Map();
  while (queue.length > 0) {
    const f = queue.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    if (f.endsWith('preview-data.mjs')) continue;
    const text = stripComments(readFileSync(f, 'utf8'));
    code.set(f, text);
    const { specs, unparsed } = importSpecifiers(text);
    assert.equal(unparsed, 0, `${f}: 追えない import の形がある（静的な import / export … from の単純な形にするか、試験の追跡を広げる）`);
    for (const sp of specs) {
      assert.ok(sp.startsWith('./') || sp.startsWith('../'), `${f}: 外部の import ${sp}`);
      queue.push(resolve(dirname(f), sp));
    }
  }
  const files = [...code.keys()].map((f) => f.slice(here.length + 1)).sort();
  for (const need of ['preview/preview.mjs', 'preview/preview-driver.mjs', 'preview/preview-model.mjs', 'preview/preview-view.mjs', 'karakuri-input.mjs', 'karakuri-playback.mjs', 'karakuri-clock.mjs', 'karakuri-renderer.mjs', 'karakuri-backend.mjs']) {
    assert.ok(files.includes(need), `${need} がページの import に含まれ、検査される: ${files.join(', ')}`);
  }
  const html = readFileSync(resolve(here, 'preview/index.html'), 'utf8');
  const sources = [...files.map((f) => [f, code.get(resolve(here, f))]), ['preview/index.html', html]];
  for (const [f, text] of sources) {
    for (const word of forbidden) assert.ok(!text.includes(word), `${f} に ${word} が含まれる`);
    assert.ok(!/https?:\/\//.test(text), `${f} に外部 URL が含まれる`);
    assert.ok(!/\bimport\s*\(/.test(text), `${f} に動的 import が含まれる`);
  }
  assert.ok(!/<script(?![^>]*type="module"[^>]*src="\.\/)/.test(html.replace(/<script type="module" src="\.\/preview\.mjs"><\/script>/, '')), '外部スクリプトを読まない');
  assert.ok(!/<(?:img|iframe|video|audio|link|form)[^>]*(?:src|href|action)=/i.test(html.replace(/<form id="raw-form">/, '')), '外部資源を読み込まない');
  // 生成データ（仕様・結果・出自・素材）は実行コードを持たない JSON のリテラルと export だけ、URL を含まない
  const data = readFileSync(join(out, 'preview-data.mjs'), 'utf8');
  assert.ok(!/https?:\/\//.test(data));
  assert.equal(data.split('\n').filter((l) => l.startsWith('export ')).length, 4);
  assert.ok(!/\bimport\b/.test(data));
});

console.log(`preview-drive: ${passed} tests passed`);
