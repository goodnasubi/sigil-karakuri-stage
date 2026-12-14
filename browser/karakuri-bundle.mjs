// Karakuri 段 4-2: 連携束 karakuri-bundle v1 の検証（docs/spec-format.md §6.4 の結び付け 1〜5）。
// 束のディレクトリを読み取り専用で検査する。外部ネットワーク・書き込みはしない。
// 戻り値: { ok: true } または { ok: false, reason: <§6.4 の理由の語>, detail: <人が読む説明> }
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { specDigest } from './karakuri-backend.mjs';

// §6.3 の入力サイズ上限（バイト）
export const SIZE_LIMITS = Object.freeze({ 'bundle.json': 65536, 'check-result.json': 1048576, 'spec.json': 16777216 });
// §6.1: 束を成す 3 ファイルと、任意の証明ファイル（検証の対象外）
const BUNDLE_FILES = ['bundle.json', 'check-result.json', 'spec.json'];
const OPTIONAL_FILE = 'bundle.json.attest.json';
const ROLES = { 'check-result.json': 'check_result', 'spec.json': 'spec' };
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;

class Reject extends Error {
  constructor(reason, detail) {
    super(`${reason}: ${detail}`);
    this.reason = reason;
    this.detail = detail;
  }
}
const reject = (reason, detail) => {
  throw new Reject(reason, detail);
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const sameKeys = (o, keys) => {
  const a = Object.keys(o).sort();
  const b = [...keys].sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
};

function parseJson(buf, what) {
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    return reject('MissingField', `${what} が JSON として読めない`);
  }
}

function pathIsUnsafe(p) {
  return p.startsWith('/') || p.includes('\\') || /^[A-Za-z]:/.test(p) || p.split('/').some((seg) => seg === '..') || p.includes('/');
}

export function verifyBundle(dir) {
  try {
    check(dir);
    return { ok: true };
  } catch (e) {
    if (e instanceof Reject) return { ok: false, reason: e.reason, detail: e.detail };
    throw e;
  }
}

