# 連携束の出所証明（forge-attest）と CI（段 4-3）

ADR 0004 決定 4・5 に基づく。Karakuri は署名・検証を実装しない（署名・検証は [sigil-forge-attest](https://github.com/goodnasubi/sigil-forge-attest) の `sign` / `verify`、仕様は sigil 本体の ADR 0076）。本リポジトリが持つのは、(1) 署名を付ける CI の雛形、(2) 検証結果の扱い（決定 5 の表）の模擬試験、(3) PR ジョブに署名鍵が渡らないことの静的確認、だけである。

## 1. 進められた範囲と、止めている範囲

| 項目 | 状態 |
|---|---|
| 隔離署名ジョブの CI 雛形（`ci/forge-attest-bundle.template.yml`） | 雛形あり。`.github/workflows/` には置かない（導入は所有者の承認後に別 PR）。鍵を受け取るのは `sign` ジョブだけ（保護ブランチ main／リリース、テスト合格後、保護環境 `attest-signing`） |
| 検証結果の扱い（`browser/karakuri-attest-policy.mjs`、試験 `browser/test_attest_policy.mjs`） | 模擬の結果 7 分類で、決定 5 の表どおりを試験（CI の `checker` ジョブで実行） |
| PR ジョブに鍵が渡らない確認 | 静的確認を同じ試験に含む（`gate.yml` など、PR 系・コメント系（`issue_comment`・`pull_request_review*` など）・`workflow_run` 等の未信頼の入力で動き得る起動条件のワークフローにシークレット参照なし、雛形の鍵参照は `sign` ジョブの 1 か所のみ、`pull_request_target`・`id-token` を使わない） |
| 実署名（`forge-attest sign`）・実検証（`verify`）の呼び出し | **止めている**。理由: (1) `artifact_kind` の追補 ADR 0100（sigil PR #1241）が要承認で未マージ、(2) `dependencies` の写し方（ADR 0100 決定 4）も同じ PR で確定待ち、(3) 署名鍵・保護環境・信頼束の用意は所有者の承認事項。なお sigil-forge-attest の `sign`／`verify` の CLI と CI 雛形は実在する（別系統レビューの静的確認）が、本セッションからは読めていないため、引数は実装せず確認していない。雛形の該当 step は失敗で止まる（黙って成功させない）。代替の署名・検証は実装しない |

## 2. 検証結果の扱い（決定 5 の表の試験）

| 条件 | `enforce`（既定） | 期限つき `warn` |
|---|---|---|
| 束の検証に失敗 | 遮断（理由の語。証明の有無によらない） | 遮断 |
| `Verified` | 表示（「出所確認済み」） | 表示 |
| `Unsigned` / `ExpiredKey` / `UnverifiedDependency` | 遮断 | 「出所不明」印つきで表示 |
| `InvalidSignature` / `RevokedKey` / `PolicyError` | 遮断 | 遮断 |
| 未知・欠落の結果 | `PolicyError` として遮断 | 遮断 |

`warn` が有効なのは、`mode = "warn"`・理由が空でない・期限が現在より先で 90 日以内のときだけ。それ以外（期限切れ・90 日超・理由なし・時刻が確定しない）は `enforce` に戻る。`browser/karakuri-attest-policy.mjs` は、この表を模擬の結果で試験するための純粋な写しであり、表示側（Atelier）の実装ではない。

## 3. ペイロードの対応（sigil ADR 0100 の案。承認までは暫定）

正本は Karakuri ADR 0004 決定 4 と、sigil の ADR 0100（PR #1241、要承認・未マージ）。ここは写しで、食い違えば正本が優先する。

| ADR 0076 の項目 | 連携束での値 |
|---|---|
| `artifact_kind` | `karakuri-bundle`（ADR 0100 決定 1。承認まで暫定） |
| `artifact_sha256` | `bundle.json` の SHA-256 |
| `artifact_name` | 仕様名（`bundle.json` の `spec_name`） |
| `artifact_version` | 仕様のダイジェスト（`spec_digest`） |
| `source_repo`・`source_commit` | `bundle.json` の `source`（**空の束には署名しない**） |
| `built_at` | **署名ジョブが署名した時刻**（UTC）。束の作成時刻ではない（束に作成時刻の欄は無い） |
| `dependencies` | `karakuri-exporter`・`karakuri-checker`・`karakuri-spec` の 3 件（`name`・`source`・`pin`・`sha256` の固定値は ADR 0100 決定 4）。SHA-256 を持たない依存（参照実装・Sigil 処理系の固定コミット）は載せない |

forge-attest の検証が `Verified` でも、`karakuri-bundle` の種別・仕様名・ダイジェスト・ソース・依存が束の中身と一致することの確認は消費側の義務（ADR 0100 決定 2）。この確認は未実装で、Karakuri ADR 0004 決定 5 への追記と実装は別の段（別 Issue）で行う。

## 4. 導入の手順（所有者の承認が要る部分）

署名鍵・保護環境・信頼束の用意は所有者が行う（本リポジトリには鍵を置かない）。雛形を `.github/workflows/` へ移す PR は、ADR 0100 の承認後に別途出す。
