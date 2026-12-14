// Karakuri 段 3-4: プレビューの駆動（DOM を持たない）。物理の揺れ・モーション再生・表情・入力写像（マウス位置・口の開き度）を、
// 境界の外側の層（時計・再生・入力適用）でまとめ、毎ステップ `set_params` → `step` に渡す。境界の呼び出し 4 つ・`karakuri-spec` v3 は変えない。
//
// 入力は有限な数値だけ（ADR 0003 決定 4）: マウス位置は `[-1, 1]` に正規化した `pointer_x`・`pointer_y`、口の開き度は `mouth_open_level`
// （固定の数値列、または画面上の操作）。映像・画像・音声は受け取らず、保存も外部送信もしない。範囲外・非有限・未知の入力名は、
// 入力適用層（karakuri-input.mjs）が部分適用せず拒否し、拒否ログに残す（そのステップは入力を適用しない）。
import { advanceClock, newClock } from '../karakuri-clock.mjs';
import { createInputLayer } from '../karakuri-input.mjs';
import { composeParams } from '../karakuri-playback.mjs';

/** 口の開き度の固定の数値列（口パクの見本）。各値を MOUTH_HOLD_STEPS ステップずつ保って周回する。ステップ番号だけで決まる。 */
export const MOUTH_SEQUENCE = Object.freeze([0, 0.3, 0.7, 1, 0.7, 0.3]);
export const MOUTH_HOLD_STEPS = 8;

/** ステップ番号 k での固定列の値（決定的）。 */
export function mouthSequenceAt(k) {
  return MOUTH_SEQUENCE[Math.floor(k / MOUTH_HOLD_STEPS) % MOUTH_SEQUENCE.length];
}

/**
 * 画面上の座標を `[-1, 1]` に正規化する（y は上向き）。矩形の外は端に丸める。座標・矩形が非有限、または幅・高さが 0 以下なら null（入力を与えない）。
 * rect: `{ left, top, width, height }`（getBoundingClientRect の形）。
 */
export function normalizePointer(clientX, clientY, rect) {
  const ok = [clientX, clientY, rect.left, rect.top, rect.width, rect.height].every((v) => typeof v === 'number' && Number.isFinite(v));
  if (!ok || rect.width <= 0 || rect.height <= 0) return null;
  const clamp = (v) => Math.max(-1, Math.min(1, v));
  return { x: clamp(((clientX - rect.left) / rect.width) * 2 - 1), y: clamp(1 - ((clientY - rect.top) / rect.height) * 2) };
}

/**
 * model: createPreviewModel の結果、specDoc: 検証済みの仕様。
 * 状態: 実行したステップ数 k（物理・口パク列の番号）、モーションのステップ n（選択でリセット）、表情・モーションの選択、入力の現在値。
 */
export function createPreviewDriver({ model, specDoc }) {
  const spec = specDoc.spec;
  const layer = createInputLayer(specDoc);
  const mapped = new Set(spec.input_mappings.map((m) => m.input_name));
  const st = { clock: newClock(), k: 0, n: 0, expression: null, motion: null, pointer: null, mouth: 0, mouthSequence: false, lastError: null };

  const driver = {
    get state() {
      return { k: st.k, n: st.n, expression: st.expression, motion: st.motion, pointer: st.pointer === null ? null : { ...st.pointer }, mouth: st.mouth, mouthSequence: st.mouthSequence, acc: st.clock.acc };
    },
    get rejection_log() {
      return layer.rejection_log;
    },
    get lastError() {
      return st.lastError;
    },
    selectExpression(id) {
      if (id !== null && !spec.expressions.some((e) => e.id === id)) throw new Error(`未知の表情 ID: ${String(id)}`);
      st.expression = id;
    },
    selectMotion(id) {
      if (id !== null && !spec.motions.some((m) => m.id === id)) throw new Error(`未知のモーション ID: ${String(id)}`);
      st.motion = id;
      st.n = 0; // 選んだ時点から先頭の再生
    },
    /** 正規化済みのポインタ（`{x, y}` か null）。値の検査は入力適用層が行う（範囲外・非有限は拒否ログに残り、そのステップは入力を適用しない）。 */
    setPointer(p) {
      st.pointer = p === null ? null : { x: p.x, y: p.y };
    },
    setMouth(level) {
      st.mouth = level;
    },
    setMouthSequence(on) {
      st.mouthSequence = on === true;
    },
    /** ステップ k に与える入力（写像のある入力名だけ。写像が無い入力（`pointer_y` など）は適用先が無いので渡さない）。 */
    inputsAt(k) {
      const raw = {};
      if (st.pointer !== null) {
        raw.pointer_x = st.pointer.x;
        raw.pointer_y = st.pointer.y;
      }
      raw.mouth_open_level = st.mouthSequence ? mouthSequenceAt(k) : st.mouth;
      return Object.fromEntries(Object.entries(raw).filter(([name]) => mapped.has(name)));
    },
    /** 1 ステップ進める: 入力適用 → 合成（既定値 < 表情 < 入力 < モーション）→ set_params → step。失敗は型付きエラーで返し、状態は進めない。 */
    stepOnce() {
      const applied = layer.apply(driver.inputsAt(st.k));
      const inputs = applied.ok ? applied.value : {}; // 拒否されたステップは入力を適用しない（部分適用しない）
      const params = composeParams(specDoc, { expression: st.expression, inputs, motion: st.motion }, st.n);
      const r = model.setParams(params);
      if (!r.ok) return { ok: false, error: { stage: 'set_params', ...r.error } };
      const s = model.step(1);
      if (!s.ok) return { ok: false, error: { stage: 'step', ...s.error } };
      st.k += 1;
      if (st.motion !== null) st.n += 1;
      return { ok: true, value: { rejected: !applied.ok } };
    },
    /** 描画フレームの経過時間（ミリ秒）を渡す。時計が決めたステップ数（追い上げ上限つき）だけ進める。 */
    tick(deltaMs) {
      const a = advanceClock(st.clock, deltaMs, spec.step_dt);
      st.clock = a.clock;
      for (let i = 0; i < a.steps; i++) {
        const r = driver.stepOnce();
        if (!r.ok) {
          st.lastError = r.error;
          return { ok: false, error: r.error, steps: i, dropped: a.dropped };
        }
      }
      return { ok: true, steps: a.steps, dropped: a.dropped };
    },
  };
  return driver;
}
