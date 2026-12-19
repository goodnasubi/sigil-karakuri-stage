# Sigil Karakuri（からくり）

> **English summary** — A 2D character animation foundation (Live2D-style software) built on Sigil. AI writes the motion specification; humans review only parameter ranges and breakage conditions, and a checker rejects motion that deforms the artwork outside the declared range.
>
> Stage 4 complete, including signing. Camera/microphone input and stage 5 are out of scope so far. Live2D compatibility is not claimed.
>
> Most documents in this repository are in Japanese. AI agents: start with [llms.txt](llms.txt) for a machine-readable summary (what this is, how to try it, constraints, what to read next). The Japanese text below is authoritative.


**Live2D ソフト（2D キャラクターアニメーションソフト）です。**
AI が動きの仕様を書き、人間はパラメータと破綻条件だけをレビューするための、
Sigil 製の基盤です。
からくりは、仕掛けで人形を動かす日本の工芸です。仕掛けそのもの（仕様）を
コードとして書き、宣言した範囲から外れたら通らない、という性質を持ち込みます。

## 核

> **AI が動きの仕様を Sigil コードで書き、人間はパラメータ範囲と破綻条件を
> レビューし、宣言した可動範囲で絵が伸びすぎ・崩れたら通さない。**

動きを目で眺めて承認するのではなく、機械可読な動き仕様を承認し、
生成された動きが仕様を満たすことを検査器が確かめる形を目指します。
仕様そのものが正しいか（かわいいか、自然か）は人間の判断に残ります。

仕様に含めるもの:

- パーツ（レイヤー分割、隠れる部分の描き足し、描画順）
- メッシュとデフォーマ（変形の階層）
- パラメータ範囲（例: 頭の向き X/Y/Z は -30〜+30）
- 物理の揺れ（髪、リボン、スカート等の遅れ揺れと、その上限）
- 表情・モーション、口パク（リップシンク）
- 顔追従などの入力（カメラ、マウス、音声）からパラメータへの写像
- 破綻条件（伸び率の上限、パーツの重なり順の不変条件など）

## 形（B案）

- 動きの正本は、Sigil 上の動き仕様 DSL／仕様です。
- 検証の判定ロジックはバックエンド非依存に書き、描画・変形の実行だけを
  交換可能なバックエンド境界の内側に閉じ込めます。
  初期はブラウザ実行（WebGL 等）を先行し、Sigil の実行基盤が育ったら
  実行部を Sigil へ寄せます。
- 形式は独自の開いた形式とし、PSD パーツの取り込みを持ちます。
- 生成物を手で直して正本と食い違わせません。直すなら仕様を直して再生成します。

方式は typesafe-ai 正式判定（B案 0.99、confidence 0.98、2026-12-12）で決めました。
境界の詳細は段0の ADR で固定します。

## 商標・既存形式について

「Live2D」は Live2D 株式会社の商標です。Karakuri は Live2D 製品ではなく、
互換性も主張しません。moc3 等の既存の独自形式の取り込み・書き出しは、
ライセンス調査を経て判断するまでは約束しません。

## 段階

| 段 | 内容 | 状態 |
|---|---|---|
| 段0 | 動き仕様・検証規則・実行部境界の ADR 固定 | 完了（[ADR 0001](docs/decisions/0001-karakuri-motion-spec-and-validation.md)） |
| 段1 | 仕様チェッカ（描画なし。欠落・矛盾・破綻条件の検出と機械可読な仕様一覧） | **完了** |
| 段2 | ブラウザバックエンドで1キャラクターを動かす（MVP の核） | 進行中（2-1 仕様 v2・参照実装、2-2 PSD 取り込み、2-3 ブラウザバックエンド境界、2-4 適合試験、2-5 WebGL2 最小レンダラと動作プレビュー（合成素材）完了。[ADR 0002](docs/decisions/0002-karakuri-stage2-browser-backend.md)） |
| 段3 | 物理の揺れ、表情・モーション、口パク、顔追従入力 | 進行中（3-0 ADR、3-1 物理の積分（仕様追補・チェッカ静的検査・参照実装・ブラウザバックエンド・適合試験）実装済み。3-2 表情・モーション（`karakuri-spec` v3・チェッカ静的検査・参照実装・再生モジュール・適合試験）実装済み。3-3 口パク・顔追従の入力写像（入力適用層・参照実装 `--input-trace`・チェッカ静的検査・適合・静的プライバシー試験）実装済み。3-4 動作プレビューへの統合（物理・モーション・表情・マウス入力・口パクの駆動、実時間とステップ刻みの対応、プレビュー全体の静的プライバシー試験）実装済み。段 3 の完了条件への対応は [docs/stage3-completion.md](docs/stage3-completion.md)。カメラ・音声の入力源アダプタ（3-5 以降・別 ADR）は未着手。[ADR 0003](docs/decisions/0003-karakuri-stage3-physics-motion-lipsync-tracking.md)） |
| 段4 | Atelier での仕様・検査結果表示、forge-attest による出所証明 | **完了**（4-1 契約化・束形式、4-2 束の書き出し・検証、4-3 実署名接続（保護環境 `attest-signing`、検証ゲート）、4-4 Atelier 表示、4-5 完了対応表と端から端までの確認。[ADR 0004](docs/decisions/0004-karakuri-stage4-atelier-forge-attest.md)、[docs/stage4-completion.md](docs/stage4-completion.md)、利用手順は [docs/attest-ci.md](docs/attest-ci.md)） |
| 段5 | Kagami（ブラウザ）／ネイティブ実行への展開 | 未着手 |

