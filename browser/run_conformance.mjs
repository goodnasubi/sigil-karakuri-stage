// Karakuri 段 2-4: 適合試験ランナー（Node.js 用）。
// 使い方: node browser/run_conformance.mjs <spec.json> --checker <チェッカ> --reference <参照実装> [--params <JSON>]... [--steps 0,1,5]
//   --params は JSON オブジェクト文字列（例 '{"head_yaw":15,"hair_sway":0.5}'）。複数指定可。既定値・全パラメータ最小値・最大値の組は常に使う。
// 終了コード: 0 = 全件合格、1 = 不合格（理由を標準出力へ）、2 = 前段ゲートで拒否（チェッカが verified でない）または使い方の誤り。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { compareFrames, formatFailure } from './karakuri-conformance.mjs';
import { createBackend } from './karakuri-backend.mjs';

const enc = new TextEncoder();

/** 前段ゲート: 段 1 チェッカの verdict が "verified"（終了コード 0）の仕様だけを通す。 */
export function gate(specPath, checkerPath) {
  const r = spawnSync(checkerPath, [specPath], { encoding: 'utf8' });
  let verdict = null;
  try {
    verdict = JSON.parse(r.stdout).verdict;
  } catch {
    // チェッカの出力が JSON でなければ verdict 不明のまま拒否する
  }
  return { ok: r.status === 0 && verdict === 'verified', exit_code: r.status, verdict };
}

/** 素材のバイト列は書き出し器サンプルの既知の文字列 `karakuri:sample:siji:<素材ID>:v1`（段 2-3 のテストと同じ）。 */
export function sampleAssets(specDoc) {
  const out = {};
  for (const a of specDoc.spec.assets) out[a.id] = { bytes: enc.encode(`karakuri:sample:siji:${a.id}:v1`), sha256: a.sha256 };
  return out;
}

/** 仕様から決まるパラメータの組: 既定値（空）・全最小・全最大に、呼び出し側が渡した代表点を足す。 */
export function paramCases(specDoc, extra = []) {
  const ps = specDoc.spec.parameters;
  const cases = [{ label: 'default', params: {} }];
  cases.push({ label: 'all-min', params: Object.fromEntries(ps.map((p) => [p.id, p.min])) });
  cases.push({ label: 'all-max', params: Object.fromEntries(ps.map((p) => [p.id, p.max])) });
  extra.forEach((params, i) => cases.push({ label: `extra${i}`, params }));
  return cases;
}

function referenceFrame(referencePath, specPath, params, stepCount, dir) {
  const args = [specPath, '--step-count', String(stepCount)];
  if (Object.keys(params).length > 0) {
    const f = join(dir, `params-${Math.random().toString(36).slice(2)}.json`);
    writeFileSync(f, JSON.stringify(params));
    args.push('--params', f);
  }
  const r = spawnSync(referencePath, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`参照実装が失敗（終了コード ${r.status}）: ${r.stdout.slice(0, 300)}`);
  return JSON.parse(r.stdout);
}

function backendFrame(specDoc, params, stepCount) {
  const be = createBackend();
  const l = be.load(specDoc, sampleAssets(specDoc));
  if (!l.ok) throw new Error(`バックエンド load 失敗: ${JSON.stringify(l.error)}`);
  const h = l.value;
  if (Object.keys(params).length > 0) {
    const s = be.set_params(h, params);
    if (!s.ok) throw new Error(`バックエンド set_params 失敗: ${JSON.stringify(s.error)}`);
  }
  for (let i = 0; i < stepCount; i++) {
    const s = be.step(h, specDoc.spec.step_dt);
    if (!s.ok) throw new Error(`バックエンド step 失敗: ${JSON.stringify(s.error)}`);
  }
  const f = be.frame(h);
  if (!f.ok) throw new Error(`バックエンド frame 失敗: ${JSON.stringify(f.error)}`);
  return f.value;
}

/**
 * 適合試験の全体。前段ゲート → 全ケース（パラメータの組 × ステップ数）の比較。
 * `tamper`（試験用）は、バックエンド出力を比較前に書き換える関数 `(frame, caseInfo) => frame`。
 * 戻り値: `{ ok, stage: 'gate' | 'compare', gate, cases: [{label, steps, ok, failures}] }`
 */
export function runConformance(specPath, { checker, reference, extraParams = [], steps = [0, 1, 5], tamper = null } = {}) {
  const g = gate(specPath, checker);
  if (!g.ok) return { ok: false, stage: 'gate', gate: g, cases: [] };
  const specDoc = JSON.parse(readFileSync(specPath, 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'karakuri-conformance-'));
  const cases = [];
  for (const pc of paramCases(specDoc, extraParams)) {
    for (const n of steps) {
      const r = referenceFrame(reference, specPath, pc.params, n, dir);
      let a = backendFrame(specDoc, pc.params, n);
      if (tamper) a = tamper(structuredClone(a), { label: pc.label, steps: n });
      const c = compareFrames(specDoc, a, r);
      cases.push({ label: pc.label, steps: n, ok: c.ok, failures: c.failures });
    }
  }
  return { ok: cases.every((c) => c.ok), stage: 'compare', gate: g, cases };
}

function main(argv) {
  const specPath = argv[0];
  const opt = { extraParams: [], steps: [0, 1, 5] };
  for (let i = 1; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--checker') opt.checker = v;
    else if (k === '--reference') opt.reference = v;
    else if (k === '--params') opt.extraParams.push(JSON.parse(v));
    else if (k === '--steps') opt.steps = v.split(',').map(Number);
    else return usage();
  }
  if (!specPath || !opt.checker || !opt.reference) return usage();
  const res = runConformance(specPath, opt);
  if (res.stage === 'gate') {
    console.log(`適合試験を拒否: 前段ゲート（チェッカ verdict=${res.gate.verdict}, 終了コード ${res.gate.exit_code}）。verified の仕様だけを通す`);
    return 2;
  }
  for (const c of res.cases) {
    console.log(`${c.ok ? '合格' : '不合格'}: パラメータ=${c.label} ステップ数=${c.steps}`);
    for (const f of c.failures) console.log(`  ${formatFailure(f)}`);
  }
  console.log(res.ok ? `適合試験 合格（${res.cases.length} ケース）` : '適合試験 不合格');
  return res.ok ? 0 : 1;
}

function usage() {
  console.error('使い方: node run_conformance.mjs <spec.json> --checker <チェッカ> --reference <参照実装> [--params <JSON>]... [--steps 0,1,5]');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
