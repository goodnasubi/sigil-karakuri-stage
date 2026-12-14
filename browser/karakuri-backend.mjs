// Karakuri 段 2-3: ブラウザバックエンド境界（load・set_params・step・frame）と変形評価。
//
// 仕様の正本は docs/backend-boundary.md（型・契約・エラー・拒否ログ形式）と
// docs/spec-format.md、評価規則の共有先は sigil/karakuri/reference.sigil。
//
// 外部依存なしの素の ES module。ブラウザと Node.js の両方でそのまま読み込める。
// Node.js 固有 API（node: import、process、Buffer、require）は使わない。
// 失敗は閉じる: 扱えない入力は黙って近似・代替せず、理由付きの型付きエラーで拒否する。

// ---------------------------------------------------------------------------
// SHA-256（同期・自前実装。WebCrypto の非同期 API には依存しない）
// ---------------------------------------------------------------------------

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Uint8Array の SHA-256 を Uint8Array(32) で返す。 */
export function sha256Bytes(data) {
  const len = data.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  // ビット長（64 ビット big endian）。len は 2^32 バイト未満を想定するが上位も正しく書く。
  dv.setUint32(padded.length - 8, Math.floor(len / 0x20000000) >>> 0, false);
  dv.setUint32(padded.length - 4, (len << 3) >>> 0, false);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15];
      const b = w[i - 2];
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const odv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) odv.setUint32(i * 4, h[i], false);
  return out;
}

function toHex(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

/** Uint8Array の SHA-256 を 64 文字小文字 16 進で返す。 */
export function sha256Hex(data) {
  return toHex(sha256Bytes(data));
}

// ---------------------------------------------------------------------------
// UTF-8 と文字列の比較
// ---------------------------------------------------------------------------

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** 文字列を UTF-8 バイト列にする。孤立サロゲートは表現できないので null を返す。 */
export function utf8Encode(str) {
  if (LONE_SURROGATE.test(str)) return null;
  const out = [];
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return Uint8Array.from(out);
}

/** UTF-8 バイト辞書順の比較（a < b なら負、等しければ 0）。UTF-16 コード単位順とは異なりうる。 */
export function compareUtf8(a, b) {
  const ab = utf8Encode(a);
  const bb = utf8Encode(b);
  // part_id は load で孤立サロゲートを拒否済み。ここへ来る入力は常に符号化できる。
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i++) {
    if (ab[i] !== bb[i]) return ab[i] < bb[i] ? -1 : 1;
  }
  return ab.length === bb.length ? 0 : ab.length < bb.length ? -1 : 1;
}

// ---------------------------------------------------------------------------
// 正規 JSON（docs/spec-format.md §2。Sigil の json.stringify の出力に合わせる）
// ---------------------------------------------------------------------------

const POW5_CACHE = new Map();
function pow5(k) {
  let v = POW5_CACHE.get(k);
  if (v === undefined) {
    v = 5n ** BigInt(k);
    POW5_CACHE.set(k, v);
  }
  return v;
}

/**
 * Float の正規 JSON 表現。Sigil の json.stringify は binary64 の値を「厳密な 10 進展開」
 * （最短表現ではない。例: 0.016 → 0.01600000000000000033306690738754696212708950042724609375）で
 * 書き、整数部と小数部の間に `.` を置き、小数部の末尾 0 を落として最低 1 桁（`1.0`）を残す。
 * 指数表記は使わない。-0.0 は 0.0 に正規化する。有限値のみ受け付ける。
 */
export function canonicalFloat(x) {
  if (typeof x !== 'number' || !Number.isFinite(x)) throw new TypeError('有限の number が必要');
  if (x === 0) return '0.0';
  const dv = new DataView(new ArrayBuffer(8));
  dv.setFloat64(0, x, false);
  const hi = dv.getUint32(0, false);
  const lo = dv.getUint32(4, false);
  const negative = hi >>> 31 === 1;
  const exp = (hi >>> 20) & 0x7ff;
  const frac = (BigInt(hi & 0xfffff) << 32n) | BigInt(lo);
  let m;
  let e;
  if (exp === 0) {
    m = frac;
    e = -1074;
  } else {
    m = frac | (1n << 52n);
    e = exp - 1075;
  }
  const sign = negative ? '-' : '';
  if (e >= 0) return sign + (m << BigInt(e)).toString() + '.0';
  const k = -e;
  const digits = (m * pow5(k)).toString().padStart(k + 1, '0');
  const intPart = digits.slice(0, digits.length - k);
  const fracPart = digits.slice(digits.length - k).replace(/0+$/, '');
  return sign + intPart + '.' + (fracPart === '' ? '0' : fracPart);
}

/**
 * 文字列の正規 JSON 表現。Sigil の json.stringify は `"` と `\` を `\"` `\\` に、
 * U+0000〜U+001F を `\u00xx`（小文字 16 進。`\n` `\t` も `\u000a` `\u0009`）にし、
 * それ以外（U+007F、非 ASCII、`/` を含む）は UTF-8 のまま出す。
 */
export function canonicalString(s) {
  let out = '"';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 0x22) out += '\\"';
    else if (c === 0x5c) out += '\\\\';
    else if (c < 0x20) out += '\\u00' + c.toString(16).padStart(2, '0');
    else out += s[i];
  }
  return out + '"';
}

// ---------------------------------------------------------------------------
// 仕様スキーマ（docs/spec-format.md §3）。型検査・正規 JSON 化・複製を 1 回の走査で行う。
// ---------------------------------------------------------------------------

const T_STR = { t: 'str' };
const T_INT = { t: 'int' };
const T_BOOL = { t: 'bool' };
const T_FLOAT = { t: 'float' };
const obj = (fields, nullable = false) => ({ t: 'obj', fields, nullable });
const arr = (item) => ({ t: 'arr', item });
const vec2 = { t: 'tuple', items: [T_FLOAT, T_FLOAT] };
const tri = { t: 'tuple', items: [T_INT, T_INT, T_INT] };
const tolerance = obj({ abs: T_FLOAT, rel: T_FLOAT });

