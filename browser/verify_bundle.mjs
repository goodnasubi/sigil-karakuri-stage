// Karakuri 段 4-2: 束の検証 CLI。使い方: node browser/verify_bundle.mjs <束のディレクトリ>
// 標準出力に {"ok":true} または {"ok":false,"reason":<理由の語>,"detail":<説明>}。終了コード 0=受理、1=拒否、2=使い方の誤り。
import { verifyBundle } from './karakuri-bundle.mjs';

const dir = process.argv[2];
if (process.argv.length !== 3 || !dir) {
  console.error('使い方: node verify_bundle.mjs <束のディレクトリ>');
  process.exit(2);
}
const r = verifyBundle(dir);
console.log(JSON.stringify(r));
process.exit(r.ok ? 0 : 1);
