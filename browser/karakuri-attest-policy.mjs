// Karakuri 段 4-3: 束の検証結果と forge-attest の検証結果（結果 7 分類）を、ADR 0004 決定 5 の表どおりに扱う判定。
// Karakuri は署名・検証を実装しない。ここは「検証結果をどう扱うか」の契約を、模擬の結果で試験するための純粋な写し
// （表示側 Atelier が同じ表に従う。Atelier の実装そのものではない）。外部入出力・時計の読み取りはしない（now は引数）。
export const RESULT_CODES = Object.freeze(['Verified', 'Unsigned', 'UnverifiedDependency', 'ExpiredKey', 'InvalidSignature', 'RevokedKey', 'PolicyError']);
const DOWNGRADABLE = new Set(['Unsigned', 'UnverifiedDependency', 'ExpiredKey']); // enforce では遮断。期限つき warn だけ「出所不明」で表示可
const ALWAYS_BLOCKED = new Set(['InvalidSignature', 'RevokedKey', 'PolicyError']); // warn でも遮断
const MAX_WARN_MS = 90 * 24 * 60 * 60 * 1000; // warn の最大 90 日（ADR 0076 決定 3.2）

// policy: { mode: 'enforce' | 'warn', expires_at?: <ms>, reason?: string }。省略時は enforce。
// warn が有効なのは、mode が 'warn'・理由が空白だけでない・期限が now より先で now から 90 日以内のときだけ。期限切れ・不備の warn は enforce に戻す。
export function effectiveMode(policy, now) {
  if (!policy || policy.mode !== 'warn') return 'enforce';
  const ok = typeof policy.reason === 'string' && policy.reason.trim() !== '' && Number.isFinite(policy.expires_at) && Number.isFinite(now)
    && policy.expires_at > now && policy.expires_at - now <= MAX_WARN_MS;
  return ok ? 'warn' : 'enforce';
}

// bundle: 束の検証の結果 { ok: boolean, reason?: string }。attest: forge-attest の結果コード（文字列）。
// 戻り値: { show: boolean, mark: 'verified' | 'unknown_origin' | null, reason: string }
export function decideDisplay({ bundle, attest, policy, now }) {
  if (!bundle || bundle.ok !== true) return { show: false, mark: null, reason: bundle && bundle.reason ? bundle.reason : 'BundleInvalid' }; // 証明の有無によらず遮断
  if (!RESULT_CODES.includes(attest)) return { show: false, mark: null, reason: 'PolicyError' }; // 未知・欠落の結果は失敗を閉じる
  if (attest === 'Verified') return { show: true, mark: 'verified', reason: 'Verified' };
  if (ALWAYS_BLOCKED.has(attest)) return { show: false, mark: null, reason: attest };
  if (DOWNGRADABLE.has(attest) && effectiveMode(policy, now) === 'warn') return { show: true, mark: 'unknown_origin', reason: attest };
  return { show: false, mark: null, reason: attest };
}
