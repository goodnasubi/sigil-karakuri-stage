// Karakuri 段 2-5: プレビューの状態表示（純粋関数。DOM を持たず HTML 文字列を返す）。
// 段 1 チェッカの `has_unverified_scope: true` のとき、未検証の範囲を示す要素（id="unverified-scope"）を必ず含める。
export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** チェッカ結果と出自の表示。checkResult が無い・verified でない場合は「描画しない」ことを示す（呼び出し側が描画を止める）。 */
export function renderStatusHtml({ checkResult, provenance, digest }) {
  const parts = [];
  const verdict = checkResult && typeof checkResult.verdict === 'string' ? checkResult.verdict : 'unknown';
  const verdictJa = checkResult && checkResult.verdict_ja ? checkResult.verdict_ja : '不明';
  parts.push(`<p id="verdict" data-verdict="${esc(verdict)}">チェッカ判定: <strong>${esc(verdictJa)}</strong>（${esc(verdict)}）</p>`);
  if (digest) parts.push(`<p id="spec-digest">仕様ダイジェスト: <code>${esc(digest)}</code></p>`);
  if (checkResult && checkResult.has_unverified_scope === true) {
    const items = Array.isArray(checkResult.unverified_scope) ? checkResult.unverified_scope : [];
    parts.push(
      `<div id="unverified-scope" role="note"><strong>未検証の範囲あり</strong>（検証済みは「全域の保証」ではない）<ul>${items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></div>`,
    );
  }
  if (provenance && provenance.material) {
    parts.push(`<p id="material-note" data-kind="${esc(provenance.material.kind)}">素材: ${esc(provenance.material.name)}（${esc(provenance.material.kind === 'synthetic' ? '合成素材' : provenance.material.kind)}）— ${esc(provenance.material.reason)}</p>`);
  }
  return parts.join('\n');
}

/** 失敗の表示（描画できない理由を隠さない）。WebGL2 が無い場合の文言は renderer の error.reason をそのまま使う。 */
export function renderErrorHtml(error) {
  const kind = error && error.kind ? error.kind : 'Error';
  const stage = error && error.stage ? error.stage : '';
  const reason = error && error.reason ? error.reason : '原因不明の失敗';
  return `<div id="render-error" role="alert" data-kind="${esc(kind)}" data-stage="${esc(stage)}"><strong>描画できません</strong>: ${esc(reason)}</div>`;
}

/** 拒否されたパラメータ変更の 1 行表示。 */
export function renderRejectionHtml(rej) {
  const e = rej.error || {};
  const vs = Array.isArray(e.violations) ? e.violations : [];
  const text = vs.length > 0
    ? vs.map((v) => `${v.param_id}: ${v.kind}（値 ${v.value_text}${v.min !== null && v.max !== null ? `、範囲 ${v.min}〜${v.max}` : ''}）`).join(' / ')
    : (e.reason || '拒否');
  return `<li>${esc(text)}</li>`;
}

/**
 * 「任意の値を送る」フォームの入力文字列を数値にする（段 3-4。段 2-5 引き継ぎ指摘: 空欄を黙って 0 にしない）。
 * 空欄・空白だけは `{ ok: false }`（set_params を呼ばない）。`NaN`・`Infinity`・`-Infinity` は検査用にそのまま数値にする。
 * それ以外は Number() の結果（数値でない文字列は NaN になり、set_params が拒否する）。
 */
export function parseRawValue(text) {
  const t = String(text).trim();
  if (t === '') return { ok: false, reason: '値が空です（0 とは扱わない）。数値か NaN・Infinity を入力してください' };
  if (t === 'NaN') return { ok: true, value: NaN };
  if (t === 'Infinity') return { ok: true, value: Infinity };
  if (t === '-Infinity') return { ok: true, value: -Infinity };
  return { ok: true, value: Number(t) };
}

/** 駆動状態の 1 行表示（ステップ数・モーションのステップ・追い上げで捨てたステップ・入力の拒否件数）。 */
export function renderDriveInfo({ k, n, dropped, rejected, running }) {
  return `${running ? '再生中' : '停止中'} ｜ ステップ ${k}（モーション ${n}）｜ 追い上げで捨てたステップ ${dropped} ｜ 入力の拒否 ${rejected} 件`;
}
