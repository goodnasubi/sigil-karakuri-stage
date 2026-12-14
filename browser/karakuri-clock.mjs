// Karakuri 段 3-4: 実時間とステップ刻みの対応（ADR 0003「限界」で 3-4 に委ねられた点）。境界（load / set_params / step / frame）の外側の純関数。
//
// 規則（docs/preview.md §10）:
//   - 1 ステップは仕様の step_dt（秒）。描画フレームの経過時間（ミリ秒）を蓄積し、step_dt ごとに 1 ステップ進める。
//   - 1 フレームで進めるステップ数の上限は MAX_CATCH_UP_STEPS（5）。遅れがそれを超えても、超えた分は**捨てる**（追い上げない）。
//     タブが裏に回った後などに大量のステップを一度に走らせて固まるのを防ぐ。捨てた分は dropped に数える。
//   - 蓄積は step_dt 未満の端数だけを持ち越す。経過時間が非有限・負の値は 0 として扱う（時計の逆行・NaN で状態を壊さない）。
//   - 再生の決定性: 状態は「実行したステップ番号の列」だけで決まる。フレームの分割（どの大きさの経過時間で何回呼ぶか）は、
//     実行するステップの総数にだけ影響し、各ステップの中身には影響しない。時計は実行するステップ数を決めるだけで、値の計算には入らない。
export const MAX_CATCH_UP_STEPS = 5;

/** 蓄積の初期状態。acc は秒（step_dt 未満）。 */
export function newClock() {
  return { acc: 0 };
}

/**
 * 経過時間（ミリ秒）を加えて、このフレームで進めるステップ数を決める。純関数（引数の clock は変えず、新しい状態を返す）。
 * 戻り値: `{ clock, steps, dropped }`。steps は 0 以上 maxCatchUp 以下の整数、dropped は捨てたステップ数。
 */
export function advanceClock(clock, deltaMs, stepDt, maxCatchUp = MAX_CATCH_UP_STEPS) {
  if (!Number.isFinite(stepDt) || stepDt <= 0) throw new Error('step_dt は正の有限数が必要');
  if (!Number.isInteger(maxCatchUp) || maxCatchUp < 1) throw new Error('追い上げ上限は 1 以上の整数が必要');
  const delta = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs / 1000 : 0;
  const total = clock.acc + delta;
  const due = Math.floor(total / stepDt);
  const steps = Math.min(due, maxCatchUp);
  const rest = total - due * stepDt; // 捨てる分を含めて、端数だけ残す
  return { clock: { acc: rest > 0 ? rest : 0 }, steps, dropped: due - steps };
}
