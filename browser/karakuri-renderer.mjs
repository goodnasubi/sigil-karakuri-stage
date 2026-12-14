// Karakuri 段 2-5: WebGL2 最小レンダラ（ADR 0002 決定 1）。外部ライブラリに依存しない素の ES module。
//
// 入力は `FrameDrawList`（境界 `frame()` の出力）と素材（`{ asset_id: { bytes, sha256 } }`）だけ。
//   頂点シェーダー: 頂点座標のビューポート変換（拡縮と平行移動）のみ。デフォーマの計算は境界の内側で終わっている。
//   フラグメントシェーダー: テクスチャのサンプリング × パーツ不透明度 + 通常アルファ合成（SRC_ALPHA, ONE_MINUS_SRC_ALPHA）のみ。
//   描画順: `commands` の列のまま。深度バッファ・並べ替えは使わない。
//   座標系: モデル座標は y 上向き・UV は左下原点（OpenGL の慣例）。画像は decode が上下反転して渡すので、画像の上端が v = 1 になる。
// 失敗は閉じる: WebGL2 を取得できない・コンテキストを失った場合は「WebGL2未対応（描画不可）」などで明示的に失敗し、
// Canvas2D 等へ黙ってフォールバックしない。扱えない入力（未知の素材・ハッシュ不一致・非有限・範囲外の三角形）も描かずに拒否する。
import { sha256Hex } from './karakuri-backend.mjs';

export const WEBGL2_UNAVAILABLE_MESSAGE = 'WebGL2未対応（描画不可）';

export const VERTEX_SHADER_SOURCE = `#version 300 es
in vec2 a_pos;
in vec2 a_uv;
uniform vec4 u_view; // xy: 拡縮、zw: 平行移動（モデル座標 → クリップ座標）
out vec2 v_uv;
void main() {
  v_uv = a_uv;
  gl_Position = vec4(a_pos * u_view.xy + u_view.zw, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision mediump float;
uniform sampler2D u_tex;
uniform float u_opacity;
in vec2 v_uv;
out vec4 o_color;
void main() {
  vec4 c = texture(u_tex, v_uv);
  o_color = vec4(c.rgb, c.a * u_opacity);
}
`;

const fail = (kind, reason, fields = {}) => Object.freeze({ ok: false, error: Object.freeze({ type: 'RendererError', kind, reason, ...fields }) });
const ok = (value) => Object.freeze({ ok: true, value });

/**
 * 既定の画像復号（ブラウザ）。PNG のバイト列を、アルファを乗算せず・色空間変換なしで、上下反転したビットマップへ復号する。
 * 上下反転はここで済ませる: ImageBitmap の取り込みでは `UNPACK_FLIP_Y_WEBGL` が効かない（WebGL の仕様）ため。
 * 反転後は画像の最上行が v = 1、最下行が v = 0 になり、モデル座標の y 上向き・UV 左下原点と合う。
 */
export function defaultDecode(bytes) {
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }), { premultiplyAlpha: 'none', colorSpaceConversion: 'none', imageOrientation: 'flipY' });
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * レンダラを作る。戻り値は Promise<{ ok: true, value: Renderer } | { ok: false, error }>。
 * canvas: `getContext('webgl2', options)` を持つもの。assets: `{ asset_id: { bytes: Uint8Array, sha256 } }`。
 * options.decode: 画像復号関数（既定は `createImageBitmap`。試験で差し替える）。
 */