function check(dir) {
  // §6.1: 余剰ファイル・非通常ファイル（リンクなど）を拒否する。証明ファイルだけは任意で、中身は見ない
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return reject('MissingField', `束のディレクトリを読めない: ${dir}`);
  }
  for (const n of names) {
    if (n === OPTIONAL_FILE) continue;
    if (!BUNDLE_FILES.includes(n)) reject('ExtraFile', `余剰のファイル: ${n}`);
    if (!lstatSync(join(dir, n)).isFile()) reject('PathEscape', `通常のファイルでない: ${n}`);
  }
  for (const n of BUNDLE_FILES) if (!names.includes(n)) reject('MissingField', `束のファイルが無い: ${n}`);

  // 結び付け 5: 読む前にサイズ上限（§6.3）
  for (const n of BUNDLE_FILES) {
    const size = lstatSync(join(dir, n)).size;
    if (size > SIZE_LIMITS[n]) reject('SizeLimitExceeded', `${n} が上限 ${SIZE_LIMITS[n]} バイトを超える（${size}）`);
  }

  // マニフェスト（結び付け 4: 既知の形式・版・必須欄）
  const manifest = parseJson(readFileSync(join(dir, 'bundle.json')), 'bundle.json');
  if (!isObj(manifest)) reject('MissingField', 'bundle.json がオブジェクトでない');
  if (manifest.format !== 'karakuri-bundle' || manifest.version !== 1) {
    reject('UnknownFormat', `未知の形式・版: ${JSON.stringify(manifest.format)} v${JSON.stringify(manifest.version)}`);
  }
  if (!sameKeys(manifest, ['files', 'format', 'generator', 'source', 'spec_digest', 'spec_name', 'version'])) {
    reject('MissingField', 'マニフェストの欄の集合が §6.2 と一致しない');
  }
  if (typeof manifest.spec_digest !== 'string' || typeof manifest.spec_name !== 'string') reject('MissingField', 'spec_digest・spec_name が文字列でない');
  const g = manifest.generator;
  if (!isObj(g) || !sameKeys(g, ['checker', 'exporter', 'reference_impl', 'spec_version'])) reject('MissingField', 'generator の欄が §6.2 と一致しない');
  for (const t of ['exporter', 'checker']) {
    if (!isObj(g[t]) || !sameKeys(g[t], ['id', 'sha256']) || typeof g[t].id !== 'string' || g[t].id === '' || !HEX64.test(g[t].sha256 ?? '')) {
      reject('MissingField', `generator.${t} は id（空でない文字列）と sha256（64 桁 16 進）だけ`);
    }
  }
  if (typeof g.reference_impl !== 'string' || g.reference_impl === '' || !Number.isInteger(g.spec_version)) reject('MissingField', 'generator.reference_impl・spec_version の型が不正');
  if (g.spec_version !== 3) reject('UnknownFormat', `generator.spec_version が現行の仕様の版 3 でない: ${g.spec_version}`);
  const src = manifest.source;
  if (!isObj(src) || !sameKeys(src, ['commit', 'repo']) || typeof src.commit !== 'string' || typeof src.repo !== 'string') reject('MissingField', 'source は repo・commit の 2 欄だけ');
  const srcEmpty = src.repo === '' && src.commit === '';
  if (!srcEmpty && !(src.repo !== '' && HEX40.test(src.commit))) reject('MissingField', 'source は両方空、または repo が空でなく commit が 40 桁 16 進');

  // files: path の安全性を先に（§6.4 PathEscape）、次にちょうど 2 要素の集合（MissingField）
  if (!Array.isArray(manifest.files)) reject('MissingField', 'files が配列でない');
  for (const f of manifest.files) {
    if (isObj(f) && typeof f.path === 'string' && pathIsUnsafe(f.path)) reject('PathEscape', `files の path が束の外・絶対パスを指す: ${f.path}`);
  }
  const want = ['check-result.json', 'spec.json'];
  if (manifest.files.length !== 2) reject('MissingField', 'files はちょうど 2 要素');
  manifest.files.forEach((f, i) => {
    if (!isObj(f) || !sameKeys(f, ['bytes', 'path', 'role', 'sha256'])) reject('MissingField', `files[${i}] の欄が §6.2 と一致しない`);
    if (f.path !== want[i] || f.role !== ROLES[want[i]]) reject('MissingField', `files[${i}] は path ${want[i]}・role ${ROLES[want[i]]} のはず（重複・欠落・入れ替え）`);
    if (!HEX64.test(f.sha256) || !Number.isInteger(f.bytes) || f.bytes < 0) reject('MissingField', `files[${i}] の sha256・bytes の型が不正`);
  });

  // 結び付け 1: 実測の SHA-256・バイト数
  const bytesOf = {};
  for (const f of manifest.files) {
    const buf = readFileSync(join(dir, f.path));
    bytesOf[f.path] = buf;
    if (buf.length !== f.bytes || sha256(buf) !== f.sha256) reject('BundleDigestMismatch', `${f.path} の実測がマニフェストと一致しない`);
  }

  // 検査結果の形式・版（結び付け 4）
  const res = parseJson(bytesOf['check-result.json'], 'check-result.json');
  if (!isObj(res) || res.format !== 'karakuri-check-result' || res.version !== 1) reject('UnknownFormat', 'check-result.json が karakuri-check-result v1 でない');
  // §6.4 末尾: unverified（仕様との結び付けが取れない結果）は束にできない。読み手でも閉じる
  if (res.verdict !== 'verified' && res.verdict !== 'counterexample') {
    reject('UnknownFormat', `検査結果の verdict が束にできる値（verified・counterexample）でない: ${JSON.stringify(res.verdict)}`);
  }
  // 仕様の形式・版、結び付け 2: digest の再計算
  const spec = parseJson(bytesOf['spec.json'], 'spec.json');
  if (!isObj(spec) || spec.format !== 'karakuri-spec' || spec.version !== 3) reject('UnknownFormat', 'spec.json が karakuri-spec v3 でない');
  let recomputed;
  try {
    recomputed = specDigest(spec);
  } catch (e) {
    return reject('SpecDigestMismatch', `仕様のダイジェストを再計算できない: ${e.reason ?? e.message}`);
  }
  if (spec.digest !== recomputed) reject('SpecDigestMismatch', 'spec.json の digest が再計算値と一致しない');
  // 結び付け 3: 検査結果・仕様・マニフェストの spec_digest
  if (res.spec_digest !== spec.digest || manifest.spec_digest !== spec.digest) reject('SpecDigestMismatch', 'check-result.json・spec.json・bundle.json の spec_digest が一致しない');
  // 仕様名も三者一致（マニフェストの表示名だけを差し替えた束を通さない）
  const specName = isObj(spec.spec) ? spec.spec.name : undefined;
  if (typeof specName !== 'string' || manifest.spec_name !== specName || res.spec_name !== specName) {
    reject('SpecDigestMismatch', 'bundle.json・spec.json・check-result.json の仕様名（spec_name）が一致しない');
  }
}
