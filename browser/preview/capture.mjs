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
    info.console_errors = errors;
  }
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify(info, null, 2));
