// Karakuri 段 2-5・3-4: プレビューページ。`serve.mjs` が配信する data/preview-data.mjs（仕様・チェッカ結果・出自・素材）を import して描画する。
// 段 3-4: 物理の揺れ・モーション再生・表情・マウス入力（`pointer_x`・`pointer_y` を `[-1, 1]` に正規化した数値）・口の開き度（固定列または操作）を統合する。
// 入力は有限な数値だけ。映像・画像・音声を受け取らず、保存も外部送信もしない（ページはネットワークを使わない。静的な試験が固定している）。
import { assetBase64, checkResult, provenance, specDoc } from './data/preview-data.mjs';
import { createPreviewDriver, normalizePointer } from './preview-driver.mjs';
import { createPreviewModel } from './preview-model.mjs';
import { esc, parseRawValue, renderDriveInfo, renderErrorHtml, renderRejectionHtml, renderStatusHtml } from './preview-view.mjs';

const $ = (id) => document.getElementById(id);

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function main() {
  $('status').innerHTML = renderStatusHtml({ checkResult, provenance, digest: specDoc.digest });

  // 前段ゲート: チェッカが verified でなければ描画しない
  if (checkResult.verdict !== 'verified') {
    $('error').innerHTML = renderErrorHtml({ kind: 'NotVerified', stage: 'gate', reason: `チェッカ判定が verified でない（${checkResult.verdict}）ため描画しない` });
    return;
  }
  const assets = {};
  for (const [id, b64] of Object.entries(assetBase64)) {
    const m = provenance.asset_mapping.find((x) => x.asset_id === id);
    assets[id] = { bytes: b64ToBytes(b64), sha256: m.to_sha256 };
  }
  const made = await createPreviewModel({ specDoc, assets, canvas: $('stage') });
  if (!made.ok) {
    $('error').innerHTML = renderErrorHtml(made.error);
    return;
  }
  const model = made.value;
  const driver = createPreviewDriver({ model, specDoc });
  const view = { cx: 0, cy: 0, scale: 1.7 };
  let running = false;
  let dropped = 0;
  let last = null;

  const redraw = () => {
    const r = model.render(view);
    $('error').innerHTML = r.ok ? '' : renderErrorHtml(r.error);
    $('step-info').textContent = `step_count: ${r.ok ? r.value.step_count : '—'}`;
    $('drive-info').textContent = renderDriveInfo({ k: driver.state.k, n: driver.state.n, dropped, rejected: driver.rejection_log.length, running });
    const rej = driver.rejection_log.slice(-5).reverse().map((e) => `<li>入力の拒否 #${e.seq}: ${esc(e.violations.map((v) => `${v.input_name}: ${v.kind}`).join(' / '))}</li>`);
    $('rejections').innerHTML = rej.concat(model.rejections.slice().reverse().map(renderRejectionHtml)).join('');
    document.body.dataset.rendered = r.ok ? 'true' : 'false';
  };

  // 手動のパラメータスライダー（停止中だけ有効。再生中は駆動が毎ステップ値を決める）
  const sliders = $('sliders');
  const sliderInputs = [];
  for (const p of model.spec.parameters) {
    const label = document.createElement('label');
    label.innerHTML = `${esc(p.id)}（${esc(p.min)}〜${esc(p.max)} ${esc(p.unit)}） <output>${esc(p.default)}</output>`;
    const input = document.createElement('input');
    input.type = 'range';
    input.id = `slider-${p.id}`;
    input.min = String(p.min);
    input.max = String(p.max);
    input.step = String((p.max - p.min) / 200);
    input.value = String(p.default);
    input.addEventListener('input', () => {
      model.setParams({ [p.id]: Number(input.value) });
      label.querySelector('output').textContent = input.value;
      redraw();
    });
    label.append(input);
    sliders.append(label);
    sliderInputs.push(input);
  }
  const setSlidersEnabled = (on) => sliderInputs.forEach((i) => { i.disabled = !on; });

  // 表情・モーション
  const fill = (sel, items) => {
    for (const it of items) {
      const o = document.createElement('option');
      o.value = it.id;
      o.textContent = it.id;
      sel.append(o);
    }
  };
  fill($('expression'), model.spec.expressions);
  fill($('motion'), model.spec.motions);
  $('expression').addEventListener('change', () => { driver.selectExpression($('expression').value || null); redraw(); });
  $('motion').addEventListener('change', () => { driver.selectMotion($('motion').value || null); redraw(); });

  // マウス入力（キャンバス上の位置を [-1, 1] に正規化した数値だけ。位置以外は読まない・保存しない）
  const stage = $('stage');
  const onPointer = (ev) => {
    if (!$('follow').checked) return;
    driver.setPointer(normalizePointer(ev.clientX, ev.clientY, stage.getBoundingClientRect()));
    if (!running) redraw();
  };
  stage.addEventListener('pointermove', onPointer);
  stage.addEventListener('pointerleave', () => driver.setPointer(null));
  $('follow').addEventListener('change', () => { if (!$('follow').checked) driver.setPointer(null); });

  // 口の開き度: 固定の数値列、または画面上の操作
  $('mouth-seq').addEventListener('change', () => driver.setMouthSequence($('mouth-seq').checked));
  $('mouth').addEventListener('input', () => { driver.setMouth(Number($('mouth').value)); if (!running) redraw(); });

  // 再生ループ（requestAnimationFrame の経過時間を時計に渡す。追い上げ上限は karakuri-clock.mjs）
  const frame = (now) => {
    if (!running) return;
    const delta = last === null ? 0 : now - last;
    last = now;
    const t = driver.tick(delta);
    dropped += t.dropped;
    redraw();
    if (!t.ok) {
      running = false;
      $('error').innerHTML = renderErrorHtml(t.error);
      setSlidersEnabled(true);
      $('play-btn').textContent = '再生';
      return;
    }
    requestAnimationFrame(frame);
  };
  $('play-btn').addEventListener('click', () => {
    running = !running;
    last = null;
    $('play-btn').textContent = running ? '停止' : '再生';
    setSlidersEnabled(!running);
    if (running) requestAnimationFrame(frame);
    else redraw();
  });
  $('step-btn').addEventListener('click', () => {
    const r = driver.stepOnce();
    if (!r.ok) $('error').innerHTML = renderErrorHtml(r.error);
    else redraw();
  });
  $('raw-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const parsed = parseRawValue($('raw-value').value);
    if (!parsed.ok) {
      $('raw-message').textContent = parsed.reason;
      return;
    }
    $('raw-message').textContent = '';
    model.setParams({ [$('raw-id').value]: parsed.value });
    redraw();
  });
  window.__karakuri = { model, driver, redraw, setView: (v) => Object.assign(view, v) };
  redraw();
}

main().catch((e) => {
  $('error').innerHTML = renderErrorHtml({ kind: 'PageError', stage: 'page', reason: String(e && e.message ? e.message : e) });
  document.body.dataset.rendered = 'false';
});
