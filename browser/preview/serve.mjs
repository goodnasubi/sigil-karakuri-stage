// Karakuri 段 2-5: プレビュー配信（node:http のみ。127.0.0.1 に限る）。
// 使い方: node browser/preview/serve.mjs <データディレクトリ（build_preview_data.mjs の出力）> [--port N]
// preview/ 配下、browser/ 直下の karakuri-*.mjs（バックエンド・レンダラ）、データディレクトリ（/data/）だけを配信する。それ以外は 404。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, extname, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };

export function startServer({ dataDir, port = 0 }) {
  const data = resolve(dataDir);
  const browserDir = resolve(here, '..');
  // 配信元は 3 つだけ: /data/（データディレクトリ）、/karakuri-*.mjs（browser/ 直下のバックエンド・レンダラ）、それ以外は preview/
  const locate = (p) => {
    if (p.startsWith('/data/')) return { dir: data, rel: p.slice('/data/'.length) };
    if (/^\/karakuri-[a-z-]+\.mjs$/.test(p)) return { dir: browserDir, rel: p.slice(1) };
    return { dir: here, rel: p === '/' ? 'index.html' : p.slice(1) };
  };
  const server = createServer(async (req, res) => {
    try {
      const p = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      const { dir, rel } = locate(p);
      const abs = resolve(dir, normalize(rel));
      const type = TYPES[extname(abs)];
      if (!abs.startsWith(dir + sep) || !type) {
        res.writeHead(404).end('not found');
        return;
      }
      const body = await readFile(abs);
      res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body);
    } catch {
      res.writeHead(404).end('not found');
    }
  });
  return new Promise((ok) => server.listen(port, '127.0.0.1', () => ok({ server, port: server.address().port })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const a = process.argv.slice(2);
  const dataDir = a[0];
  const pi = a.indexOf('--port');
  if (!dataDir) {
    console.error('使い方: node browser/preview/serve.mjs <データディレクトリ> [--port N]');
    process.exit(2);
  }
  const { port } = await startServer({ dataDir, port: pi >= 0 ? Number(a[pi + 1]) : 8765 });
  console.log(`http://127.0.0.1:${port}/`);
}
