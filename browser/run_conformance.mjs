// Karakuri 段 2-4: 適合試験ランナー（Node.js 用）。
// 使い方: node browser/run_conformance.mjs <spec.json> --checker <チェッカ> --reference <参照実装> [--params <JSON>]... [--steps 0,1,5]
//   --params は JSON オブジェクト文字列（例 '{"head_yaw":15}'）。複数指定可。既定値・全パラメータ最小値・最大値の組は常に使う。
// 終了コード: 0 = 全件合格、1 = 不合格（理由を標準出力へ）、2 = 前段ゲートで拒否（チェッカが verified でない）または使い方の誤り。
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PHYSICS_SEQUENCES, compareFrames, comparePhysics, comparePlayback, formatFailure, physicsSequenceInput } from './karakuri-conformance.mjs';
import { createBackend } from './karakuri-backend.mjs';
import { composeParams, expressionRecord, motionTrace } from './karakuri-playback.mjs';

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

/** 物理が駆動するパラメータ（駆動先）の ID 集合。`set_params` では設定できない（ADR 0003 決定 1。違反種別 physics_driven）。 */
export function drivenParamIds(specDoc) {
  return new Set(specDoc.spec.physics.map((p) => p.target_param_id));
}

/**
 * 仕様から決まるパラメータの組: 既定値（空）・全最小・全最大に、呼び出し側が渡した代表点を足す。
 * 物理の駆動先は設定できないので、どの組からも外す（駆動先の値は物理の積分が決める。物理の適合は runPhysicsConformance が見る）。
 */