const SPEC_SCHEMA = obj({
  format: T_STR,
  spec: obj({
    name: T_STR,
    assets: arr(obj({ id: T_STR, sha256: T_STR })),
    parameters: arr(obj({ id: T_STR, type: T_STR, min: T_FLOAT, max: T_FLOAT, default: T_FLOAT, unit: T_STR })),
    input_mappings: arr(
      obj({
        id: T_STR,
        input_name: T_STR,
        input_min: T_FLOAT,
        input_max: T_FLOAT,
        target_param_id: T_STR,
        keys: arr(obj({ input: T_FLOAT, value: T_FLOAT })),
      }),
    ),
    meshes: arr(obj({ id: T_STR, vertices: arr(vec2), uvs: arr(vec2), triangles: arr(tri) })),
    deformers: arr(
      obj({
        id: T_STR,
        kind: T_STR,
        parent_id: T_STR,
        param_id: T_STR,
        transform_keys: arr(
          obj({ param: T_FLOAT, tx: T_FLOAT, ty: T_FLOAT, rot_deg: T_FLOAT, sx: T_FLOAT, sy: T_FLOAT, dz: T_FLOAT }),
        ),
        warp_grid: obj(
          {
            x_min: T_FLOAT,
            x_max: T_FLOAT,
            y_min: T_FLOAT,
            y_max: T_FLOAT,
            keys: arr(obj({ param: T_FLOAT, offsets: { t: 'tuple', items: [vec2, vec2, vec2, vec2] } })),
          },
          true,
        ),
      }),
    ),
    parts: arr(
      obj({
        id: T_STR,
        asset_id: T_STR,
        asset_hash: T_STR,
        mesh_id: T_STR,
        deformer_id: T_STR,
        draw_order: T_FLOAT,
        opacity: T_FLOAT,
      }),
    ),
    expressions: arr(obj({ id: T_STR, values: arr(obj({ param_id: T_STR, value: T_FLOAT })) })),
    motions: arr(
      obj({
        id: T_STR,
        loop: T_BOOL,
        duration_steps: T_INT,
        tracks: arr(obj({ param_id: T_STR, keys: arr(obj({ step: T_INT, value: T_FLOAT })) })),
      }),
    ),
    step_dt: T_FLOAT,
    physics: arr(
      obj({
        id: T_STR,
        model: T_STR,
        integrator: T_STR,
        dt: T_FLOAT,
        mass: T_FLOAT,
        stiffness: T_FLOAT,
        damping: T_FLOAT,
        input_param_id: T_STR,
        input_gain: T_FLOAT,
        target_param_id: T_STR,
        max_displacement: T_FLOAT,
        max_velocity: T_FLOAT,
        max_acceleration: T_FLOAT,
      }),
    ),
    invariants: obj({
      max_stretch_ratio: T_FLOAT,
      order_invariants: arr(obj({ front_part_id: T_STR, back_part_id: T_STR })),
    }),
    validation: obj({ grid_steps: T_INT, random_samples: T_INT, random_seed: T_INT, physics_steps: T_INT }),
    conformance: obj({
      reference_impl: obj({ name: T_STR, version: T_STR, digest: T_STR }),
      tolerances: obj({
        vertex_position: tolerance,
        parameter_value: tolerance,
        physics_output: tolerance,
        draw_order: tolerance,
      }),
    }),
  }),
  version: T_INT,
});

/** 走査中に見つかった入力不正。`kind` は LoadError の種別。 */
class Issue extends Error {
  constructor(kind, target, reason, expected = null, actual = null) {
    super(reason);
    this.kind = kind;
    this.target = target;
    this.reason = reason;
    this.expected = expected;
    this.actual = actual;
  }
}

function describe(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

function pathKind(path) {
  // conformance 節と step_dt の不正は InvalidConformance（ADR 0002 決定 4）
  return path === '$.spec.conformance' || path.startsWith('$.spec.conformance.') || path === '$.spec.step_dt'
    ? 'InvalidConformance'
    : 'InvalidSpec';
}

function utf8KeyCompare(a, b) {
  return compareUtf8(a, b);
}

/** 値を走査し、{ text: 正規 JSON, copy: 検査済み複製 } を返す。 */
function walk(value, schema, path) {
  switch (schema.t) {
    case 'str': {
      if (typeof value !== 'string') {
        throw new Issue(pathKind(path), path, `文字列が必要（実際: ${describe(value)}）: ${path}`, 'string', describe(value));
      }
      if (LONE_SURROGATE.test(value)) {
        throw new Issue(pathKind(path), path, `UTF-8 で表現できない孤立サロゲートを含む: ${path}`);
      }
      return { text: canonicalString(value), copy: value };
    }
    case 'bool': {
      if (typeof value !== 'boolean') {
        throw new Issue(pathKind(path), path, `真偽値が必要（実際: ${describe(value)}）: ${path}`, 'boolean', describe(value));
      }
      return { text: value ? 'true' : 'false', copy: value };
    }
    case 'int': {
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        throw new Issue(
          pathKind(path),
          path,
          `安全な整数が必要（|n| <= 2^53-1。範囲外の整数は JS の number では厳密に表現できないため拒否する）: ${path}`,
          'safe integer',
          typeof value === 'number' ? String(value) : describe(value),
        );
      }
      const n = value === 0 ? 0 : value;
      return { text: String(n), copy: n };
    }
    case 'float': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Issue(
          pathKind(path),
          path,
          `有限の数値が必要: ${path}`,
          'finite number',
          typeof value === 'number' ? String(value) : describe(value),
        );
      }
      const n = value === 0 ? 0 : value; // -0.0 → 0.0
      return { text: canonicalFloat(n), copy: n };
    }
    case 'arr': {
      if (!Array.isArray(value)) {
        throw new Issue(pathKind(path), path, `配列が必要（実際: ${describe(value)}）: ${path}`, 'array', describe(value));
      }
      const texts = [];
      const copy = [];
      for (let i = 0; i < value.length; i++) {
        const r = walk(value[i], schema.item, `${path}[${i}]`);
        texts.push(r.text);
        copy.push(r.copy);
      }
      return { text: '[' + texts.join(',') + ']', copy };
    }
    case 'tuple': {
      if (!Array.isArray(value) || value.length !== schema.items.length) {
        throw new Issue(
          pathKind(path),
          path,
          `長さ ${schema.items.length} の配列が必要: ${path}`,
          `array[${schema.items.length}]`,
          Array.isArray(value) ? `array[${value.length}]` : describe(value),
        );
      }
      const texts = [];
      const copy = [];
      for (let i = 0; i < value.length; i++) {
        const r = walk(value[i], schema.items[i], `${path}[${i}]`);
        texts.push(r.text);
        copy.push(r.copy);
      }
      return { text: '[' + texts.join(',') + ']', copy };
    }
    case 'obj': {
      if (value === null && schema.nullable) return { text: 'null', copy: null };
      if (!isPlainObject(value)) {
        throw new Issue(pathKind(path), path, `オブジェクトが必要（実際: ${describe(value)}）: ${path}`, 'object', describe(value));
      }
      const have = Object.keys(value);
      for (const k of have) {
        if (!Object.prototype.hasOwnProperty.call(schema.fields, k)) {
          throw new Issue(pathKind(`${path}.${k}`), `${path}.${k}`, `未知の欄（黙って無視しない）: ${path}.${k}`);
        }
      }
      const keys = Object.keys(schema.fields).sort(utf8KeyCompare);
      const parts = [];
      const copy = {};
      for (const k of keys) {
        if (!Object.prototype.hasOwnProperty.call(value, k)) {
          throw new Issue(pathKind(`${path}.${k}`), `${path}.${k}`, `必須欄がない: ${path}.${k}`);
        }
        const r = walk(value[k], schema.fields[k], `${path}.${k}`);
        parts.push(canonicalString(k) + ':' + r.text);
        copy[k] = r.copy;
      }
      return { text: '{' + parts.join(',') + '}', copy };
    }
    default:
      throw new Error('内部エラー: 未知のスキーマ型');
  }
}

