#!/usr/bin/env node
// 消費側ペイロード一致確認の CLI（ADR 0100 決定 2）。CI の検証ゲートと手元確認で使う。
// 使い方: node browser/check_attest_payload.mjs <bundle-dir>
//   bundle-dir/bundle.json と bundle-dir/bundle.json.attest.json を読み、ペイロードが束と
//   一致すれば終了コード 0、不一致・欠落・読めない場合は 1（PolicyError と同じ扱い）。
// 署名の検証はしない。forge-attest verify が Verified を返した後に重ねて実行する。
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { payloadMismatch } from './karakuri-attest-payload.mjs';

const dir = process.argv[2];
if (!dir || process.argv.length !== 3) {
  console.error('使い方: node browser/check_attest_payload.mjs <bundle-dir>');
  process.exit(2);
}
let manifest;
let attest;
try {
  manifest = JSON.parse(readFileSync(join(dir, 'bundle.json'), 'utf8'));
  attest = JSON.parse(readFileSync(join(dir, 'bundle.json.attest.json'), 'utf8'));
} catch (e) {
  console.error(`PolicyError: 束または証明を読めません（${e.code ?? e.message}）`);
  process.exit(1);
}
const mismatch = payloadMismatch(attest.payload, manifest);
if (mismatch) {
  console.error(`PolicyError: ペイロードと束の一致の確認に失敗しました: ${mismatch}`);
  process.exit(1);
}
console.log('ok: ペイロードと束が一致します（artifact_kind・spec_name・spec_digest・source・dependencies）');
