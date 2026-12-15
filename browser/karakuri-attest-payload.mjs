// Karakuri 段 4-3: 消費側のペイロード一致確認（sigil ADR 0100 決定 2・4、ADR 0004 決定 5 追記）。
// forge-attest verify が Verified でも、別の束・別の種別の正規の証明を添えた束は検証を通り得るため、
// 証明ペイロードが束 bundle.json の中身と一致することを消費側が確かめる。1 つでも合わなければ
// PolicyError と同じ扱い（warn でも遮断）。署名そのものの検証はしない（forge-attest の仕事）。
export const ATTEST_KIND = 'karakuri-bundle';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameKeys = (o, keys) => {
  const a = Object.keys(o).sort();
  const b = [...keys].sort();
  return a.length === b.length && a.every((k, i) => k === b[i]);
};

/** ADR 0100 決定 4 の dependencies（束の中身から作る期待値）。source が空の束では null（署名しない）。 */
export function expectedDependencies(manifest) {
  if (!isObj(manifest) || !isObj(manifest.source) || !isObj(manifest.generator)) return null;
  const src = manifest.source;
  const g = manifest.generator;
  if (typeof src.repo !== 'string' || src.repo === '' || typeof src.commit !== 'string' || src.commit === '') return null;
  if (!isObj(g.exporter) || !isObj(g.checker)) return null;
  return [
    { name: 'karakuri-exporter', source: src.repo, pin: src.commit, sha256: g.exporter.sha256 },
    { name: 'karakuri-checker', source: src.repo, pin: src.commit, sha256: g.checker.sha256 },
    { name: 'karakuri-spec', source: 'karakuri-bundle/spec.json', pin: `spec-v${g.spec_version}`, sha256: manifest.spec_digest },
  ];
}

function depsMatch(actual, manifest) {
  const exp = expectedDependencies(manifest);
  if (!exp || !Array.isArray(actual) || actual.length !== exp.length) return false;
  const key = (d) => (isObj(d) && typeof d.name === 'string' ? d.name : '');
  const sorted = [...actual].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const want = [...exp].sort((a, b) => (a.name < b.name ? -1 : 1));
  return want.every((w, i) => isObj(sorted[i]) && sameKeys(sorted[i], ['name', 'source', 'pin', 'sha256'])
    && ['name', 'source', 'pin', 'sha256'].every((k) => sorted[i][k] === w[k]));
}

/**
 * ペイロードと束の一致を確認する。合わない項目の説明を返し、一致すれば null。
 * artifact_sha256 は forge-attest verify が成果物バイト列と照合済みのため、ここでは見ない
 * （呼び出し側が verify の対象が今の bundle.json であることを保証する）。
 */
export function payloadMismatch(payload, manifest) {
  if (!isObj(payload)) return 'ペイロードがありません';
  if (!isObj(manifest) || !isObj(manifest.source)) return '束のマニフェストが読めません';
  if (payload.artifact_kind !== ATTEST_KIND) return `artifact_kind が ${ATTEST_KIND} ではありません`;
  if (payload.artifact_name !== manifest.spec_name) return 'artifact_name が束の spec_name と一致しません';
  if (payload.artifact_version !== manifest.spec_digest) return 'artifact_version が束の spec_digest と一致しません';
  if (manifest.source.repo === '' || manifest.source.commit === '') return '束の source が空です（署名されない束）';
  if (payload.source_repo !== manifest.source.repo || payload.source_commit !== manifest.source.commit) {
    return 'source_repo・source_commit が束の source と一致しません';
  }
  if (!depsMatch(payload.dependencies, manifest)) return 'dependencies が ADR 0100 決定 4 の一覧と一致しません';
  return null;
}

/** Verified の結果コードにペイロード一致確認を重ねる。不一致は PolicyError に落とす（warn でも遮断）。 */
export function applyPayloadCheck(code, payload, manifest) {
  if (code !== 'Verified') return { code, mismatch: null };
  const mismatch = payloadMismatch(payload, manifest);
  return mismatch ? { code: 'PolicyError', mismatch } : { code, mismatch: null };
}
