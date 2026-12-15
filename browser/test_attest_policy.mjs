// Karakuri 段 4-3: 検証結果の扱い（ADR 0004 決定 5 の表）の模擬証明試験と、PR ジョブに署名鍵が渡らないことの静的確認。
// 使い方: node browser/test_attest_policy.mjs <書き出しCLI> <書き出し器> <チェッカ> <verified の仕様>
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyBundle } from './karakuri-bundle.mjs';
import { RESULT_CODES, decideDisplay, effectiveMode } from './karakuri-attest-policy.mjs';

const [writer, exporter, checker, okSpec] = process.argv.slice(2);
assert.ok(okSpec, '使い方: node test_attest_policy.mjs <書き出しCLI> <書き出し器> <チェッカ> <仕様>');
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 15);

let passed = 0;
function test(name, fn) {
  try {
    fn();
  } catch (e) {
    console.error(`FAIL: ${name}`);
    throw e;
  }
  passed += 1;
  console.log(`ok: ${name}`);
}

const good = { ok: true };
const bad = { ok: false, reason: 'BundleDigestMismatch' };
const WARN = { mode: 'warn', expires_at: NOW + 30 * DAY, reason: '導入期の移行（段階 A）' };
const show = (r) => [r.show, r.mark];

test('結果 7 分類: enforce（既定。ポリシー省略も同じ）は Verified だけ表示し、他は遮断する', () => {
  assert.deepEqual([...RESULT_CODES], ['Verified', 'Unsigned', 'UnverifiedDependency', 'ExpiredKey', 'InvalidSignature', 'RevokedKey', 'PolicyError']);
  for (const policy of [undefined, { mode: 'enforce' }]) {
    for (const code of RESULT_CODES) {
      const r = decideDisplay({ bundle: good, attest: code, policy, now: NOW });
      if (code === 'Verified') assert.deepEqual(show(r), [true, 'verified']);
      else assert.deepEqual([show(r), r.reason], [[false, null], code], code);
    }
  }
});

test('期限つき warn: Unsigned・ExpiredKey・UnverifiedDependency だけ「出所不明」印つきで表示でき、他は warn でも遮断する', () => {
  for (const code of ['Unsigned', 'ExpiredKey', 'UnverifiedDependency']) {
    assert.deepEqual(show(decideDisplay({ bundle: good, attest: code, policy: WARN, now: NOW })), [true, 'unknown_origin'], code);
  }
  for (const code of ['InvalidSignature', 'RevokedKey', 'PolicyError']) {
    assert.deepEqual(show(decideDisplay({ bundle: good, attest: code, policy: WARN, now: NOW })), [false, null], code);
  }
  assert.deepEqual(show(decideDisplay({ bundle: good, attest: 'Verified', policy: WARN, now: NOW })), [true, 'verified']);
});

test('warn の不備・期限切れは自動で enforce に戻る（理由なし・期限なし・期限切れ・90 日超・非有限の時刻）', () => {
  const cases = {
    '期限切れ': { ...WARN, expires_at: NOW - 1 },
    '期限ちょうど': { ...WARN, expires_at: NOW },
    '90 日超': { ...WARN, expires_at: NOW + 90 * DAY + 1 },
    '理由が空': { ...WARN, reason: '' },
    '理由が空白だけ': { ...WARN, reason: ' \t\n　' },
    '理由なし': { mode: 'warn', expires_at: NOW + DAY },
    '期限なし': { mode: 'warn', reason: 'x' },
    '期限が数値でない': { ...WARN, expires_at: '2027-01-01' },
  };
  for (const [name, policy] of Object.entries(cases)) {
    assert.equal(effectiveMode(policy, NOW), 'enforce', name);
    assert.equal(decideDisplay({ bundle: good, attest: 'Unsigned', policy, now: NOW }).show, false, name);
  }
  assert.equal(effectiveMode(WARN, Number.NaN), 'enforce', '時刻が確定しないときは warn にしない');
  assert.equal(effectiveMode({ ...WARN, expires_at: NOW + 90 * DAY }, NOW), 'warn', '90 日ちょうどは有効');
});

test('束の検証に失敗した束は、証明の結果・モードによらず遮断し、束の理由の語を返す', () => {
  for (const code of RESULT_CODES) {
    for (const policy of [undefined, WARN]) {
      const r = decideDisplay({ bundle: bad, attest: code, policy, now: NOW });
      assert.deepEqual([r.show, r.reason], [false, 'BundleDigestMismatch'], code);
    }
  }
  assert.equal(decideDisplay({ bundle: undefined, attest: 'Verified', now: NOW }).show, false);
});

