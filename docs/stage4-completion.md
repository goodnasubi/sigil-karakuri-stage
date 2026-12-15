# 段 4 完了条件への対応表（段 4-5）

[ADR 0001](decisions/0001-karakuri-motion-spec-and-validation.md) 決定 7 の段 4 の完了条件は「決定 5 の連携が仕様一覧と検査結果を表示する。生成物の出所証明が付く」。
[ADR 0004](decisions/0004-karakuri-stage4-atelier-forge-attest.md) 決定 7 の 4-1〜4-5 がこれに対応する。
**出所証明が保証するのは完全性と作成主体の真正性だけであり、仕様が正しいこと・検査が十分なことは保証しない。**

| 段 | 内容 | 証拠 |
|---|---|---|
| 4-1 | 検査結果 v1 の契約化と束マニフェストの形式 | [spec-format.md](spec-format.md) §4.1・§6、`browser/test_check_result_contract.mjs` |
| 4-2 | 連携束の書き出しと束の検証（CLI） | `sigil/karakuri/bundle.sigil`、`browser/karakuri-bundle.mjs`、`browser/test_bundle.mjs`（拒否試験） |
| 4-3 | forge-attest 証明の付与と検証の接続 | `.github/workflows/bundle-attest.yml`（build→sign→verify）、`config/attest/`（信頼束・失効一覧）、[attest-ci.md](attest-ci.md)、`browser/test_attest_policy.mjs`（鍵隔離の静的確認）、消費側ペイロード一致確認 `browser/karakuri-attest-payload.mjs`（PR #42） |
| 4-4 | Atelier 側の表示 | sigil-atelier-desk `src/karakuri-bundle-view.mjs`（束の検証・3 値と反例の表示・出所証明の状態・ペイロード一致確認） |
| 4-5 | 完了対応表と端から端までの確認 | 本表と下の実物記録 |

## 端から端までの実物記録（2026-12-16）

所有者承認（2026-12-16 05:04 JST「署名まわりも含めて完成させて」）に基づき、保護環境 `attest-signing`（main とリリースタグ `v*` のみ）の secrets に ci-build 鍵・policy-sign 鍵を配置し、実署名を通した。

1. **書き出し**: 署名 CI の build ジョブが束（`spec.json`・`check-result.json`・`bundle.json`、仕様名 `siji_minimal`、検査結果 `verified`）を書き出し、束の検証を通した。
2. **証明**: sign ジョブ（保護環境、鍵は 0600 一時ファイル）が forge-attest `sign` で `bundle.json.attest.json`（1,198 バイト、`artifact_kind=karakuri-bundle`、key_id `dbdfa50270e765b3d7cf1c9e114db4f9`）を付けた。
3. **検証**: verify ジョブ（鍵なし）が forge-attest `verify` で `Verified`（終了コード 0、`action=pass`、`policy_mode=enforce`、依存の失敗 0 件）→ 束の検証 → ペイロード一致確認を通し、成果物 `karakuri-bundle-signed` を出した。実行: https://github.com/goodnasubi/sigil-karakuri-stage/actions/runs/49640762101 （build 2m42s・sign 9s・verify 7s、すべて成功）。
4. **Atelier 表示**: 成果物の `karakuri/` を Atelier の表示モデル（`buildBundleView`）へ渡し、`shown=true`、出所証明の状態 `verified`（「出所確認済み」）、検査結果 `verified` で仕様一覧と検査結果が表示されることを実物で確認した。

## 利用手順

[attest-ci.md](attest-ci.md) §4 のとおり。main へマージ（またはリリース公開）すると署名つき束の成果物が出て、`karakuri/` を Atelier の許可ワークスペースへ置けば表示できる。

## 完了していないこと（段 4 の外）

- 段 5（Kagami／ネイティブ展開）、カメラ・音声の入力源アダプタ、Live2D 互換の主張。
- 鍵の更新は有効期限（2027-12-15）の前に行う（[attest-ci.md](attest-ci.md) §5）。
