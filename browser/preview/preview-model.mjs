// Karakuri 段 2-5: プレビューのモデル（DOM を持たない）。バックエンド境界とレンダラをつなぐだけで、描画指示の中身は作らない。
//   パラメータ変更は set_params の結果をそのまま見せる: 範囲外・NaN・未知 ID は拒否され、直前の有効な状態が保たれる（部分適用しない）。
//   物理・表情・リップシンク・顔トラッキングは段 3 で、ここには無い。
import { createBackend } from '../karakuri-backend.mjs';
import { createRenderer } from '../karakuri-renderer.mjs';

/**
 * specDoc: パース済みの仕様、assets: `{ asset_id: { bytes, sha256 } }`、canvas: WebGL2 を持つキャンバス。
 * 戻り値: Promise<{ ok: true, value: Model } | { ok: false, error }>。WebGL2 が無い場合は renderer のエラー（kind: WebGL2Unavailable）がそのまま返る。
 */
export async function createPreviewModel({ specDoc, assets, canvas, decode, backend = createBackend() }) {
  const loaded = backend.load(specDoc, assets);
  if (!loaded.ok) return { ok: false, error: { stage: 'load', ...loaded.error } };
  const handle = loaded.value;
  const rr = await createRenderer(canvas, assets, decode ? { decode } : {});
  if (!rr.ok) return { ok: false, error: { stage: 'renderer', ...rr.error } };
  const renderer = rr.value;
  const spec = specDoc.spec;
  const rejections = []; // 拒否の履歴（新しい順に表示するため古い順で持つ）
  const params = Object.fromEntries(spec.parameters.map((p) => [p.id, p.default]));

  const model = {
    spec,
    get handle() {
      return handle;
    },
    get params() {
      return { ...params };
    },
    get rejections() {
      return rejections.slice();
    },
    /** パラメータを設定する。拒否時は何も適用されず、`{ ok: false, error }` を返して拒否履歴に積む。 */
    setParams(next) {
      const r = backend.set_params(handle, next);
      if (!r.ok) {
        rejections.push({ requested: next, error: r.error });
        return r;
      }
      Object.assign(params, next);
      return r;
    },
    /** 固定刻み（spec.step_dt）で n 回進める。物理は積分されるが（段 3-1）、プレビューの操作・表示への物理の統合は段 3-4。境界の呼び出し列として通す。 */
    step(n = 1) {
      for (let i = 0; i < n; i++) {
        const r = backend.step(handle, spec.step_dt);
        if (!r.ok) return r;
      }
      return { ok: true, value: undefined };
    },
    /** frame() → draw()。失敗は何も描かずに型付きエラー（frame 側・描画側）。 */
    render(view, clearColor) {
      const f = backend.frame(handle);
      if (!f.ok) return { ok: false, error: { stage: 'frame', ...f.error } };
      const d = renderer.draw(f.value, view, clearColor);
      if (!d.ok) return { ok: false, error: { stage: 'draw', ...d.error } };
      return { ok: true, value: f.value };
    },
    dispose() {
      renderer.dispose();
    },
  };
  return { ok: true, value: model };
}