test('未知・欠落の証明の結果は PolicyError として遮断する（失敗は閉じる）', () => {
  for (const attest of [undefined, null, '', 'verified', 'Unknown', 0]) {
    const r = decideDisplay({ bundle: good, attest, policy: WARN, now: NOW });
    assert.deepEqual([r.show, r.reason], [false, 'PolicyError'], String(attest));
  }
});

// 実際の束（書き出し CLI の出力）に模擬の結果を組み合わせる。署名・検証そのものは forge-attest の責務で、ここでは扱わない
const tmp = mkdtempSync(join(tmpdir(), 'karakuri-attest-'));
const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');
const res = join(tmp, 'res.json');
writeFileSync(res, spawnSync(checker, [okSpec], { encoding: 'buffer' }).stdout);
function bundleDir(name) {
  const out = join(tmp, name);
  const r = spawnSync(writer, [okSpec, res, out, '--exporter-sha256', sha(exporter), '--checker-sha256', sha(checker)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return out;
}

test('実際の束 + 模擬の結果: 束が受理されるときだけ表の判定になり、証明ファイルの有無は束の検証を変えない', () => {
  const dir = bundleDir('b1');
  assert.deepEqual(verifyBundle(dir), { ok: true });
  assert.deepEqual(show(decideDisplay({ bundle: verifyBundle(dir), attest: 'Unsigned', now: NOW })), [false, null], 'PR 上の束は証明なし（Unsigned）→ enforce で遮断');
  writeFileSync(join(dir, 'bundle.json.attest.json'), '模擬の証明（中身は forge-attest の検証が見る。ここでは見ない）');
  assert.deepEqual(verifyBundle(dir), { ok: true });
  assert.deepEqual(show(decideDisplay({ bundle: verifyBundle(dir), attest: 'Verified', now: NOW })), [true, 'verified']);
  assert.deepEqual(show(decideDisplay({ bundle: verifyBundle(dir), attest: 'InvalidSignature', policy: WARN, now: NOW })), [false, null]);
  writeFileSync(join(dir, 'check-result.json'), 'x');
  assert.equal(decideDisplay({ bundle: verifyBundle(dir), attest: 'Verified', now: NOW }).show, false, '束が壊れていれば Verified でも遮断');
});

// --- PR ジョブに署名鍵が渡らないことの静的確認（CI の雛形と既存のワークフロー） ---
const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const stripComments = (t) => t.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
// `jobs:` 直下のジョブ名ごとに本文を切り出す（YAML ライブラリを使わない簡易分割。2 スペース字下げのジョブ名）
function jobsOf(text) {
  const body = stripComments(text);
  const idx = body.indexOf('\njobs:');
  assert.ok(idx >= 0, 'jobs: が無い');
  const lines = body.slice(idx + 1).split('\n').slice(1);
  const jobs = {};
  let cur = null;
  for (const line of lines) {
    const m = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (m) {
      cur = m[1];
      jobs[cur] = '';
    } else if (cur) jobs[cur] += `${line}\n`;
  }
  return { jobs, head: body.slice(0, idx) };
}
const KEY = /FORGE_ATTEST_SIGNING_KEY|signing[-_]key|\bsecrets\.|secrets:\s*inherit|id-token:\s*write/i;

// シークレットに近づけてはならない起動条件（PR 系・コメント系・workflow_run など、未信頼の入力で動き得るもの）。
// 許可リスト方式: これらのいずれかを含むワークフローは鍵・シークレットを参照しない。
const UNTRUSTED_TRIGGER = /\b(pull_request\w*|workflow_run|issue_comment|issues|discussion\w*|pull_request_review\w*|fork|watch|check_run|check_suite|status)\b/;
function triggersOf(text) {
  const body = stripComments(text);
  const idx = body.indexOf('\njobs:');
  return idx >= 0 ? body.slice(0, idx) : body;
}
export function violatesIsolation(text) {
  return UNTRUSTED_TRIGGER.test(triggersOf(text)) && KEY.test(stripComments(text));
}

test('起動条件の判定そのものの試験: workflow_run・コメント系・review 系・pull_request_target も鍵の参照を拒む', () => {
  const wf = (on, body) => `name: x\non: ${on}\njobs:\n  a:\n    steps:\n      - run: ${body}\n`;
  const bad = '${{ secrets.FORGE_ATTEST_SIGNING_KEY }}';
  for (const on of ['pull_request', 'pull_request_target', 'pull_request_review', 'pull_request_review_comment', 'issue_comment', 'workflow_run', 'issues', 'discussion_comment']) {
    assert.equal(violatesIsolation(wf(on, bad)), true, on);
    assert.equal(violatesIsolation(wf(on, 'echo ok')), false, `${on}（参照なしは可）`);
  }
  assert.equal(violatesIsolation(wf('push', bad)), false, 'push（保護ブランチ）は対象外（署名の雛形の個別試験が見る）');
  assert.equal(violatesIsolation(wf('[push, workflow_run]', '${{ secrets.X }}')), true, '複数の起動条件の 1 つでも未信頼なら拒む');
  assert.equal(violatesIsolation(wf('pull_request', 'secrets: inherit')), true, 'secrets: inherit');
});

test('PR ジョブ: .github/workflows の全ワークフローは PR・コメント・workflow_run 等の起動条件で動くものに署名鍵・シークレットを参照しない', () => {
  const dir = join(ROOT, '.github/workflows');
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
  assert.ok(files.includes('gate.yml'));
  for (const f of files) {
    const text = stripComments(readFileSync(join(dir, f), 'utf8'));
    assert.ok(!/pull_request_target/.test(text), `${f}: pull_request_target を使わない`);
    assert.ok(!violatesIsolation(text), `${f}: 未信頼の入力で動き得る起動条件のワークフローが鍵・シークレットを参照している`);
  }
  assert.ok(!/\bsecrets\./.test(stripComments(read('.github/workflows/gate.yml'))));
});

test('署名ワークフロー: PRで動かず、鍵を参照するのは sign ジョブだけで、保護ブランチ／リリースかつテスト合格後・保護環境つき', () => {
  const text = read('.github/workflows/bundle-attest.yml');
  const { jobs, head } = jobsOf(text);
  assert.deepEqual(Object.keys(jobs).sort(), ['build', 'sign', 'verify']);
  assert.ok(!UNTRUSTED_TRIGGER.test(head), '起動条件に PR 系・コメント系・workflow_run を含めない');
  assert.ok(!/id-token/.test(text), 'id-token 権限を足さない（OIDC 経由の鍵の取り出しを許さない）');
  assert.match(head, /push:\s*\n\s*branches:\s*\[main\]/);
  assert.match(head, /release:\s*\n\s*types:\s*\[published\]/);
  assert.match(head, /permissions:\s*\n\s*contents:\s*read/);
  assert.ok(!KEY.test(head), 'ワークフロー全体の env などに鍵を置かない');
  assert.ok(!KEY.test(jobs.build), 'build ジョブ（鍵なし）がシークレットを参照しない');
  assert.ok(!KEY.test(jobs.verify), 'verify ジョブ（鍵なし）がシークレットを参照しない');
  assert.match(jobs.sign, /needs:\s*build/);
  assert.match(jobs.sign, /if:\s*github\.event_name == 'release' \|\| github\.ref == 'refs\/heads\/main'/);
  assert.match(jobs.sign, /environment:\s*attest-signing/);
  const refs = text.match(/secrets\.[A-Z0-9_]+/g) ?? [];
  assert.deepEqual(refs, ['secrets.FORGE_ATTEST_SIGNING_KEY_B64'], 'シークレットの参照は署名鍵 1 つだけ');
  assert.ok(stripComments(jobs.sign).includes('umask 077'), '鍵ファイルは 0600');
  assert.ok(stripComments(jobs.sign).includes('chmod 600'), '鍵ファイルは 0600');
  assert.ok(!/echo[^\n]*\$FORGE_ATTEST_SIGNING_KEY|cat[^\n]*signing\.key/.test(jobs.sign), '鍵をログへ出さない');
  assert.match(jobs.sign, /forge-attest sign/, '実署名を呼ぶ');
  assert.match(jobs.verify, /forge-attest verify/, '検証ゲートを呼ぶ');
  assert.match(jobs.verify, /check_attest_payload\.mjs/, 'ペイロード一致確認を重ねる');
  for (const m of text.matchAll(/^\s*ref:\s*(\S+)\s*$/gm)) {
    assert.match(m[1], /^[0-9a-f]{40}$/, `checkout の ref はフル SHA: ${m[1]}`);
  }
});

test('署名鍵・秘密の実体がリポジトリに無い（PEM の鍵ブロックを置かない）', () => {
  // このリポジトリが追跡するファイルだけを調べる（CI が取得する compiler/ など他リポジトリの作業木は対象外）
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean).map((f) => join(ROOT, f));
  for (const p of tracked) {
    if (!existsSync(p)) continue;
    if (/\.(png|jpg|psd|ico)$/i.test(p)) continue;
    const t = readFileSync(p, 'utf8');
    assert.ok(!/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t), `${p}: 秘密鍵らしき文字列`);
  }
});

console.log(`ok: ${passed} 件`);