/**
 * パース済みの仕様オブジェクト（format・spec・version を持つもの。digest 欄の有無は問わない）の
 * 正規 JSON の SHA-256（64 文字小文字 16 進）を返す。スキーマに合わない入力は Error を投げる。
 * 試験が仕様を作り直して再署名するための補助であり、境界の呼び出しではない。
 */
export function specDigest(spec) {
  return sha256Hex(utf8Encode(canonicalSpecJson(spec)));
}

/**
 * `digest` 欄を除いた正規 JSON テキスト（キー UTF-8 バイト辞書順・compact・Sigil と同じ数値表現）。
 * 素材ハッシュを差し替えた仕様を書き出し、`{"digest":"<specDigest>",` + 本文の先頭 `{` を除いたもの、で再署名するための補助（段 2-5 のプレビュー用）。
 * スキーマに合わない入力は Error を投げる。
 */
export function canonicalSpecJson(spec) {
  const body = { format: spec.format, spec: spec.spec, version: spec.version };
  return walk(body, SPEC_SCHEMA, '$').text;
}

// ---------------------------------------------------------------------------
// 仕様内部の意味検査（reference.sigil の validate_spec_for_eval と checker の静的検査に対応）
// ---------------------------------------------------------------------------

const HEX64 = /^[0-9a-f]{64}$/;

function dup(ids, label) {
  const seen = new Set();
  for (const id of ids) {
    if (id === '' || seen.has(id)) {
      return new Issue('InvalidSpec', id, `${label} ID が空または重複: ${JSON.stringify(id)}`);
    }
    seen.add(id);
  }
  return null;
}

function strictlyAscending(vals) {
  for (let i = 1; i < vals.length; i++) if (!(vals[i] > vals[i - 1])) return false;
  return true;
}

function sqDist(a, b) {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  return dx * dx + dy * dy;
}

/** conformance と step_dt の検査。違反があれば Issue を返す。 */
function checkConformance(s) {
  const bad = (target, reason, expected = null, actual = null) =>
    new Issue('InvalidConformance', target, reason, expected, actual);
  if (!(s.step_dt > 0)) {
    return bad('spec.step_dt', 'spec.step_dt は有限かつ 0.0 より大きい必要がある', '> 0', String(s.step_dt));
  }
  for (const p of s.physics) {
    if (p.dt !== s.step_dt) {
      return bad(p.id, `physics[].dt が spec.step_dt と一致しない: ${p.id}`, String(s.step_dt), String(p.dt));
    }
  }
  const ri = s.conformance.reference_impl;
  if (ri.name === '' || ri.version === '' || !HEX64.test(ri.digest)) {
    return bad('spec.conformance.reference_impl', 'conformance.reference_impl が不正（name・version は空不可、digest は 64 文字小文字 16 進）');
  }
  const tol = s.conformance.tolerances;
  for (const name of ['vertex_position', 'parameter_value', 'physics_output', 'draw_order']) {
    const t = tol[name];
    if (!(t.abs >= 0) || !(t.rel >= 0)) {
      return bad(`spec.conformance.tolerances.${name}`, `conformance.tolerances.${name} は有限かつ 0.0 以上である必要がある`, '>= 0', `abs=${t.abs}, rel=${t.rel}`);
    }
  }
  return null;
}

