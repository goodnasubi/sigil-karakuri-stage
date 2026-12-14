// Karakuri 段 2-5: プレビューページ。`serve.mjs` が配信する data/（spec.json・assets・check-result.json・provenance.json）を読んで描画する。
import { createPreviewModel } from './preview-model.mjs';
import { esc, renderErrorHtml, renderRejectionHtml, renderStatusHtml } from './preview-view.mjs';

const $ = (id) => document.getElementById(id);
const getJson = async (url) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url} を取得できない（${r.status}）`);
  return r.json();
};

async function main() {
  const specDoc = await getJson('./data/spec.json');
  const checkResult = await getJson('./data/check-result.json');
  const provenance = await getJson('./data/provenance.json');
  $('status').innerHTML = renderStatusHtml({ checkResult, provenance, digest: specDoc.digest });

  // 前段ゲート: チェッカが verified でなければ描画しない
  if (checkResult.verdict !== 'verified') {
    $('error').innerHTML = renderErrorHtml({ kind: 'NotVerified', stage: 'gate', reason: `チェッカ判定が verified でない（${checkResult.verdict}）ため描画しない` });
    return;
  }
  const assets = {};
  for (const [id, path] of Object.entries(provenance.asset_files)) {
    const bytes = new Uint8Array(await (await fetch(`./data/${path}`)).arrayBuffer());
    const m = provenance.asset_mapping.find((x) => x.asset_id === id);
    assets[id] = { bytes, sha256: m.to_sha256 };
  }
  const made = await createPreviewModel({ specDoc, assets, canvas: $('stage') });
  if (!made.ok) {
    $('error').innerHTML = renderErrorHtml(made.error);
    return;
  }
  const model = made.value;
  const view = { cx: 0, cy: 0, scale: 1.7 };

  const redraw = () => {
    const r = model.render(view);
    $('error').innerHTML = r.ok ? '' : renderErrorHtml(r.error);
    $('step-info').textContent = `step_count: ${r.ok ? r.value.step_count : '—'}`;
    $('rejections').innerHTML = model.rejections.slice().reverse().map(renderRejectionHtml).join('');
    document.body.dataset.rendered = r.ok ? 'true' : 'false';
  };

  const sliders = $('sliders');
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
      const r = model.setParams({ [p.id]: Number(input.value) });
      label.querySelector('output').textContent = input.value;
      if (r.ok) redraw();
      else redraw();
    });
    label.append(input);
    sliders.append(label);
  }
  $('step-btn').addEventListener('click', () => {
    model.step(1);
    redraw();
  });
  $('raw-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const id = $('raw-id').value;
    const text = $('raw-value').value.trim();
    const value = text === 'NaN' ? NaN : text === 'Infinity' ? Infinity : text === '-Infinity' ? -Infinity : Number(text);
    model.setParams({ [id]: value });
    redraw();
  });
  window.__karakuri = { model, redraw, setView: (v) => Object.assign(view, v) };
  redraw();
}

main().catch((e) => {
  $('error').innerHTML = renderErrorHtml({ kind: 'PageError', stage: 'page', reason: String(e && e.message ? e.message : e) });
  document.body.dataset.rendered = 'false';
});