export function paramCases(specDoc, extra = []) {
  const driven = drivenParamIds(specDoc);
  const ps = specDoc.spec.parameters.filter((p) => !driven.has(p.id));
  const strip = (params) => Object.fromEntries(Object.entries(params).filter(([k]) => !driven.has(k)));
  const cases = [{ label: 'default', params: {} }];
  cases.push({ label: 'all-min', params: Object.fromEntries(ps.map((p) => [p.id, p.min])) });
  cases.push({ label: 'all-max', params: Object.fromEntries(ps.map((p) => [p.id, p.max])) });
  extra.forEach((params, i) => cases.push({ label: `extra${i}`, params: strip(params) }));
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

/** 参照実装の物理の積分記録（--steps <N> --sequence <ID>）。 */
export function referencePhysicsTrace(referencePath, specPath, steps, sequence) {
  const r = spawnSync(referencePath, [specPath, '--steps', String(steps), '--sequence', sequence], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`参照実装が失敗（終了コード ${r.status}）: ${r.stdout.slice(0, 300)}`);
  return JSON.parse(r.stdout);
}

/**
 * バックエンドで物理を積分し、参照実装と同じ形の記録にする。入力は固定入力列で `set_params` し（物理の駆動先でない入力パラメータだけ）、
 * `step` を呼び、`physics_state`・`physics_log` を読む。
 */
export function backendPhysicsTrace(specDoc, steps, sequence) {
  return backendPhysicsRun(specDoc, steps, sequence).trace;
}

/** backendPhysicsTrace と同じ手順で積分し、最後の `frame()` も返す。 */
export function backendPhysicsRun(specDoc, steps, sequence) {
  const be = createBackend();
  const l = be.load(specDoc, sampleAssets(specDoc));
  if (!l.ok) throw new Error(`バックエンド load 失敗: ${JSON.stringify(l.error)}`);
  const h = l.value;
  const s = specDoc.spec;
  const driven = new Set(s.physics.map((p) => p.target_param_id));
  const inputs = [...new Set(s.physics.map((p) => p.input_param_id))].filter((id) => !driven.has(id));
  const range = new Map(s.parameters.map((p) => [p.id, p]));
  const phys = s.physics.map((p) => ({ id: p.id, steps: [] }));
  for (let n = 0; n < steps; n++) {
    const params = {};
    for (const id of inputs) params[id] = physicsSequenceInput(sequence, n, range.get(id).min, range.get(id).max);
    if (inputs.length > 0) {
      const sp = be.set_params(h, params);
      if (!sp.ok) throw new Error(`バックエンド set_params 失敗: ${JSON.stringify(sp.error)}`);
    }
    const st = be.step(h, s.step_dt);
    if (!st.ok) throw new Error(`バックエンド step 失敗: ${JSON.stringify(st.error)}`);
    h.physics_state.forEach((e, i) => phys[i].steps.push({ acc: e.acceleration, input: e.input, pos: e.position, step: n, vel: e.velocity }));
  }
  const f = be.frame(h);
  if (!f.ok) throw new Error(`バックエンド frame 失敗: ${JSON.stringify(f.error)}`);
  // physics_log は最大 1024 件で古い順に落とす。seq は通し番号なので、落ちた件数と飽和の総数を適合側で扱える
  const log = h.physics_log;
  return {
    saturation_offset: log.length > 0 ? log[0].seq - 1 : 0,
    saturation_total: log.length > 0 ? log[log.length - 1].seq : 0,
    trace: {
      format: 'karakuri-physics-trace',
      physics: phys,
      saturations: h.physics_log.map((e) => ({ limit: e.limit, physics_id: e.physics_id, step: e.step })),
      sequence,
      spec_digest: h.spec_digest,
      step_count: steps,
      version: 1,
    },
    frame: f.value,
  };
}

/**
 * 参照実装の積分記録の最後のステップから、同じ時点のパラメータ値を作る（駆動先は最後の変位、駆動先でない入力は最後の入力列の値）。
 * これを `--params` で参照実装の frame に渡すと、物理の積分結果が frame() にどう現れるかを参照側でも作れる。
 */
export function paramsAfterPhysics(specDoc, trace, sequence) {
  const s = specDoc.spec;
  const driven = drivenParamIds(specDoc);
  const range = new Map(s.parameters.map((p) => [p.id, p]));
  const last = trace.step_count - 1;
  const params = {};
  for (const p of s.physics) {
    if (!driven.has(p.input_param_id)) params[p.input_param_id] = physicsSequenceInput(sequence, last, range.get(p.input_param_id).min, range.get(p.input_param_id).max);
  }
  trace.physics.forEach((pt, i) => {
    params[s.physics[i].target_param_id] = pt.steps[pt.steps.length - 1].pos;
  });
  return params;
}

/**
 * 物理の適合試験。前段ゲート → 規定の入力列 5 種 × 長さ 2 種（validation.physics_steps と、その十倍）を比べる。
 * `tamper`（試験用）は、バックエンド側の記録を比較前に書き換える関数 `(trace, caseInfo) => trace`。
 * 戻り値: `{ ok, stage: 'gate' | 'compare', gate, cases: [{label, steps, ok, failures}] }`
 */
export function runPhysicsConformance(specPath, { checker, reference, tamper = null } = {}) {
  const g = gate(specPath, checker);
  if (!g.ok) return { ok: false, stage: 'gate', gate: g, cases: [] };
  const specDoc = JSON.parse(readFileSync(specPath, 'utf8'));
  const base = specDoc.spec.validation.physics_steps;
  const dir = mkdtempSync(join(tmpdir(), 'karakuri-physics-conformance-'));
  const cases = [];
  for (const seq of PHYSICS_SEQUENCES) {
    for (const n of [base, base * 10]) {
      const r = referencePhysicsTrace(reference, specPath, n, seq);
      const run = backendPhysicsRun(specDoc, n, seq);
      const a = tamper ? tamper(structuredClone(run.trace), { label: seq, steps: n }) : run.trace;
      // 物理記録が保持する範囲（落ちた古い分を除く）だけを完全一致で比べ、飽和の総数は seq から別に照合する
      const c = comparePhysics(specDoc, a, { ...r, saturations: r.saturations.slice(run.saturation_offset) });
      const failures = [...c.failures];
      if (run.saturation_total !== r.saturations.length) {
        failures.push({ path: 'physics_trace.saturations_total', part_id: null, field: 'saturations_total', actual: run.saturation_total, reference: r.saturations.length });
      }
      cases.push({ label: seq, steps: n, ok: failures.length === 0, failures });
      // 積分の結果が frame() に現れること（駆動先の値を参照実装の frame に渡して比べる。step_count も同じ）
      const rf = referenceFrame(reference, specPath, paramsAfterPhysics(specDoc, r, seq), n, dir);
      const fc = compareFrames(specDoc, run.frame, rf);
      cases.push({ label: `frame:${seq}`, steps: n, ok: fc.ok, failures: fc.failures });
    }
  }
  return { ok: cases.every((c) => c.ok), stage: 'compare', gate: g, cases };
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
  // 物理のある仕様では、step() が駆動先の値を積分で動かすため、参照実装の frame（--step-count は物理を進めない）と比べられるのは step 0 だけ。
  // step > 0 の frame は runPhysicsConformance が、積分記録から作った駆動先の値で比べる。
  const frameSteps = specDoc.spec.physics.length > 0 ? steps.filter((n) => n === 0) : steps;
  for (const pc of paramCases(specDoc, extraParams)) {
    for (const n of frameSteps) {
      const r = referenceFrame(reference, specPath, pc.params, n, dir);
      let a = backendFrame(specDoc, pc.params, n);
      if (tamper) a = tamper(structuredClone(a), { label: pc.label, steps: n });
      const c = compareFrames(specDoc, a, r);
      cases.push({ label: pc.label, steps: n, ok: c.ok, failures: c.failures });
    }
  }
  return { ok: cases.every((c) => c.ok), stage: 'compare', gate: g, cases };
}

/** 参照実装の表情の値（--expression <ID>）。 */
export function referenceExpression(referencePath, specPath, id) {
  const r = spawnSync(referencePath, [specPath, '--expression', id], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`参照実装が失敗（終了コード ${r.status}）: ${r.stdout.slice(0, 300)}`);
  return JSON.parse(r.stdout);
}

/** 参照実装のモーションの値（--motion <ID> --motion-steps <N>）。 */
export function referenceMotion(referencePath, specPath, id, steps) {
  const r = spawnSync(referencePath, [specPath, '--motion', id, '--motion-steps', String(steps)], { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`参照実装が失敗（終了コード ${r.status}）: ${r.stdout.slice(0, 300)}`);
  return JSON.parse(r.stdout);
}

/** モーション ID ごとの比較ステップ数: 周期の 3 倍超（ループの境目を複数回またぐ）。 */
export function playbackSteps(motion) {
  return 3 * motion.duration_steps + 5;
}

/**
 * 表情・モーション再生の適合試験（ADR 0003 決定 2）。前段ゲート → 全表情・全モーションの値を参照実装と比べ、
 * さらに再生した値を `set_params` に渡して（範囲外・NaN・未知は原子的に拒否される）frame() が参照実装の frame と一致することも見る。
 * `tamper`（試験用）は、再生モジュールの出力を比較前に書き換える関数 `(record, caseInfo) => record`。
 * 戻り値: `{ ok, stage, gate, cases: [{label, steps, ok, failures}] }`
 */
export function runPlaybackConformance(specPath, { checker, reference, tamper = null } = {}) {
  const g = gate(specPath, checker);
  if (!g.ok) return { ok: false, stage: 'gate', gate: g, cases: [] };
  const specDoc = JSON.parse(readFileSync(specPath, 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'karakuri-playback-conformance-'));
  const cases = [];
  const push = (label, steps, c) => cases.push({ label, steps, ok: c.ok, failures: c.failures });
  const framesMatch = (params) => {
    const rf = referenceFrame(reference, specPath, params, 0, dir);
    return compareFrames(specDoc, backendFrame(specDoc, params, 0), rf);
  };
  for (const e of specDoc.spec.expressions) {
    const r = referenceExpression(reference, specPath, e.id);
    let a = expressionRecord(specDoc, e.id);
    if (tamper) a = tamper(structuredClone(a), { label: `expression:${e.id}`, steps: 0 });
    push(`expression:${e.id}`, 0, comparePlayback(specDoc, 'expression', a, r));
    push(`expression-frame:${e.id}`, 0, framesMatch(composeParams(specDoc, { expression: e.id }, 0)));
  }
  for (const m of specDoc.spec.motions) {
    const n = playbackSteps(m);
    const r = referenceMotion(reference, specPath, m.id, n);
    let a = motionTrace(specDoc, m.id, n);
    if (tamper) a = tamper(structuredClone(a), { label: `motion:${m.id}`, steps: n });
    push(`motion:${m.id}`, n, comparePlayback(specDoc, 'motion', a, r));
    // 先頭・先頭キー付近・周期の境目・周期の 2 倍の頭・最後のステップで、合成した値を set_params に渡した frame を比べる
    const picks = [...new Set([0, 1, m.duration_steps - 1, m.duration_steps, m.duration_steps + 1, 2 * m.duration_steps, n - 1])].filter((x) => x >= 0 && x < n);
    for (const k of picks) push(`motion-frame:${m.id}@${k}`, k, framesMatch(composeParams(specDoc, { motion: m.id }, k)));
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
  const phys = runPhysicsConformance(specPath, opt);
  for (const c of phys.cases) {
    console.log(`${c.ok ? '合格' : '不合格'}: 物理 入力列=${c.label} ステップ数=${c.steps}`);
    for (const f of c.failures) console.log(`  ${formatFailure(f)}`);
  }
  console.log(phys.ok ? `物理の適合試験 合格（${phys.cases.length} ケース）` : '物理の適合試験 不合格');
  const play = runPlaybackConformance(specPath, opt);
  for (const c of play.cases) {
    console.log(`${c.ok ? '合格' : '不合格'}: 再生 ${c.label} ステップ数=${c.steps}`);
    for (const f of c.failures) console.log(`  ${formatFailure(f)}`);
  }
  console.log(play.ok ? `再生の適合試験 合格（${play.cases.length} ケース）` : '再生の適合試験 不合格');
  return res.ok && phys.ok && play.ok ? 0 : 1;
}

function usage() {
  console.error('使い方: node run_conformance.mjs <spec.json> --checker <チェッカ> --reference <参照実装> [--params <JSON>]... [--steps 0,1,5]');
  return 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