/** 内部参照・値域の検査。違反があれば Issue を返す。 */
function checkInternal(s) {
  const bad = (target, reason) => new Issue('InvalidSpec', target, reason);
  if (s.name === '') return bad('spec.name', 'spec.name が空');

  let r = dup(s.assets.map((a) => a.id), '素材') ||
    dup(s.parameters.map((p) => p.id), 'パラメータ') ||
    dup(s.input_mappings.map((m) => m.id), '入力写像') ||
    dup(s.meshes.map((m) => m.id), 'メッシュ') ||
    dup(s.deformers.map((d) => d.id), 'デフォーマ') ||
    dup(s.parts.map((p) => p.id), 'パーツ') ||
    dup(s.physics.map((p) => p.id), '物理') ||
    dup(s.expressions.map((e) => e.id), '表情') ||
    dup(s.motions.map((m) => m.id), 'モーション');
  if (r) return r;

  const assetById = new Map(s.assets.map((a) => [a.id, a]));
  const paramById = new Map(s.parameters.map((p) => [p.id, p]));
  const meshById = new Map(s.meshes.map((m) => [m.id, m]));
  const deformerById = new Map(s.deformers.map((d) => [d.id, d]));
  const partIds = new Set(s.parts.map((p) => p.id));

  for (const a of s.assets) {
    if (!HEX64.test(a.sha256)) return bad(a.id, `素材の sha256 が 64 文字小文字 16 進でない: ${a.id}`);
  }
  for (const p of s.parameters) {
    if (p.type !== 'Float' || p.min > p.max || p.default < p.min || p.default > p.max) {
      return bad(p.id, `パラメータ定義が不正（type は Float、min <= default <= max）: ${p.id}`);
    }
  }
  for (const m of s.input_mappings) {
    if (m.input_name === '') return bad(m.id, `入力写像の input_name が空: ${m.id}`);
    if (m.input_min > m.input_max) return bad(m.id, `入力写像の input_min > input_max: ${m.id}`);
    if (!paramById.has(m.target_param_id)) return bad(m.id, `入力写像が未知のパラメータを参照: ${m.id} -> ${m.target_param_id}`);
    if (m.keys.length < 2 || !strictlyAscending(m.keys.map((k) => k.input))) {
      return bad(m.id, `入力写像のキーは 2 点以上かつ input が狭義単調増加: ${m.id}`);
    }
    if (m.keys[0].input > m.input_min || m.keys[m.keys.length - 1].input < m.input_max) {
      return bad(m.id, `入力写像のキーが [input_min, input_max] を覆っていない: ${m.id}`);
    }
  }
  for (const m of s.meshes) {
    if (m.vertices.length < 3 || m.triangles.length < 1) return bad(m.id, `メッシュの頂点または三角形が不足: ${m.id}`);
    if (m.uvs.length !== m.vertices.length) return bad(m.id, `メッシュの uvs 数が vertices 数と一致しない: ${m.id}`);
    const vn = m.vertices.length;
    for (const t of m.triangles) {
      if (t.some((i) => i < 0 || i >= vn)) return bad(m.id, `三角形の頂点インデックスが範囲外: ${m.id}`);
      if (t[0] === t[1] || t[1] === t[2] || t[2] === t[0]) return bad(m.id, `三角形の頂点インデックスが重複: ${m.id}`);
      const [a, b, c] = t.map((i) => m.vertices[i]);
      if (sqDist(a, b) <= 0 || sqDist(b, c) <= 0 || sqDist(c, a) <= 0) {
        return bad(m.id, `基準姿勢で辺長 0 の退化三角形がある: ${m.id}`);
      }
    }
  }
  for (const d of s.deformers) {
    if (d.kind === 'transform') {
      if (d.warp_grid !== null) return bad(d.id, `変換デフォーマの warp_grid は null である必要がある: ${d.id}`);
      if (d.transform_keys.length < 2) return bad(d.id, `変換デフォーマは 2 点以上のキーが必要: ${d.id}`);
      if (!strictlyAscending(d.transform_keys.map((k) => k.param))) return bad(d.id, `変換デフォーマのキー点が昇順でない: ${d.id}`);
    } else if (d.kind === 'warp') {
      const g = d.warp_grid;
      if (g === null || !(g.x_min < g.x_max) || !(g.y_min < g.y_max)) return bad(d.id, `ワープデフォーマの格子範囲が不正: ${d.id}`);
      if (d.transform_keys.length !== 0) return bad(d.id, `ワープデフォーマの transform_keys は空である必要がある: ${d.id}`);
      if (g.keys.length < 2) return bad(d.id, `ワープデフォーマは 2 点以上のキーが必要: ${d.id}`);
      if (!strictlyAscending(g.keys.map((k) => k.param))) return bad(d.id, `ワープデフォーマのキー点が昇順でない: ${d.id}`);
    } else {
      return bad(d.id, `未対応のデフォーマ種別: ${d.id}`);
    }
    if (!paramById.has(d.param_id)) return bad(d.id, `デフォーマが未知のパラメータを参照: ${d.id} -> ${d.param_id}`);
    if (d.parent_id !== '' && !deformerById.has(d.parent_id)) return bad(d.id, `デフォーマが未知の親を参照: ${d.id} -> ${d.parent_id}`);
  }
  for (const d of s.deformers) {
    const visited = new Set([d.id]);
    let cur = d.parent_id;
    while (cur !== '') {
      if (visited.has(cur)) return bad(d.id, `デフォーマ木に循環がある: ${d.id}`);
      visited.add(cur);
      cur = deformerById.get(cur).parent_id;
    }
  }
  for (const p of s.parts) {
    if (!(p.opacity >= 0 && p.opacity <= 1)) return bad(p.id, `パーツの opacity が範囲外: ${p.id}`);
    const a = assetById.get(p.asset_id);
    if (a === undefined) return bad(p.id, `パーツが未知の素材を参照: ${p.id} -> ${p.asset_id}`);
    if (!HEX64.test(p.asset_hash) || a.sha256 !== p.asset_hash) return bad(p.id, `パーツの素材ハッシュが assets[].sha256 と一致しない: ${p.id}`);
    if (!meshById.has(p.mesh_id)) return bad(p.id, `パーツが未知のメッシュを参照: ${p.id} -> ${p.mesh_id}`);
    if (p.deformer_id !== '' && !deformerById.has(p.deformer_id)) return bad(p.id, `パーツが未知のデフォーマを参照: ${p.id} -> ${p.deformer_id}`);
  }
  for (const p of s.physics) {
    if (p.model !== 'damped_spring' || p.integrator !== 'semi_implicit_euler') return bad(p.id, `物理の model / integrator が未対応: ${p.id}`);
    if (!(p.mass > 0) || !(p.stiffness > 0) || !(p.damping > 0)) return bad(p.id, `物理の mass / stiffness / damping は正である必要がある: ${p.id}`);
    if (!(p.max_displacement > 0) || !(p.max_velocity > 0) || !(p.max_acceleration > 0)) return bad(p.id, `物理の max_* は正である必要がある: ${p.id}`);
    if (!paramById.has(p.input_param_id) || !paramById.has(p.target_param_id)) return bad(p.id, `物理が未知のパラメータを参照: ${p.id}`);
  }
  // 駆動先の規則（ADR 0003 決定 1。チェッカの静的検査 physics_targets と同じ規則。仕様の段階で実行時の範囲外を防ぐ）
  const drivenBy = new Map();
  for (const p of s.physics) {
    if (p.input_param_id === p.target_param_id) return bad(p.id, `物理の input_param_id と target_param_id が同じパラメータ: ${p.id}`);
    if (drivenBy.has(p.target_param_id)) {
      return bad(p.id, `駆動先パラメータが複数の物理で重複している: ${p.target_param_id}（${drivenBy.get(p.target_param_id)} と ${p.id}）`);
    }
    drivenBy.set(p.target_param_id, p.id);
    const tp = paramById.get(p.target_param_id);
    if (!(-p.max_displacement >= tp.min && p.max_displacement <= tp.max)) {
      return bad(p.id, `区間 [-max_displacement, max_displacement] が駆動先 ${tp.id} の宣言範囲 [min, max] の部分集合でない: ${p.id}`);
    }
  }
  // 入力写像（段 3-3。チェッカの静的検査 input_mapping_targets と同じ規則）: 駆動先が物理の駆動先でないこと
  for (const m of s.input_mappings) {
    if (drivenBy.has(m.target_param_id)) return bad(m.id, `入力写像が物理の駆動先のパラメータを駆動している: ${m.id} -> ${m.target_param_id}`);
  }
  // 表情・モーション（ADR 0003 決定 2。チェッカの静的検査 expressions・motions と同じ規則。再生は境界の外側が set_params に渡す）
  for (const e of s.expressions) {
    if (e.id === '') return bad('spec.expressions', '表情の ID が空');
    for (let i = 0; i < e.values.length; i++) {
      const v = e.values[i];
      if (i > 0 && !(compareUtf8(e.values[i - 1].param_id, v.param_id) < 0)) return bad(e.id, `表情の param_id が昇順でない、または重複している: ${e.id} / ${v.param_id}`);
      const pp = paramById.get(v.param_id);
      if (pp === undefined) return bad(e.id, `表情が未知の param_id を指す: ${e.id} -> ${v.param_id}`);
      if (v.value < pp.min || v.value > pp.max) return bad(e.id, `表情の値がパラメータの宣言範囲 [min, max] の外: ${e.id} / ${v.param_id}`);
      if (drivenBy.has(v.param_id)) return bad(e.id, `表情が物理の駆動先のパラメータを駆動している: ${e.id} -> ${v.param_id}`);
    }
  }
  for (const m of s.motions) {
    if (m.id === '') return bad('spec.motions', 'モーションの ID が空');
    if (m.duration_steps < 1) return bad(m.id, `duration_steps が 1 未満: ${m.id}`);
    const seen = new Set();
    for (const tr of m.tracks) {
      if (seen.has(tr.param_id)) return bad(m.id, `同じパラメータのトラックが複数ある: ${m.id} / ${tr.param_id}`);
      seen.add(tr.param_id);
      const pp = paramById.get(tr.param_id);
      if (pp === undefined) return bad(m.id, `モーションが未知の param_id を指す: ${m.id} -> ${tr.param_id}`);
      if (drivenBy.has(tr.param_id)) return bad(m.id, `モーションが物理の駆動先のパラメータを駆動している: ${m.id} -> ${tr.param_id}`);
      if (tr.keys.length < 2) return bad(m.id, `トラックのキーが 2 点未満: ${m.id} / ${tr.param_id}`);
      for (let i = 0; i < tr.keys.length; i++) {
        const k = tr.keys[i];
        if (k.step < 0 || k.step > m.duration_steps) return bad(m.id, `キーの step が 0 以上 duration_steps 以下でない: ${m.id} / ${tr.param_id}`);
        if (i > 0 && !(tr.keys[i - 1].step < k.step)) return bad(m.id, `キーの step が狭義単調増加でない: ${m.id} / ${tr.param_id}`);
        if (k.value < pp.min || k.value > pp.max) return bad(m.id, `キーの値がパラメータの宣言範囲 [min, max] の外: ${m.id} / ${tr.param_id}`);
      }
    }
  }
  if (!(s.invariants.max_stretch_ratio > 1)) return bad('spec.invariants.max_stretch_ratio', 'invariants.max_stretch_ratio は 1.0 より大きい必要がある');
  for (const o of s.invariants.order_invariants) {
    if (!partIds.has(o.front_part_id) || !partIds.has(o.back_part_id)) {
      return bad('spec.invariants.order_invariants', `重なり順不変条件が未知のパーツを参照: ${o.front_part_id} / ${o.back_part_id}`);
    }
  }
  const v = s.validation;
  if (v.grid_steps < 2 || v.random_samples < 1 || v.physics_steps < 1) {
    return bad('spec.validation', 'validation の値域が不正（grid_steps >= 2、random_samples >= 1、physics_steps >= 1）');
  }
  return null;
}