export async function createRenderer(canvas, assets, options = {}) {
  const decode = options.decode ?? defaultDecode;
  let gl = null;
  try {
    gl = canvas.getContext('webgl2', { alpha: false, antialias: true, depth: false, stencil: false, preserveDrawingBuffer: true });
  } catch {
    gl = null;
  }
  if (!gl) return fail('WebGL2Unavailable', WEBGL2_UNAVAILABLE_MESSAGE);
  if (typeof gl.isContextLost === 'function' && gl.isContextLost()) return fail('ContextLost', 'WebGL2 コンテキストが失われている（描画不可）');

  let lost = false;
  const onLost = (e) => {
    lost = true;
    if (e && typeof e.preventDefault === 'function') e.preventDefault();
  };
  if (typeof canvas.addEventListener === 'function') canvas.addEventListener('webglcontextlost', onLost);

  // 作成の途中で失敗したときに、ここまでに作った GL 資源とイベントリスナを解放する（段 3-4。段 2-5 引き継ぎ指摘）
  const made = { shaders: [], program: null, textures: [] };
  const release = (failure) => {
    if (typeof canvas.removeEventListener === 'function') canvas.removeEventListener('webglcontextlost', onLost);
    for (const t of made.textures) gl.deleteTexture(t);
    if (made.program !== null) gl.deleteProgram(made.program);
    for (const sh of made.shaders) gl.deleteShader(sh);
    return failure;
  };
  const compile = (type, source) => {
    const sh = gl.createShader(type);
    made.shaders.push(sh);
    gl.shaderSource(sh, source);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return { error: gl.getShaderInfoLog(sh) || 'compile failed' };
    return { shader: sh };
  };
  const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
  const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
  if (vs.error || fs.error) return release(fail('ShaderError', `シェーダーのコンパイルに失敗: ${vs.error ?? fs.error}`));
  const program = gl.createProgram();
  made.program = program;
  gl.attachShader(program, vs.shader);
  gl.attachShader(program, fs.shader);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return release(fail('ShaderError', `プログラムのリンクに失敗: ${gl.getProgramInfoLog(program) || ''}`));
  const loc = {
    pos: gl.getAttribLocation(program, 'a_pos'),
    uv: gl.getAttribLocation(program, 'a_uv'),
    view: gl.getUniformLocation(program, 'u_view'),
    tex: gl.getUniformLocation(program, 'u_tex'),
    opacity: gl.getUniformLocation(program, 'u_opacity'),
  };

  // 素材: バイト列の SHA-256 が宣言と一致することを確かめ、復号してテクスチャにする
  const textures = new Map();
  const declared = new Map();
  for (const id of Object.keys(assets ?? {}).sort()) {
    const a = assets[id];
    if (!a || !(a.bytes instanceof Uint8Array) || typeof a.sha256 !== 'string') return release(fail('AssetError', `素材 ${id} の形式が不正（{ bytes: Uint8Array, sha256: string } が必要）`, { asset_id: id }));
    if (sha256Hex(a.bytes) !== a.sha256) return release(fail('AssetError', `素材 ${id} のバイト列の SHA-256 が宣言と一致しない`, { asset_id: id }));
    let image;
    try {
      image = await decode(a.bytes);
    } catch (e) {
      return release(fail('AssetError', `素材 ${id} を画像として復号できない: ${e && e.message ? e.message : e}`, { asset_id: id }));
    }
    const tex = gl.createTexture();
    made.textures.push(tex);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); // 反転は decode 側の責務
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    textures.set(id, tex);
    declared.set(id, a.sha256);
  }

  const vbo = gl.createBuffer();
  const ibo = gl.createBuffer();
  let disposed = false;

  /** FrameDrawList の検査。描画前にすべて確かめ、1 件でも不正なら何も描かない。 */
  function validate(frame) {
    if (frame === null || typeof frame !== 'object' || !Array.isArray(frame.commands)) return fail('InvalidFrame', 'FrameDrawList ではない（commands 配列が無い）');
    for (const [i, c] of frame.commands.entries()) {
      const at = `commands[${i}]`;
      if (c === null || typeof c !== 'object') return fail('InvalidFrame', `${at} がオブジェクトでない`, { index: i });
      if (!textures.has(c.asset_id)) return fail('InvalidFrame', `${at} の素材 ${String(c.asset_id)} が渡されていない`, { index: i, part_id: c.part_id });
      if (declared.get(c.asset_id) !== c.asset_sha256) return fail('InvalidFrame', `${at} の asset_sha256 が素材の宣言と一致しない`, { index: i, part_id: c.part_id });
      if (!isNum(c.opacity) || c.opacity < 0 || c.opacity > 1) return fail('InvalidFrame', `${at} の opacity が 0〜1 の有限数でない`, { index: i, part_id: c.part_id });
      if (!Array.isArray(c.vertices) || !Array.isArray(c.uvs) || c.vertices.length !== c.uvs.length || c.vertices.length < 3 || c.vertices.length > 65535) {
        return fail('InvalidFrame', `${at} の vertices・uvs の形が不正（同数で 3〜65535 点）`, { index: i, part_id: c.part_id });
      }
      for (const arr of [c.vertices, c.uvs]) {
        for (const p of arr) {
          if (!Array.isArray(p) || p.length !== 2 || !isNum(p[0]) || !isNum(p[1])) return fail('InvalidFrame', `${at} の頂点または UV が有限な 2 要素でない`, { index: i, part_id: c.part_id });
        }
      }
      if (!Array.isArray(c.triangles) || c.triangles.length === 0) return fail('InvalidFrame', `${at} の triangles が空`, { index: i, part_id: c.part_id });
      for (const t of c.triangles) {
        if (!Array.isArray(t) || t.length !== 3 || !t.every((k) => Number.isInteger(k) && k >= 0 && k < c.vertices.length)) {
          return fail('InvalidFrame', `${at} の三角形の頂点インデックスが範囲外`, { index: i, part_id: c.part_id });
        }
      }
    }
    return null;
  }

  const renderer = {
    /**
     * 1 フレームを描く。view: { cx, cy, scale }（モデル座標の中心と、モデル 1 単位あたりのピクセル数）。
     * clearColor: [r, g, b, a]（0〜1）。成功は ok(undefined)、失敗は何も描かずに型付きエラー。
     */
    draw(frame, view = {}, clearColor = [0.94, 0.94, 0.96, 1]) {
      if (disposed) return fail('Disposed', 'レンダラは破棄済み');
      if (lost || (typeof gl.isContextLost === 'function' && gl.isContextLost())) return fail('ContextLost', 'WebGL2 コンテキストが失われた（描画不可）');
      const bad = validate(frame);
      if (bad) return bad;
      const w = canvas.width;
      const h = canvas.height;
      const scale = view.scale ?? Math.min(w, h) / 300;
      const cx = view.cx ?? 0;
      const cy = view.cy ?? 0;
      if (![scale, cx, cy, w, h].every(isNum) || scale <= 0 || w <= 0 || h <= 0) return fail('InvalidView', 'view（cx・cy・scale）またはキャンバスの大きさが不正');
      const sx = (2 * scale) / w;
      const sy = (2 * scale) / h;

      gl.viewport(0, 0, w, h);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.clearColor(clearColor[0], clearColor[1], clearColor[2], clearColor[3]);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      gl.uniform4f(loc.view, sx, sy, -cx * sx, -cy * sy);
      gl.uniform1i(loc.tex, 0);
      gl.activeTexture(gl.TEXTURE0);
      for (const c of frame.commands) {
        const n = c.vertices.length;
        const data = new Float32Array(n * 4);
        for (let k = 0; k < n; k++) {
          data[k * 4] = c.vertices[k][0];
          data[k * 4 + 1] = c.vertices[k][1];
          data[k * 4 + 2] = c.uvs[k][0];
          data[k * 4 + 3] = c.uvs[k][1];
        }
        const idx = new Uint16Array(c.triangles.length * 3);
        c.triangles.forEach((t, k) => idx.set(t, k * 3));
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(loc.pos);
        gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, 16, 0);
        gl.enableVertexAttribArray(loc.uv);
        gl.vertexAttribPointer(loc.uv, 2, gl.FLOAT, false, 16, 8);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW);
        gl.bindTexture(gl.TEXTURE_2D, textures.get(c.asset_id));
        gl.uniform1f(loc.opacity, c.opacity);
        gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
      }
      return ok(undefined);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (typeof canvas.removeEventListener === 'function') canvas.removeEventListener('webglcontextlost', onLost);
      for (const t of textures.values()) gl.deleteTexture(t);
      gl.deleteBuffer(vbo);
      gl.deleteBuffer(ibo);
      gl.deleteProgram(program);
      for (const sh of made.shaders) gl.deleteShader(sh);
    },
  };
  return ok(Object.freeze(renderer));
}
