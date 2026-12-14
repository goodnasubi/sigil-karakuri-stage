// 試験用の偽 WebGL2 キャンバス（呼び出しを記録するだけ。描画はしない）。段 2-5 の試験が共有する。
export function makeFakeCanvas({ webgl2 = true, contextLost = false, width = 400, height = 400, shaderOk = true, linkOk = true } = {}) {
  const calls = [];
  const listeners = new Map();
  const state = { lost: contextLost };
  const gl = new Proxy(
    {
      isContextLost: () => state.lost,
      getShaderParameter: () => shaderOk,
      getProgramParameter: () => linkOk,
      getShaderInfoLog: () => '',
      getProgramInfoLog: () => '',
      getAttribLocation: (_p, name) => (name === 'a_pos' ? 0 : 1),
      getUniformLocation: (_p, name) => ({ uniform: name }),
      createShader: () => ({ shader: true }),
      createProgram: () => ({ program: true }),
      createTexture: () => ({ tex: calls.length }),
      createBuffer: () => ({ buf: true }),
    },
    {
      get(target, prop) {
        if (prop in target) {
          return (...args) => {
            calls.push([prop, ...args]);
            return target[prop](...args);
          };
        }
        if (typeof prop === 'string' && /^[A-Z][A-Z0-9_]*$/.test(prop)) return prop; // GL 定数は名前の文字列
        return (...args) => {
          calls.push([prop, ...args]);
        };
      },
    },
  );
  const requested = [];
  const canvas = {
    width,
    height,
    getContext(type, options) {
      requested.push(type);
      return type === 'webgl2' && webgl2 ? gl : null;
    },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
  };
  return {
    canvas,
    calls,
    requested,
    listenerCount: () => listeners.size,
    loseContext() {
      state.lost = true;
      const fn = listeners.get('webglcontextlost');
      if (fn) fn({ preventDefault() {} });
    },
  };
}