// ---------------------------------------------------------------------------
// 変形評価（reference.sigil / types.sigil の数学補助と同じ演算順）
// ---------------------------------------------------------------------------

function wrapDegToRad(deg) {
  if (!Number.isFinite(deg)) return NaN;
  let d = deg % 360; // IEEE 754 の厳密な剰余（Sigil の fmod_f と同じ）
  if (!Number.isFinite(d)) return NaN;
  if (d > 180) d = d - 360;
  if (d < -180) d = d + 360;
  const pi = 3.141592653589793;
  return (d * pi) / 180;
}

function sinDeg(deg) {
  const x = wrapDegToRad(deg);
  if (!Number.isFinite(x)) return NaN;
  const x2 = x * x;
  let term = x;
  let sum = x;
  for (let k = 1; k <= 9; k++) {
    const d1 = 2 * k;
    const d2 = 2 * k + 1;
    term = ((0 - term) * x2) / (d1 * d2);
    sum = sum + term;
  }
  return sum;
}

function cosDeg(deg) {
  const x = wrapDegToRad(deg);
  if (!Number.isFinite(x)) return NaN;
  const x2 = x * x;
  let term = 1;
  let sum = 1;
  for (let k = 1; k <= 9; k++) {
    const d1 = 2 * k - 1;
    const d2 = 2 * k;
    term = ((0 - term) * x2) / (d1 * d2);
    sum = sum + term;
  }
  return sum;
}

function lerp(a, b, t) {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(t)) return NaN;
  if (t <= 0) return a;
  if (t >= 1) return b;
  if ((a >= 0 && b >= 0) || (a <= 0 && b <= 0)) return a + (b - a) * t;
  return a * (1 - t) + b * t;
}

function segT(x, x0, x1) {
  if (!Number.isFinite(x) || !Number.isFinite(x0) || !Number.isFinite(x1)) return NaN;
  const denom = x1 - x0;
  const num = x - x0;
  if (Number.isFinite(denom) && Number.isFinite(num)) {
    if (denom === 0) return 0;
    return num / denom;
  }
  const sDenom = 0.5 * x1 - 0.5 * x0;
  if (!Number.isFinite(sDenom) || sDenom === 0) return NaN;
  return (0.5 * x - 0.5 * x0) / sDenom;
}

function clamp01(x) {
  if (!Number.isFinite(x)) return NaN;
  if (x < 0) return 0;
  if (x > 1) return 1;
  return x;
}

const TRANSFORM_FIELDS = ['tx', 'ty', 'rot_deg', 'sx', 'sy', 'dz'];

/** 変換キー列を p で区分線形補間する（範囲外は端のキーに固定）。 */
function evalTransformKey(keys, p) {
  if (!Number.isFinite(p)) return { tx: NaN, ty: NaN, rot_deg: NaN, sx: NaN, sy: NaN, dz: NaN };
  const n = keys.length;
  if (p <= keys[0].param) return keys[0];
  if (p >= keys[n - 1].param) return keys[n - 1];
  for (let i = 0; i + 1 < n; i++) {
    const k0 = keys[i];
    const k1 = keys[i + 1];
    if (p >= k0.param && p <= k1.param) {
      const t = segT(p, k0.param, k1.param);
      const out = {};
      for (const f of TRANSFORM_FIELDS) out[f] = lerp(k0[f], k1[f], t);
      return out;
    }
  }
  return keys[n - 1];
}

/** ワープキー列を p で補間する。offsets は [o00, o10, o01, o11]（各 [dx, dy]）。 */
function evalWarpKey(keys, p) {
  if (!Number.isFinite(p)) return [[NaN, NaN], [NaN, NaN], [NaN, NaN], [NaN, NaN]];
  const n = keys.length;
  if (p <= keys[0].param) return keys[0].offsets;
  if (p >= keys[n - 1].param) return keys[n - 1].offsets;
  for (let i = 0; i + 1 < n; i++) {
    const k0 = keys[i];
    const k1 = keys[i + 1];
    if (p >= k0.param && p <= k1.param) {
      const t = segT(p, k0.param, k1.param);
      return k0.offsets.map((o, j) => [lerp(o[0], k1.offsets[j][0], t), lerp(o[1], k1.offsets[j][1], t)]);
    }
  }
  return keys[n - 1].offsets;
}

