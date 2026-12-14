// Karakuri 段 2-5: 実表示の画像を撮る（Playwright の Chromium。CI の試験には含めない手動手順）。
// 使い方: node browser/preview/capture.mjs <データディレクトリ> <出力ディレクトリ>
// WebGL2 が使えない環境では、プレビューが明示的な失敗表示（WebGL2未対応（描画不可））を出すことも画像で残す（--no-webgl 指定）。
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { startServer } from './serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const [dataDir, outDir, ...flags] = process.argv.slice(2);
if (!dataDir || !outDir) {
  console.error('使い方: node browser/preview/capture.mjs <データディレクトリ> <出力ディレクトリ> [--no-webgl]');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const { server, port } = await startServer({ dataDir });
const url = `http://127.0.0.1:${port}/`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const info = {};
try {
  if (flags.includes('--no-webgl')) {
    const page = await (await browser.newContext({ viewport: { width: 1000, height: 760 }, deviceScaleFactor: 2 })).newPage();
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (t, ...a) { return t === 'webgl2' ? null : orig.call(this, t, ...a); };
    });
    await page.goto(url);
    await page.waitForSelector('#render-error, body[data-rendered]');
    await page.screenshot({ path: join(outDir, 'preview-no-webgl2.png') });
    info.no_webgl_text = await page.locator('#render-error').innerText();
  } else {
    const ctx = await browser.newContext({ viewport: { width: 1000, height: 760 }, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(url);
    await page.waitForSelector('body[data-rendered]');
    info.rendered = await page.evaluate(() => document.body.dataset.rendered);
    info.renderer = await page.evaluate(() => {
      const c = document.createElement('canvas');
      const gl = c.getContext('webgl2');
      return gl ? `${gl.getParameter(gl.VERSION)}` : 'none';
    });
    await page.screenshot({ path: join(outDir, 'preview-default.png') });
    // 姿勢を変える（head_yaw の端点付近。hair_sway は段 3-1 から物理の駆動先で set_params できない。プレビューへの物理の統合は段 3-4）
    await page.evaluate(() => { window.__karakuri.model.setParams({ head_yaw: 20 }); window.__karakuri.redraw(); });
    await page.screenshot({ path: join(outDir, 'preview-pose.png') });
    // 不正値（NaN）を送る: 拒否されて直前の状態のまま
    await page.fill('#raw-value', 'NaN');
    await page.click('#raw-form button');
    info.rejections_after_nan = await page.locator('#rejections li').allInnerTexts();
    info.unverified_scope_text = await page.locator('#unverified-scope').innerText();
    await page.screenshot({ path: join(outDir, 'preview-nan-rejected.png') });
    // 段 3-4: 動かす（表情・モーション・マウス入力・口パク・物理）。実時間の再生ではなく、ステップ数を決めて進めた状態を撮る（再現できる画像にするため）
    const drive = async (name, fn) => {
      await page.evaluate(fn);
      await page.screenshot({ path: join(outDir, name) });
    };
    await page.reload();
    await page.waitForSelector('body[data-rendered]');
    await page.selectOption('#expression', 'sleepy');
    await page.selectOption('#motion', 'nod');
    await page.evaluate(() => { const k = window.__karakuri; for (let i = 0; i < 11; i++) k.driver.stepOnce(); k.redraw(); });
    await page.screenshot({ path: join(outDir, 'preview-motion-expression.png') });
    info.motion_state = await page.evaluate(() => ({ ...window.__karakuri.driver.state, params: window.__karakuri.model.params }));
    await page.reload();
    await page.waitForSelector('body[data-rendered]');
    await page.check('#follow');
    await page.hover('#stage', { position: { x: 380, y: 200 } }); // 右端付近 → pointer_x ≒ 0.9
    await page.fill('#mouth', '0.5');
    await page.evaluate(() => { const k = window.__karakuri; for (let i = 0; i < 40; i++) k.driver.stepOnce(); k.redraw(); });
    await page.screenshot({ path: join(outDir, 'preview-pointer-mouth-physics.png') });
    info.pointer_state = await page.evaluate(() => ({ ...window.__karakuri.driver.state, params: window.__karakuri.model.params }));
    // 実時間の再生（requestAnimationFrame）: 再生ボタン → 一定時間 → 停止。進んだステップ数と捨てたステップ数を記録する
    await page.click('#play-btn');
    await page.waitForTimeout(1200);
    await page.click('#play-btn');
    info.playback = await page.evaluate(() => ({ k: window.__karakuri.driver.state.k, drive_info: document.getElementById('drive-info').textContent }));
    // 空欄の送信は 0 として送らず、メッセージを出す（段 2-5 引き継ぎ指摘）
    await page.fill('#raw-value', '');
    await page.click('#raw-form button');
    info.empty_value_message = await page.locator('#raw-message').innerText();
    // スマホ幅（390 x 844）
    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const mp = await mobile.newPage();
    await mp.goto(url);
    await mp.waitForSelector('body[data-rendered]');
    await mp.selectOption('#motion', 'sweep');
    await mp.evaluate(() => { const k = window.__karakuri; for (let i = 0; i < 20; i++) k.driver.stepOnce(); k.redraw(); });
    info.mobile_scroll_width = await mp.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: window.innerWidth }));
    await mp.screenshot({ path: join(outDir, 'preview-mobile.png'), fullPage: true });
    await mobile.close();
    info.console_errors = errors;
  }
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify(info, null, 2));
