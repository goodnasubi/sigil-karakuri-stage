# 連携束の出所証明（forge-attest）と CI（段 4-3）

ADR 0004 決定 4・5 に基づく。Karakuri は署名・検証を実装しない（署名・検証は [sigil-forge-attest](https://github.com/goodnasubi/sigil-forge-attest) の `sign` / `verify`、仕様は sigil 本体の ADR 0076・0100）。本リポジトリが持つのは、(1) 署名を付ける CI（`.github/workflows/bundle-attest.yml`）、(2) 検証結果の扱い（決定 5 の表）の模擬試験、(3) PR ジョブに署名鍵が渡らないことの静的確認、(4) 消費側ペイロード一致確認（`browser/karakuri-attest-payload.mjs`）、(5) 公開の信頼束・失効一覧（`config/attest/`）である。

## 1. 状態（2026-12-16、所有者承認で実署名を導入）

| 項目 | 状態 |
|---|---|
| 署名 CI（`.github/workflows/bundle-attest.yml`） | 導入済み。`push`（main）／`release` のみ起動し、PR では動かない。鍵を受け取るのは `sign` ジョブだけ（テスト合格後、保護環境 `attest-signing`） |
| 保護環境 `attest-signing` | 用意済み。デプロイ可能ブランチは `main` とリリースタグ `v*` のみ。署名鍵（ci-build）と policy-sign 鍵はこの環境の secrets にだけ置く（値はリポジトリ・ログに出さない） |
| 信頼束・失効一覧（`config/attest/trust-bundle.json`・`revocations.json`） | 公開情報のみをリポジトリに置く。ci-build 鍵と policy-sign 鍵（有効期限 2027-12-15）。失効一覧は policy-sign 鍵で署名済み（失効 0 件） |
| 検証ゲート | `verify` ジョブ（鍵なし）が forge-attest `verify`（`Verified`・終了コード 0 が必須）→ 束の検証 → ペイロード一致確認の順で通し、署名つき束と Atelier 用検証結果（`karakuri/<仕様名>.attest-result.json`）を成果物 `karakuri-bundle-signed` として出す |
| 検証結果の扱い（`browser/karakuri-attest-policy.mjs`） | 模擬の結果 7 分類で決定 5 の表どおりを試験 |
| PR ジョブに鍵が渡らない確認 | 静的確認を試験に含む（PR 系・コメント系・`workflow_run` 等で動くワークフローにシークレット参照なし、署名ワークフローの鍵参照は `sign` ジョブの 1 か所のみ、`pull_request_target`・`id-token` を使わない） |
| 消費側ペイロード一致確認 | 実装済み（PR #42）。`Verified` のあとに種別・仕様名・ダイジェスト・source・dependencies の一致を確かめ、不一致は `PolicyError` 扱いで遮断 |

### 実呼び出しの確認（2026-12-15。sigil-forge-attest `d8672dc`）

鍵なしでできる範囲（CLI 構築、引数なし終了コード 2、`verify` の fail-closed、未知の `artifact_kind` の解析受理）は PR #38・#39 で確認済み。実署名→`Verified` は署名 CI の実行で確認し、段 4-5 の対応表（`docs/stage4-completion.md`）に記録する。

## 2. 検証結果の扱い（決定 5 の表の試験）

| 条件 | `enforce`（既定） | 期限つき `warn` |
|---|---|---|
| 束の検証に失敗 | 遮断（理由の語。証明の有無によらない） | 遮断 |
| `Verified`（＋ペイロード一致） | 表示（「出所確認済み」） | 表示 |
| `Unsigned` / `ExpiredKey` / `UnverifiedDependency` | 遮断 | 「出所不明」印つきで表示 |
| `InvalidSignature` / `RevokedKey` / `PolicyError`（ペイロード不一致を含む） | 遮断 | 遮断 |
| 未知・欠落の結果 | `PolicyError` として遮断 | 遮断 |

`warn` が有効なのは、`mode = "warn"`・理由が空でない・期限が現在より先で 90 日以内のときだけ。それ以外は `enforce` に戻る。

## 3. ペイロードの対応（sigil ADR 0100）

正本は Karakuri ADR 0004 決定 4 と sigil の ADR 0100。ここは写しで、食い違えば正本が優先する。

| ADR 0076 の項目 | 連携束での値 |
|---|---|
| `artifact_kind` | `karakuri-bundle` |
| `artifact_sha256` | `bundle.json` の SHA-256 |
| `artifact_name` | 仕様名（`bundle.json` の `spec_name`） |
| `artifact_version` | 仕様のダイジェスト（`spec_digest`） |
| `source_repo`・`source_commit` | `bundle.json` の `source`（空の束には署名しない） |
| `built_at` | 署名ジョブが署名した時刻（UTC） |
| `dependencies` | `karakuri-exporter`・`karakuri-checker`・`karakuri-spec` の 3 件（ADR 0100 決定 4） |

依存ロック表・許可表は束ごとに `browser/attest-tables.mjs` が `bundle.json` から作る（書き出し器・チェッカのハッシュと仕様ダイジェストは束ごとに変わるため）。実測値（`--measured`）は同じ 3 件のハッシュを渡す。

## 4. 利用手順

1. main へマージ（またはリリース公開）すると署名 CI が動き、成果物 `karakuri-bundle-signed` が出る。中身は `karakuri/<仕様名>/`（束 3 ファイル＋証明）と `karakuri/<仕様名>.attest-result.json`（検証結果）、`verify-report.json`。
2. Atelier で見る場合は、成果物の `karakuri/` を Atelier の許可ワークスペース直下へ置く。仕様一覧・検査結果・出所証明の状態が表示される。
3. 手元で再検証する場合は、forge-attest CLI を作り、`verify`（信頼束・失効一覧は `config/attest/`、依存表は `browser/attest-tables.mjs` で生成）と `node browser/check_attest_payload.mjs <束>` を実行する。

## 5. 鍵の更新・失効

- 有効期限（2027-12-15）の前に、新しい鍵を作って信頼束へ追加し（重複期間）、Environment secrets を差し替えてから旧鍵を `verify_only` にし、期限後に信頼束から外す。
- 漏洩時は、policy-sign 鍵で失効一覧へ対象 `key_id` を追加して署名し直し、`config/attest/revocations.json` を差し替える（失効鍵の証明は作成時刻によらず全件拒否）。
- 秘密鍵の値は、生成から secrets 登録まで表示しない手順で扱う。リポジトリ・Issue・PR・ログに出さない。