// ---------------------------------------------------------------------------
// エラーと結果
// ---------------------------------------------------------------------------

function fail(type, kind, fields) {
  const error = {
    type,
    kind,
    target: null,
    expected: null,
    actual: null,
    reason: '',
    ...fields,
  };
  return Object.freeze({ ok: false, error: Object.freeze(error) });
}

function ok(value) {
  return Object.freeze({ ok: true, value });
}

const INVALID_HANDLE_REASON = 'ハンドルが未発行、または別のバックエンドが発行したものである';

function textOf(v) {
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v);
  return describe(v);
}

/** LoadError の actual 欄用: 文字列はそのまま（長すぎるものは切る）、それ以外は型名または数値。 */
function shown(v) {
  return typeof v === 'string' ? (v.length > 128 ? v.slice(0, 128) + '…' : v) : textOf(v);
}

const LOG_LIMIT = 1024;

// ---------------------------------------------------------------------------
// バックエンド
// ---------------------------------------------------------------------------

/**
 * 独立したバックエンドを作る。ハンドルは発行したバックエンドの内部表でのみ有効で、
 * 別のバックエンドが発行したハンドルは InvalidHandle で拒否される。
 * このモジュールの named export（load / set_params / step / frame）は既定のバックエンドである。
 */
export function createBackend() {
  /** @type {WeakMap<object, object>} */
  const states = new WeakMap();

  // ハンドルの原型。`constructor` を持たせない（ハンドルから発行手段へ到達できないようにする）。
  // 内部状態への登録はこのクロージャの中の createHandle だけが行う。
  const handleProto = Object.freeze(
    Object.create(null, {
      spec_digest: { get() { return stateOrThrow(this).digest; }, enumerable: true },
      step_count: { get() { return stateOrThrow(this).stepCount; }, enumerable: true },
      /** 読み取り専用の拒否ログ（古い順の凍結配列。取得のたびに新しい配列を返す）。 */
      rejection_log: { get() { return Object.freeze(stateOrThrow(this).log.slice()); }, enumerable: true },
      /** 読み取り専用の物理の現在の状態（宣言順の凍結配列。取得のたびに新しい配列を返す）。適合試験の比較に使う。 */
      physics_state: {
        get() {
          const st = stateOrThrow(this);
          return Object.freeze(
            st.spec.physics.map((p, i) =>
              Object.freeze({
                physics_id: p.id,
                input: st.phys[i].u,
                position: st.phys[i].x,
                velocity: st.phys[i].v,
                acceleration: st.phys[i].a,
              }),
            ),
          );
        },
        enumerable: true,
      },
      /** 読み取り専用の物理記録（飽和したステップの古い順の凍結配列。取得のたびに新しい配列を返す）。 */
      physics_log: { get() { return Object.freeze(stateOrThrow(this).physLog.slice()); }, enumerable: true },
    }),
  );

  function stateOrThrow(h) {
    const st = states.get(h);
    if (st === undefined) throw new TypeError('Karakuri のハンドルではない');
    return st;
  }

  function createHandle(state) {
    const h = Object.create(handleProto);
    states.set(h, state);
    return Object.freeze(h);
  }

  function stateOf(handle) {
    if (handle === null || typeof handle !== 'object') return undefined;
    return states.get(handle);
  }

  function load(spec, assets) {
    const issueResult = (i) =>
      fail('LoadError', i.kind, { target: i.target, expected: i.expected, actual: i.actual, reason: i.reason });
    try {
      if (!isPlainObject(spec)) {
        return fail('LoadError', 'InvalidSpec', { target: 'spec', expected: 'object', actual: describe(spec), reason: '仕様はパース済みオブジェクトである必要がある' });
      }
      if (spec.format !== 'karakuri-spec') {
        return fail('LoadError', 'UnsupportedFormat', { target: 'format', expected: 'karakuri-spec', actual: shown(spec.format), reason: `未対応の形式: ${shown(spec.format)}` });
      }
      if (spec.version !== 3) {
        return fail('LoadError', 'UnsupportedVersion', { target: 'version', expected: '3', actual: textOf(spec.version), reason: `未対応の版: ${textOf(spec.version)}（v1・v2 を含め黙って変換しない）` });
      }
      const declared = spec.digest;
      if (typeof declared !== 'string' || !HEX64.test(declared)) {
        return fail('LoadError', 'DigestMismatch', { target: 'digest', expected: '64 文字小文字 16 進', actual: shown(declared), reason: 'digest が欠落または形式不正' });
      }
      // digest 欄を除いたトップレベル（format・spec・version）を走査・正規化する。
      const body = { format: spec.format, spec: spec.spec, version: spec.version };
      for (const k of Object.keys(spec)) {
        if (k !== 'digest' && k !== 'format' && k !== 'spec' && k !== 'version') {
          return fail('LoadError', 'InvalidSpec', { target: k, reason: `未知のトップレベル欄（黙って無視しない）: ${k}` });
        }
      }
      const walked = walk(body, SPEC_SCHEMA, '$');
      const bytes = utf8Encode(walked.text);
      const actualDigest = sha256Hex(bytes);
      if (actualDigest !== declared) {
        return fail('LoadError', 'DigestMismatch', { target: 'digest', expected: declared, actual: actualDigest, reason: '正規 JSON の SHA-256 が digest と一致しない' });
      }
      const s = walked.copy.spec;
      let issue = checkConformance(s) || checkInternal(s);
      if (issue) return issueResult(issue);

      // 素材: 全パーツが参照する素材のバイト列を検査する。
      const lookup = assetLookup(assets);
      if (lookup === null) {
        return fail('LoadError', 'MissingAsset', { target: 'assets', expected: 'Map または plain object', actual: describe(assets), reason: '素材表が渡されていない' });
      }
      const assetById = new Map(s.assets.map((a) => [a.id, a]));
      const checked = new Set();
      for (const p of s.parts) {
        if (checked.has(p.asset_id)) continue;
        checked.add(p.asset_id);
        const blob = lookup(p.asset_id);
        if (blob === undefined) {
          return fail('LoadError', 'MissingAsset', { target: p.asset_id, expected: 'AssetBlob', actual: 'なし', reason: `パーツ ${p.id} が参照する素材のバイト列がない: ${p.asset_id}` });
        }
        const declaredSha = assetById.get(p.asset_id).sha256;
        const raw = blob !== null && typeof blob === 'object' ? blob.bytes : undefined;
        if (!(raw instanceof Uint8Array)) {
          return fail('LoadError', 'MissingAsset', { target: p.asset_id, expected: 'Uint8Array', actual: describe(raw), reason: `素材 ${p.asset_id} の bytes が Uint8Array でない` });
        }
        const computed = sha256Hex(raw);
        if (computed !== declaredSha) {
          return fail('LoadError', 'AssetHashMismatch', { target: p.asset_id, expected: declaredSha, actual: computed, reason: `素材バイト列の SHA-256 が仕様内 assets[].sha256 と一致しない: ${p.asset_id}` });
        }
        if (blob.sha256 !== computed) {
          return fail('LoadError', 'AssetHashMismatch', { target: p.asset_id, expected: shown(blob.sha256), actual: computed, reason: `素材バイト列の SHA-256 が AssetBlob.sha256 と一致しない: ${p.asset_id}` });
        }
      }

      // 検査済みの内部モデル（呼び出し側の spec・素材は以後参照しない）
      const paramIndex = new Map(s.parameters.map((p, i) => [p.id, i]));
      const deformerById = new Map(s.deformers.map((d) => [d.id, d]));
      const state = {
        digest: declared,
        spec: s,
        paramIndex,
        deformerById,
        meshById: new Map(s.meshes.map((m) => [m.id, m])),
        values: Float64Array.from(s.parameters.map((p) => p.default)),
        stepCount: 0,
        log: [],
        logSeq: 0,
        // 物理（ADR 0003 決定 1）: 宣言順の状態。位置・速度の初期値は 0.0、加速度は直近のステップの飽和後の値（初期 0.0）
        driven: new Map(s.physics.map((p, i) => [p.target_param_id, i])),
        physInput: s.physics.map((p) => paramIndex.get(p.input_param_id)),
        physTarget: s.physics.map((p) => paramIndex.get(p.target_param_id)),
        phys: s.physics.map(() => ({ x: 0, v: 0, a: 0, u: 0 })),
        physLog: [],
        physLogSeq: 0,
      };
      return ok(createHandle(state));
    } catch (e) {
      if (e instanceof Issue) return issueResult(e);
      throw e;
    }
  }

  function assetLookup(assets) {
    if (assets instanceof Map) return (id) => (assets.has(id) ? assets.get(id) : undefined);
    if (isPlainObject(assets)) return (id) => (Object.prototype.hasOwnProperty.call(assets, id) ? assets[id] : undefined);
    return null;
  }

  function set_params(handle, params) {
    const st = stateOf(handle);
    if (st === undefined) return fail('ParamError', 'InvalidHandle', { reason: INVALID_HANDLE_REASON });
    let entries;
    if (params instanceof Map) entries = [...params.entries()];
    else if (isPlainObject(params)) entries = Object.keys(params).map((k) => [k, params[k]]);
    else {
      return fail('ParamError', 'InvalidArgument', { target: 'params', expected: 'Map<ParamId, Float>', actual: describe(params), reason: 'params は Map または plain object である必要がある' });
    }
    const violations = [];
    const accepted = [];
    for (const [rawKey, value] of entries) {
      const id = typeof rawKey === 'string' ? rawKey : String(rawKey);
      const idx = typeof rawKey === 'string' ? st.paramIndex.get(rawKey) : undefined;
      const text = textOf(value);
      if (idx === undefined) {
        violations.push({ param_id: id, kind: 'unknown', value: typeof value === 'number' ? value : null, value_text: text, min: null, max: null });
        continue;
      }
      const decl = st.spec.parameters[idx];
      if (st.driven.has(id)) {
        // 物理が駆動するパラメータは、他の駆動（set_params）と排他。値の良し悪しに依らず部分適用せず拒否する。
        violations.push({ param_id: id, kind: 'physics_driven', value: typeof value === 'number' ? value : null, value_text: text, min: decl.min, max: decl.max });
      } else if (typeof value !== 'number') {
        violations.push({ param_id: id, kind: 'invalid_type', value: null, value_text: text, min: decl.min, max: decl.max });
      } else if (!Number.isFinite(value)) {
        violations.push({ param_id: id, kind: 'non_finite', value, value_text: text, min: decl.min, max: decl.max });
      } else if (value < decl.min || value > decl.max) {
        violations.push({ param_id: id, kind: 'out_of_range', value, value_text: text, min: decl.min, max: decl.max });
      } else {
        accepted.push([idx, value]);
      }
    }
    if (violations.length > 0) {
      st.logSeq += 1;
      st.log.push(
        Object.freeze({
          seq: st.logSeq,
          op: 'set_params',
          outcome: 'rejected',
          step_count: st.stepCount,
          violations: Object.freeze(violations.map((v) => Object.freeze(v))),
        }),
      );
      if (st.log.length > LOG_LIMIT) st.log.shift();
      return fail('ParamError', 'ParamViolations', {
        target: violations[0].param_id,
        reason: `パラメータ ${violations.length} 件が不正なため、部分適用せず拒否した`,
        violations: Object.freeze(violations.map((v) => Object.freeze({ ...v }))),
      });
    }
    for (const [idx, value] of accepted) st.values[idx] = value;
    return ok(undefined);
  }

  function step(handle, dt) {
    const st = stateOf(handle);
    if (st === undefined) return fail('StepError', 'InvalidHandle', { reason: INVALID_HANDLE_REASON });
    const expected = st.spec.step_dt;
    if (typeof dt !== 'number' || !Number.isFinite(dt) || dt !== expected) {
      return fail('StepError', 'InvalidDeltaTime', {
        target: 'dt',
        expected,
        actual: dt,
        reason: `dt は有限かつ spec.step_dt（${expected}）と厳密一致する必要がある（実際: ${textOf(dt)}）`,
      });
    }
    if (st.stepCount >= Number.MAX_SAFE_INTEGER) {
      return fail('StepError', 'NonFiniteState', { target: 'step_count', reason: 'step_count が安全な整数の上限に達した' });
    }
    // 物理の積分（ADR 0003 決定 1）。入力 u は、このステップの開始時点のパラメータ値の写しから読む。
    // 1 つでも非有限なら、状態・パラメータ値・物理記録・step_count のどれも変えずに失敗を閉じる。
    const n = st.stepCount; // 積分ステップ番号（0 始まり。チェッカの step・参照実装の step と同じ）
    const next = [];
    const sats = [];
    for (let i = 0; i < st.spec.physics.length; i += 1) {
      const p = st.spec.physics[i];
      const cur = st.phys[i];
      const u = st.values[st.physInput[i]];
      const aRaw = ((0 - p.stiffness) * cur.x - p.damping * cur.v + p.input_gain * u) / p.mass;
      if (!Number.isFinite(aRaw)) return nonFiniteState(p.id, '物理の加速度が非有限（オーバーフロー/NaN）');
      let a = aRaw;
      if (aRaw > p.max_acceleration) { a = p.max_acceleration; sats.push([i, 'max_acceleration', aRaw, p.max_acceleration]); }
      if (aRaw < -p.max_acceleration) { a = -p.max_acceleration; sats.push([i, 'max_acceleration', aRaw, p.max_acceleration]); }
      const vRaw = cur.v + p.dt * a;
      if (!Number.isFinite(vRaw)) return nonFiniteState(p.id, '物理の速度が非有限（オーバーフロー/NaN）');
      let v = vRaw;
      if (vRaw > p.max_velocity) { v = p.max_velocity; sats.push([i, 'max_velocity', vRaw, p.max_velocity]); }
      if (vRaw < -p.max_velocity) { v = -p.max_velocity; sats.push([i, 'max_velocity', vRaw, p.max_velocity]); }
      const xRaw = cur.x + p.dt * v;
      if (!Number.isFinite(xRaw)) return nonFiniteState(p.id, '物理の変位が非有限（オーバーフロー/NaN）');
      let x = xRaw;
      if (xRaw > p.max_displacement) { x = p.max_displacement; sats.push([i, 'max_displacement', xRaw, p.max_displacement]); }
      if (xRaw < -p.max_displacement) { x = -p.max_displacement; sats.push([i, 'max_displacement', xRaw, p.max_displacement]); }
      next.push({ x, v, a, u });
    }
    for (let i = 0; i < next.length; i += 1) {
      st.phys[i] = { x: nz(next[i].x), v: nz(next[i].v), a: nz(next[i].a), u: next[i].u };
      st.values[st.physTarget[i]] = next[i].x;
    }
    for (const [i, limit, raw, bound] of sats) {
      st.physLogSeq += 1;
      st.physLog.push(
        Object.freeze({ seq: st.physLogSeq, step: n, physics_id: st.spec.physics[i].id, limit, raw, bound }),
      );
      if (st.physLog.length > LOG_LIMIT) st.physLog.shift();
    }
    st.stepCount += 1;
    return ok(undefined);
  }

  function nonFiniteState(physicsId, detail) {
    return fail('StepError', 'NonFiniteState', { target: physicsId, reason: `${detail}: ${physicsId}` });
  }

  function paramValue(st, id) {
    return st.values[st.paramIndex.get(id)];
  }

  function applyChain(st, deformerId, pt) {
    let x = pt[0];
    let y = pt[1];
    let cur = deformerId;
    while (cur !== '') {
      const d = st.deformerById.get(cur);
      const pval = paramValue(st, d.param_id);
      if (d.kind === 'transform') {
        const tk = evalTransformKey(d.transform_keys, pval);
        const sxx = x * tk.sx;
        const syy = y * tk.sy;
        const c = cosDeg(tk.rot_deg);
        const sn = sinDeg(tk.rot_deg);
        const rx = sxx * c - syy * sn + tk.tx;
        const ry = sxx * sn + syy * c + tk.ty;
        x = rx;
        y = ry;
      } else {
        const g = d.warp_grid;
        const o = evalWarpKey(g.keys, pval);
        const u = clamp01(segT(x, g.x_min, g.x_max));
        const v = clamp01(segT(y, g.y_min, g.y_max));
        const w00 = (1 - u) * (1 - v);
        const w10 = u * (1 - v);
        const w01 = (1 - u) * v;
        const w11 = u * v;
        const dx = w00 * o[0][0] + w10 * o[1][0] + w01 * o[2][0] + w11 * o[3][0];
        const dy = w00 * o[0][1] + w10 * o[1][1] + w01 * o[2][1] + w11 * o[3][1];
        x = x + dx;
        y = y + dy;
      }
      cur = d.parent_id;
    }
    return [x, y];
  }

  function effectiveDrawOrder(st, part) {
    let order = part.draw_order;
    let cur = part.deformer_id;
    while (cur !== '') {
      const d = st.deformerById.get(cur);
      if (d.kind === 'transform') {
        order = order + evalTransformKey(d.transform_keys, paramValue(st, d.param_id)).dz;
      }
      cur = d.parent_id;
    }
    return order;
  }

  const nz = (x) => (x === 0 ? 0 : x); // -0.0 → 0.0（正規 JSON と同じ）

  function frame(handle) {
    const st = stateOf(handle);
    if (st === undefined) return fail('FrameError', 'InvalidHandle', { reason: INVALID_HANDLE_REASON });
    const nonFinite = (partId, detail) =>
      fail('FrameError', 'NonFiniteOutput', { target: partId, part_id: partId, detail, reason: `${detail}: ${partId}` });
    const items = [];
    for (const part of st.spec.parts) {
      const eff = effectiveDrawOrder(st, part);
      if (!Number.isFinite(eff)) return nonFinite(part.id, '実効描画順が非有限（オーバーフロー/NaN）');
      if (!Number.isFinite(part.opacity)) return nonFinite(part.id, 'パーツ不透明度が非有限');
      const mesh = st.meshById.get(part.mesh_id);
      const vertices = [];
      for (const v of mesh.vertices) {
        const nv = applyChain(st, part.deformer_id, v);
        if (!Number.isFinite(nv[0]) || !Number.isFinite(nv[1])) return nonFinite(part.id, '変形後の頂点座標が非有限（オーバーフロー/NaN）');
        vertices.push([nz(nv[0]), nz(nv[1])]);
      }
      for (const u of mesh.uvs) {
        if (!Number.isFinite(u[0]) || !Number.isFinite(u[1])) return nonFinite(part.id, 'UV 座標が非有限');
      }
      items.push({
        base: part.draw_order,
        cmd: {
          part_id: part.id,
          asset_id: part.asset_id,
          asset_sha256: part.asset_hash,
          draw_order: nz(eff),
          opacity: nz(part.opacity),
          vertices,
          uvs: mesh.uvs.map((u) => [nz(u[0]), nz(u[1])]),
          triangles: mesh.triangles.map((t) => [t[0], t[1], t[2]]),
        },
      });
    }
    // 全順序: ① effective_draw_order ② 基準 draw_order ③ part_id の UTF-8 バイト辞書順
    items.sort((a, b) => {
      if (a.cmd.draw_order !== b.cmd.draw_order) return a.cmd.draw_order < b.cmd.draw_order ? -1 : 1;
      if (a.base !== b.base) return a.base < b.base ? -1 : 1;
      return compareUtf8(a.cmd.part_id, b.cmd.part_id);
    });
    return ok({ spec_digest: st.digest, step_count: st.stepCount, commands: items.map((i) => i.cmd) });
  }

  return Object.freeze({ load, set_params, step, frame });
}

const defaultBackend = createBackend();

export const load = defaultBackend.load;
export const set_params = defaultBackend.set_params;
export const step = defaultBackend.step;
export const frame = defaultBackend.frame;