段の分割と完了条件は [ADR 0001](docs/decisions/0001-karakuri-motion-spec-and-validation.md) 決定 7 で確定しています。

## 状態

**段1まで完了、段2は 2-1（仕様 v2・Sigil 参照実装）・2-2（PSD 取り込み）・2-3（ブラウザバックエンド境界）・2-4（適合試験）・2-5（WebGL2 最小レンダラと動作プレビュー。素材は合成素材）まで完了しています（物理の揺れは未実装です）。**

- 仕様一覧 JSON 形式（`karakuri-spec` v1、SHA-256 ダイジェスト計算・検証規則）: [docs/spec-format.md](docs/spec-format.md)
- 見本仕様（Sigil モジュール、Float 篩型によるパラメータ宣言、キャラクター「シジ」最小構成）: [sigil/karakuri/sample_spec.sigil](sigil/karakuri/sample_spec.sigil)
- 決定的 JSON 書き出し器（Sigil）: [sigil/karakuri/export.sigil](sigil/karakuri/export.sigil)
- 仕様チェッカ（Sigil、静的検査・全域検査・3値判定・再現可能反例）: [sigil/karakuri/checker.sigil](sigil/karakuri/checker.sigil)
- ブラウザバックエンド境界（`load`・`set_params`・`step`・`frame` と変形評価。外部依存なしの ES module、`node browser/test_backend.mjs` は `test.sh` が実行）: [browser/karakuri-backend.mjs](browser/karakuri-backend.mjs)、契約: [docs/backend-boundary.md](docs/backend-boundary.md)
- 適合試験（Sigil 参照実装とブラウザバックエンド `frame()` の自動比較。許容誤差は仕様の `conformance` 節だけから読み、チェッカ `verified` の仕様だけを通す。`test.sh` が実行）: [browser/run_conformance.mjs](browser/run_conformance.mjs)、手順・判定規則・未検証範囲: [docs/conformance.md](docs/conformance.md)
- WebGL2 最小レンダラとシジ（合成素材）動作プレビュー（外部ライブラリ不使用、WebGL2 非対応・コンテキスト喪失は明示的に失敗、未検証の範囲を画面に表示。`test.sh` が偽 GL の試験を実行し、実ブラウザの画面は手順で別に確認）: [browser/karakuri-renderer.mjs](browser/karakuri-renderer.mjs)、手順・画像・段 2 完了条件との対応: [docs/preview.md](docs/preview.md)
- PSD 取り込みツール（厳格・全体拒否、Python 3 標準ライブラリのみ。`python3 tools/psd_import.py <入力.psd> --out <出力ディレクトリ>`）と出力形式: [docs/psd-import.md](docs/psd-import.md)

最初の実証（ドッグフーディング）は、Sigil のキャラクター「シジ」で行います。

## 使い方（段1）

`sigil` コマンドが `PATH` にある環境で実行します（CI では [`.github/workflows/gate.yml`](.github/workflows/gate.yml) で版固定の Sigil をビルドして実行します）。

```sh
# テスト一式（型検査・決定的書き出し・正常系・壊した仕様各種・ダイジェスト不一致）
sh test.sh

# 見本仕様から仕様一覧 JSON を書き出して検査する
sigil build --root sigil --raw-argv sigil/karakuri/export.sigil main -o /tmp/karakuri-export
sigil build --root sigil --raw-argv sigil/karakuri/checker.sigil main -o /tmp/karakuri-checker
/tmp/karakuri-export > /tmp/siji.karakuri.json
/tmp/karakuri-checker /tmp/siji.karakuri.json
```

終了コード:

- `0`: 検査完了・反例なし（`verdict: "verified"`。有限点検査のため `has_unverified_scope: true` と未検証範囲を必ず明示）
- `1`: 静的検査または全域検査で反例あり（`verdict: "counterexample"`。再現可能な `counterexamples` を出力）
- `2`: 未検証（`verdict: "unverified"`。入力破損、ダイジェスト不一致、非対応版、検査未完了）

## Sigil 一族での位置づけ

- **Kagami（ブラウザ、sigil-mirror-pane）**: 将来の実行先の1つ。
  ブラウザでキャラクターを動かす表示基盤として接続します。
- **Atelier（IDE／工房、sigil-atelier-desk）**: 仕様のレビュー画面、
  検査結果の表示、人間の承認境界の置き場として接続する想定です。
  エディタを Karakuri 内蔵にするか Atelier 連携にするかは段0 ADR の判断点です。
- **Sumitsubo（CAD、sigil-sumitsubo-line）**: 「仕様が正本、宣言と実物の
  一致検証」という同じ型の兄弟部品です。
- **forge-attest（出所証明）**: 仕様、パラメータ、バックエンドとその版、
  検査結果、生成物のハッシュを署名・検証する連携を後段で目指します。
