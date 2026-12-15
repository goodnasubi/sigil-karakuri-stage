# 0004: Karakuri 段 4 設計（Atelier での仕様・検査結果の表示、forge-attest による出所証明）

- **状態**: 提案（[Issue #31](https://github.com/goodnasubi/sigil-karakuri-stage/issues/31)、2026-12-14）。
- **前提**: [ADR 0001](0001-karakuri-motion-spec-and-validation.md)（段 0。決定 5 のエディタの置き場所、決定 7 の段 4）、[ADR 0003](0003-karakuri-stage3-physics-motion-lipsync-tracking.md)（段 3。3-0〜3-4 はマージ済み、対応は [stage3-completion.md](../stage3-completion.md)）、`karakuri-spec` v3（[spec-format.md](../spec-format.md)）、`karakuri-check-result` v1（同 §4）。連携先の署名・検証の仕様は sigil 本体の [ADR 0076](https://github.com/goodnasubi/sigil/blob/main/docs/decisions/0076-forge-attest.md)（forge-attest）。
- **判定の記録**: 判断点 1〜7 は理念・固定評価軸に照らし、typesafe-ai（モデル `jev-1.13.0`）で正式判定を実施した（2026-12-14、判定は 1 回で、評価軸を途中で変えてやり直していない）。本 ADR は 7 点すべてを判定結果どおり採用する。確率・confidence は「判断の記録」の表、入出力 JSON 全文は末尾の付録。
- **範囲**: ADR のみ。実装（`sigil/`・`browser/`・`tools/`、Atelier・forge-attest 側リポジトリ）は含まない。

## 背景

[ADR 0001](0001-karakuri-motion-spec-and-validation.md) 決定 7 は、段 4 を「Atelier での仕様・検査結果の表示、forge-attest による出所証明。完了条件: 決定 5 の連携が仕様一覧と検査結果を表示する。生成物の出所証明が付く」と定めている。決定 5 は、Karakuri がエディタを内蔵せず、連携が読むのは**仕様一覧と検査結果だけ**とする。

段 3 の完了により、次が揃っている。

- 仕様 `karakuri-spec` v3: 正規 JSON（キーを UTF-8 バイト辞書順、compact）の SHA-256 ダイジェストを持ち、素材は `assets[].sha256`（素材ハッシュ）で参照する。
- 検査結果 `karakuri-check-result` v1: チェッカが標準出力へ出す。3 値の `verdict`（検証済み・反例あり・未検証）、層ごとの検査、再現できる反例、`has_unverified_scope`・`unverified_scope`、`spec_digest`、`coverage` を持つ（[spec-format.md §4](../spec-format.md)）。
- 書き出し器・チェッカ・Sigil 参照実装・ブラウザバックエンド・プレビュー。

足りないのは、(a) 仕様と検査結果を、別リポジトリの表示側へ**取り違えなく**渡す形、(b) 生成物が「どの入力から、どの版の道具で作られたか」を後から確かめられる出所証明、(c) その分担と実装の分割である。本 ADR は段 2・3 と同じく、実装へ入る前にこれらを固定する。

ADR 0001 の原則（仕様が正本、実行部は交換可能、失敗は閉じる、扱えないものは黙って近似せず拒否して理由を出す）と、「かわいいか・自然か」「仕様が正しいか」は検査・証明の対象外で人間の判断に残ることを維持する。Live2D 互換は主張しない。moc3 等の取り込みは、ライセンス調査後の別 ADR（ADR 0001 決定 6）。

## 決定 1　連携の形: ダイジェストで束ねたファイルの束（連携束）

Karakuri は、仕様と検査結果を **1 つのディレクトリ（連携束）** に書き出す。表示側（Atelier）はそれを**読み取り専用**で読む。Karakuri は Atelier 向けの API・常駐サーバー・取り込み用コードを持たない。

連携束の中身（初版は次の 3 ファイルだけ）:

| ファイル | 中身 |
|---|---|
| `spec.json` | `karakuri-spec` v3 の仕様一覧（書き出し器の出力そのまま。バイト列を変えない） |
| `check-result.json` | `karakuri-check-result` v1（チェッカの標準出力そのまま。バイト列を変えない） |
| `bundle.json` | 束のマニフェスト（形式 `karakuri-bundle`、版 1） |

マニフェストは正規 JSON（仕様と同じ規則）で、次を持つ: `format`・`version`、`files`（`spec.json`・`check-result.json` の相対パス・役割・SHA-256・バイト数）、`spec_digest`（仕様の `digest` と同じ値）、`spec_name`、`generator`（書き出し器・チェッカの識別子とバイナリの SHA-256、参照実装の識別子、仕様の版）、`source`（ソースのリポジトリとコミット。無ければ空と明示。ただし空の束には証明を付けられない。決定 4 参照）。**マニフェストは、仕様の中身・検査結果の判定・素材のバイト列を複製しない**（二重化して食い違う余地を作らない）。素材は仕様の `assets[].sha256` だけで連なり、束に素材のバイト列は入れない。

読み手（束の検証）が必ず確かめる結び付け:

1. `files` の各ファイルの実測 SHA-256・バイト数がマニフェストと一致する。
2. `spec.json` の `digest` が、`karakuri-spec` の規則で再計算した値と一致する（仕様の整合）。
3. `check-result.json` の `spec_digest` ＝ `spec.json` の `digest` ＝ マニフェストの `spec_digest`。
4. `format`・`version` が既知（未知の形式名・版・必須欄の欠落・余剰のファイル・パスの `..` や絶対パスは拒否。**例外は 1 つだけ**: `bundle.json.attest.json`（決定 4）は、束と同じディレクトリに置かれる任意のファイルとして許し、束の検証の対象外とする。その検証は決定 5 の証明の検証が行う。これ以外の余剰ファイルは拒否）。
5. 入力サイズに有限の上限を置く（マニフェスト・検査結果・仕様。初版の値は 4-1 で決めて文書に固定する）。

どれか 1 つでも満たさなければ、束を**表示せず拒否**し、理由の語（例: `BundleDigestMismatch`・`SpecDigestMismatch`・`UnknownFormat`）を出す。書き出し側は、チェッカが `unverified`（入力破損・ダイジェスト不一致など、仕様との結び付けが取れない結果）を返したときは束を作らず、理由を出して失敗する。`verified`・`counterexample` の結果は束にできる（反例を表示側で見せるため）。

- **採用**: `digest_bound_file_bundle`（typesafe-ai 判定: 確率 1.00、confidence 1.00）。
- **理由**: ファイルなら Karakuri は常駐物・認証・ポート・版の交渉を持たず（最小の変更、失敗は閉じる）、ダイジェストで束ねるので取り違え・差し替え・古い検査結果の使い回しが機械的に検出できる。同じ束を、CI・出所証明・表示が同じバイト列で共有できる。
- **覆す条件**: 表示側が束の更新をリアルタイムに要する運用が主になったとき（別 ADR で配信の形を決める）。

## 決定 2　検査結果の機械可読形式: `karakuri-check-result` v1 を契約として固定する

段 4 では検査結果の形式を**変えない**。現在の v1 を、表示と証明が読む契約として固定する（欄の一覧・値の意味・反例の再現形式は [spec-format.md §4](../spec-format.md) が正本。4-1 で、契約として文書の欠けを補い、形式の試験を足す）。

- **互換の規則**: 欄の削除・意味の変更・`verdict`・`layer`・反例種別の意味の変更は版を上げる。互換を保つ追加（任意の欄・新しい反例種別）は版を上げずに許し、読み手は**未知の欄・未知の反例種別を無視せず「未知」と表示**する（黙って捨てない）。未知の `version`・`format`・未知の `verdict` は拒否する。
- **3 値の意味**（ADR 0001 決定 3）: `verified`（反例なし。`has_unverified_scope` と `unverified_scope` を必ず伴う）、`counterexample`（再現できる反例）、`unverified`（検査未完了・入力破損）。`verified` は全域の保証ではない。
- 検査結果は、検査対象の仕様の `spec_digest` を必ず持つ（決定 1 の結び付け 3）。

- **採用**: `keep_v1_as_contract`（確率 1.00、confidence 1.00）。
- **理由**: 既に出ている機械可読形式を契約にするのが最小の変更で、段 1〜3 の試験・文書がそのまま根拠になる。表示用の要約欄を足す版上げ（v2）や別形式は、検証すべき面を増やし、要約と本体が食い違う余地を作る。表示用の要約は、読み手が検査結果から作る。
- **覆す条件**: 表示側が検査結果から作れない情報を必要としたとき（その情報の追加を互換の範囲で、または版上げで決める）。

## 決定 3　表示の範囲: 仕様一覧と検査結果と出所証明の状態だけ

連携（Atelier）が見せるのは次だけ。ADR 0001 決定 5 の境界（読むのは仕様一覧と検査結果だけ）を守る。

- **仕様一覧**: 素材・パラメータ・入力写像・デフォーマ・パーツ・物理・表情・モーション・不変条件・適合宣言の一覧（要約）と、仕様の `digest`・版。
- **検査結果**: 3 値の判定、層ごとの検査、再現できる反例（対象・種別・値）、未検証範囲、確かめた点の数（`coverage`）。**`verified` でも常に「未検証の範囲あり」を出し、全域の保証として見せない。**
- **出所証明の状態**: 決定 5 の検証結果（出所確認済み・出所不明・遮断の理由）。

見せない・やらないこと: 仕様の編集・書き戻し、動作プレビューの描画の埋め込み、素材のバイト列の表示、Karakuri の実行。かわいいか・自然かの判定は人間に残る。

- **採用**: `spec_list_and_check_result_only`（確率 1.00、confidence 1.00）。
- **理由**: エディタを内蔵しない（決定 5）。表示を読むだけに限れば、表示側の信頼面が小さく、検証すべきものが増えない。
- **覆す条件**: 人間が仕様を直接書く運用が主になったとき（ADR 0001 決定 5 と同じ）。

## 決定 4　出所証明: 連携束のマニフェストに 1 つの forge-attest 証明を付ける

証明の**対象は連携束のマニフェスト（`bundle.json`）**とする。マニフェストが仕様と検査結果のダイジェストを列挙するので、1 つの証明が仕様・検査結果・素材ハッシュに連なる。

- **形式**: sigil 本体の ADR 0076 の detached attestation（`bundle.json.attest.json`。ECDSA P-256 + SHA-256、ドメイン分離つき）。署名・検証・鍵・失効・信頼束は forge-attest の責務で、Karakuri は独自の署名・検証を持たない。
- **ペイロード（ADR 0076 決定 2.1 の項目への対応）**: `artifact_sha256` ＝ `bundle.json` の SHA-256、`artifact_name` ＝ 仕様名、`artifact_version` ＝ 仕様のダイジェスト、`source_repo`・`source_commit` ＝ 束を作った Karakuri のソース、`built_at`、`dependencies` ＝ 入力と道具（仕様のダイジェスト、書き出し器・チェッカのバイナリの SHA-256、参照実装の識別子、Sigil 処理系の固定コミット）。**`source` が空の束には署名側が署名を拒否する**（ADR 0076 決定 2.1 は `source_commit` を hex 40 文字の必須項目とする。空を許す要求は置かない）。したがって空の束は常に `Unsigned` となり、決定 5 に従う。`dependencies` は ADR 0076 の「依存名・出所・SHA-256 の一覧」の形に次のとおり写す: 書き出し器・チェッカのバイナリは（名前・出所＝ソースのリポジトリとコミット・SHA-256）、仕様は（`spec_name`・`bundle.json` 内の `spec.json`・仕様のダイジェスト）、参照実装と Sigil 処理系は（識別子・出所＝固定コミット・SHA-256＝対象のビルド成果物のもの）。ビルド成果物の SHA-256 を持たない依存の写し方は、forge-attest 側の追補で決める。この写し方の確定も forge-attest 側の追補要求に含める。**`artifact_kind` に連携束の種別を足すことは、forge-attest 側の ADR 0076 の追補が要る**（初版の種別は実行バイナリ・配布物・マニフェスト／ロック表の 3 つ。連携束を「マニフェスト」種別として扱えるかを含め、forge-attest 側が決める。本 ADR は要求だけを置き、forge-attest を変更しない）。
- **対象に含めないもの**: プレビューの生成物（`preview-data.mjs`・ページ一式）、素材のバイト列、PSD。必要になれば別 ADR（追補）で足す。
- **鍵の扱い**: 署名鍵は本リポジトリに置かない。署名は、保護ブランチ／リリースのテスト合格後の **CI の隔離ジョブ**だけが行い、PR の未信頼コードを実行するジョブには鍵を渡さない（ADR 0076 決定 5）。したがって PR 上の束は証明なし（`Unsigned`）になる。
- **証明が保証すること**: 束が、信頼束に登録され有効期間内で未失効の鍵で署名されたダイジェストと一致すること（完全性と作成主体の真正性）。**保証しないこと**: 仕様が正しいこと・検査が十分なこと・見た目の良さ・署名鍵を持つ CI 基盤の非侵害（ADR 0076 決定 6.1 のとおり）。チェッカの 3 値と出所証明は**独立**で、証明は検査結果の正しさを保証しない。

- **採用**: `attest_bundle_manifest`（確率 0.97、confidence 0.96。次点 `attest_each_artifact` 0.03）。
- **理由**: 1 つの証明で仕様・検査結果・素材ハッシュ・道具の版を結べる。個別に付けると証明ごとに結び付けの確認が要り、食い違い（仕様と別の検査結果への証明）の余地が出る。
- **覆す条件**: 仕様・検査結果を束と無関係に配る運用が必要になったとき（個別の証明を別 ADR で足す）。

## 決定 5　検証の手順と、証明が無い・合わない束の扱い

検証は 2 つで、どちらも読み込み前（Atelier）とリリース・配布前（CI）に行う。

1. **束の検証**（決定 1 の結び付け 1〜5。Karakuri が提供する）。
2. **証明の検証**（forge-attest の `verify`）。結果コードと執行モードは ADR 0076 決定 3 に従う（既定は `enforce`）。

| 結果 | 表示側の扱い（`enforce`） |
|---|---|
| 束の検証に失敗（ダイジェスト・版・形式の不一致） | 表示しない。理由の語を出す（証明の有無によらない） |
| `Verified` | 表示する（「出所確認済み」）。検査結果の判定は別に表示する |
| `Unsigned` / `ExpiredKey` / `UnverifiedDependency` | **表示しない（遮断）。** 理由の語を出す。期限つき `warn` の場合だけ、下の「開発中の束」に従い「出所不明」印つきで表示できる |
| `InvalidSignature` / `RevokedKey` / `PolicyError` | 表示しない（改ざん疑い・失効鍵・基盤の不備は常に遮断。`warn` でも同じ） |

- **開発中の束**: ポリシーに `mode = "warn"`・期限（最大 90 日）・理由を明記した場合に限り、`Unsigned` などの束を「**出所不明**」と目立つ印をつけて表示できる（ADR 0076 決定 3.2 と同じ。期限を過ぎれば自動で `enforce`）。`InvalidSignature` などは `warn` でも通さない。
- **誰が検証するか**: 表示側（Atelier）が、読み込みのたびに 1・2 を行う。CI が、リリース・配布の公開前に行う。検証結果は forge-attest の構造化レポート（終了コード 0/1/2）で受け渡す。
- **ペイロードと束の一致の確認（2026-12-16 追記。sigil ADR 0100 決定 2 の消費側義務）**: forge-attest `verify` が `Verified` でも、別の束・別の種別の正規の証明を添えた束は検証を通り得る。したがって消費側（CI の検証ゲート、Atelier）は `Verified` のあとに、ペイロードの `artifact_kind`（`karakuri-bundle`）・`artifact_name`（`spec_name`）・`artifact_version`（`spec_digest`）・`source_repo`・`source_commit`（`source`）・`dependencies`（ADR 0100 決定 4 の 3 件）が束 `bundle.json` と一致することを確かめる。1 つでも合わなければ `PolicyError` と同じ扱い（`warn` でも遮断）。Karakuri 側の実装は `browser/karakuri-attest-payload.mjs`（CLI は `browser/check_attest_payload.mjs`）、Atelier 側は `payloadMismatch`（sigil-atelier-desk）。
- **Karakuri 自身は署名・検証を実装しない。** 束の検証（結び付け）だけを Karakuri が持つ。

- **採用**: `verify_at_atelier_and_ci_enforce`（確率 1.00、confidence 1.00）。
- **理由**: 証明が無い・合わないものを黙って通さない（失敗は閉じる）。ただし開発中の束を一切見られなくすると、導入の途中で使えないので、期限つきの警告つき表示だけを許す（forge-attest と同じ作法）。
- **覆す条件**: 出所証明の運用（鍵・CI の隔離）が整わず、`enforce` が実運用を止めるとき（期限つき `warn` の範囲で運用し、所有者へ報告する）。

## 決定 6　境界と仕様の版への影響: 変えない

- 境界の 4 つの呼び出し（`load` / `set_params` / `step` / `frame`）の名前・型は変えない。束の書き出しは境界の外側（CLI）で、`play_motion` 等の呼び出しを足さない。
- `karakuri-spec` は v3 のまま。出所証明を仕様の欄に埋め込まない（証明は仕様の外の `*.attest.json`）。`karakuri-check-result` は v1 のまま（決定 2）。
- 新しく足すのは、連携束のマニフェスト形式 `karakuri-bundle` v1 だけ。チェッカ・書き出し器の既存の出力は変えず、束を書く出口を足す。
- **採用**: `no_change_to_boundary_and_spec_v3`（確率 0.98、confidence 0.97。次点は `add_boundary_call`・`embed_attestation_in_spec` 各 0.01）。

## 決定 7　段 4 の実装分割と各段の完了条件

段 4 は小さな PR を順に積む。完了条件は、検査で測れる形（試験・拒否ケース）で書く。

| 段割り | 内容 | 依存 | 完了条件（検査で測れる形） |
|---|---|---|---|
| **4-1** | 検査結果 v1 の契約化と束マニフェストの形式 | 本 ADR | ① `karakuri-check-result` v1 の契約（欄・互換の規則・未知の扱い）と `karakuri-bundle` v1 の形式を [spec-format.md](../spec-format.md) に追補。② 束の入力サイズ上限の値を決めて文書に固定。③ 既存のチェッカ出力が契約に適合することの形式試験（欄の集合・`verdict` の閉集合）。④ 境界・`karakuri-spec` の版が変わらない |
| **4-2** | 連携束の書き出しと束の検証（CLI） | 4-1 | ① 書き出し CLI（Sigil）が `spec.json`・`check-result.json`・`bundle.json` を決定的に書く（同じ入力から同じバイト列）。② 束の検証 CLI が、決定 1 の結び付け 1〜5 を確かめる。③ 拒否試験: ダイジェスト改ざん・検査結果の入れ替え（別仕様の検査結果）・未知の版・余剰ファイル・パス脱出・サイズ超過・チェッカが `unverified` の入力で束を作らないこと。④ 束を書いても `spec.json`・`check-result.json` のバイト列が元の出力と一致 |
| **4-3** | forge-attest 証明の付与と検証の接続 | 4-2、forge-attest 側（実装の準備と `artifact_kind` の追補） | ① 隔離した署名ジョブ（保護ブランチ／リリースのみ）が `bundle.json.attest.json` を付ける CI の手順と雛形。② 検証ゲート（`verify`）の結果（`Verified`／`Unsigned`／`InvalidSignature` 等）を決定 5 の表どおりに扱うことを、模擬の証明で確かめる試験。③ PR ジョブに署名鍵が渡らないこと。**forge-attest 側が未整備なら、この段は止まり、所有者へ報告する**（本リポジトリで代替実装しない） |
| **4-4** | Atelier 側の表示（sigil-atelier-desk） | 4-2（束の形が決まっていること）、4-3 は表示の出所状態の確認に必要 | 別リポジトリの Issue として起票し、そちらで実装する（下の「起票の段取り」）。完了条件の骨子: 束の検証失敗は表示しない、3 値・反例・未検証範囲の表示、`verified` を全域の保証として見せない、出所証明の状態の表示 |
| **4-5** | 段 4 の完了対応表と端から端までの確認 | 4-1〜4-4 | ① 束の書き出し → 証明 → 検証 → Atelier の表示が、実物の束で通ることの記録。② ADR 0001 決定 7 の段 4 の完了条件（連携が仕様一覧と検査結果を表示する。生成物の出所証明が付く）への対応表（stage3-completion.md と同じ形） |

## リポジトリ間の分担と起票の段取り

| リポジトリ | 受け持つ | 本 ADR の期間の扱い |
|---|---|---|
| sigil-karakuri-stage（本リポジトリ） | 仕様・検査結果の契約、連携束の書き出しと束の検証、CI の署名・検証ゲートの手順、対応表 | 4-1〜4-3、4-5 |
| sigil-atelier-desk | 束の読み取りと表示（決定 3）、読み込み前の束の検証と証明の検証の呼び出し | 4-4。本リポジトリのエージェントは他リポジトリへ書けないので、Issue 起票は**見張り（または所有者）が行う** |
| sigil-forge-attest（仕様は sigil の ADR 0076） | 署名・検証・鍵・失効・信頼束。連携束を扱う `artifact_kind` の追補 | 本 ADR は要求だけを置く。実装・追補は forge-attest 側 |

起票の段取り（4-2 の束の形が固まった時点で、見張り／所有者が行う）:

1. sigil-atelier-desk に「Karakuri 連携束の表示」の Issue を起票する。本文に、本 ADR の決定 1・3・5、束の形式（4-1 の文書へのリンク）、完了条件の骨子（上の 4-4）、範囲外（編集・プレビュー描画・素材バイト列の表示）を書く。
2. sigil（本体）または sigil-forge-attest に「連携束（`karakuri-bundle`）を扱う `artifact_kind` の追補（ADR 0076 の追補）」の Issue を起票する。本文に、決定 4 のペイロード対応を書く。
3. 両 Issue の番号を、本リポジトリの 4-3・4-4 の Issue に記録する。

## 限界（保証しないこと・未検証の範囲）

- **出所証明の限界**: 証明は完全性と作成主体の真正性だけを保証する。仕様の正しさ・検査の十分さ・見た目の良さは保証しない。署名鍵を持つ CI 基盤が侵害されていれば、侵害発覚前の不正な署名は区別できない（ADR 0076 決定 6.1）。
- **検査の限界**: `verified` は有限点の検査で、全域の保証ではない（ADR 0001 決定 3）。連携は常にこれを表示する。
- **連携先の実装状況は未確認**: sigil-forge-attest・sigil-atelier-desk の実装の進み具合と、Atelier の取り込みの設計（束をどう読むか）は、本 ADR の起草では確かめていない。4-3・4-4 の着手時に確かめ、食い違えば本 ADR の追補で直す。
- **連携束の入力サイズ上限・マニフェストの細かい欄**は 4-1 で決める（本 ADR は規則と結び付けだけを決める）。
- **ライセンス・外部公開**: リポジトリのライセンスと外部公開は所有者の判断で、本 ADR では決めない（ADR 0001 決定 6、ADR 0076 の G3）。moc3 等の取り込み、Live2D 互換の主張は行わない。
- **対象外**: プレビュー生成物・素材バイト列の証明、段 5（Kagami／ネイティブ展開）、カメラ・音声の入力源アダプタ（3-5 以降・別 ADR）、実在の顔映像・音声の収集・保存・外部送信。
- **この ADR 自体**: 7 つの判断点は typesafe-ai の正式判定で決めたが、判定は選択肢の中での選好であり、設計の正しさの証明ではない。選択肢は起草者（Claude）が評価軸から立てたもので、見落としと偏りはレビューで確かめる。

## 判断の記録（理念 → typesafe-ai 正式判定）

評価軸（理念）は、仕様が正本・失敗は閉じる・決定的で再現できる・検査で測れる完了条件・既存の境界と版を壊さない最小の変更・責務の分離（表示は Atelier、署名は forge-attest）・鍵とプライバシー・見た目や正しさを証明に含めない・Live2D 互換をうたわない（付録の入力 JSON の `state` に全文）。
モデル `jev-1.13.0`、判定は 1 回、評価軸を途中で変えてやり直していない。人間へ回す判断点は無い（ただし、連携先の実装状況による 4-3・4-4 の停止は所有者への報告になる）。

| 判断点 | 採用した選択肢 | 確率 | confidence | 次点 |
|---|---|---|---|---|
| 1. 連携の形（`q1_handoff_form`） | `digest_bound_file_bundle` | 1.00 | 1.00 | なし |
| 2. 検査結果の形式（`q2_check_result_format`） | `keep_v1_as_contract` | 1.00 | 1.00 | なし |
| 3. 表示の範囲（`q3_display_scope`） | `spec_list_and_check_result_only` | 1.00 | 1.00 | なし |
| 4. 証明の対象（`q4_attestation_target`） | `attest_bundle_manifest` | 0.97 | 0.96 | `attest_each_artifact` 0.03 |
| 5. 検証と失敗時の扱い（`q5_verification_and_failure`） | `verify_at_atelier_and_ci_enforce` | 1.00 | 1.00 | なし |
| 6. 版への影響（`q6_version_impact`） | `no_change_to_boundary_and_spec_v3` | 0.98 | 0.97 | `add_boundary_call` 0.01、`embed_attestation_in_spec` 0.01 |
| 7. 分割の順序（`q7_split`） | `bundle_then_attest_then_atelier_then_close` | 1.00 | 1.00 | なし |

判断点 1〜3・5・7 は確率が 1.00 に偏った。選択肢の文面が採用案を詳しく書き、他案を短く書いた非対称が影響した可能性がある（上の「限界」のとおり、レビューで見落としと偏りを確かめる）。

## 影響

- 段 4 の実装 PR（4-1〜4-5）は、本 ADR の決定 1〜7 に従う。決定を変える場合は、先に ADR の追補 PR を出す。
- 境界の 4 呼び出し・`karakuri-spec` v3・`karakuri-check-result` v1 は変わらない。足すのは `karakuri-bundle` v1 と、束の書き出し・検証の CLI。
- 他リポジトリ（sigil-atelier-desk・sigil-forge-attest・sigil）の作業は、見張り／所有者が起票する。本リポジトリは他リポジトリを変更しない。
- カメラ・音声の入力源アダプタ、段 5 は変えない。

---

## 付録: typesafe-ai 正式判定の記録

- **実施日**: 2026-12-14（JST）
- **実施者**: Claude（Anthropic 系統、クラウド実装セッション。Issue #31 の担当）
- **モデル**: `jev-1.13.0`
- **注意**: 選択肢の文面は起草者が書いた（採用案が詳しく、他案が短い非対称がある。「判断の記録」の注記を参照）。API キーはこの環境のネットワーク経路が付与し、記録に値は含まれない。

<details><summary>判定入力 JSON（karakuri-stage4-adr-20261214-input.json）</summary>

```json
{
  "model": "jev-1.13.0",
  "state": "Karakuri 段4 ADR（段4-0）の判断点を決める。評価軸（理念・固定）: (1) 仕様が正本で実行部は交換可能（ADR 0001）。(2) 失敗は閉じる: 検証できないもの・合わないものを黙って通さず、理由を出す。(3) 決定的・再現できる: 同じ入力から同じ成果物と同じダイジェストが出る。(4) 検査で測れる完了条件にする。(5) 最小の変更: 既存の境界（load/set_params/step/frame）と仕様形式 karakuri-spec v3、検査結果形式 karakuri-check-result v1（チェッカが既に出している）を壊さない。(6) 責務の分離: Karakuri はエディタを内蔵せず（ADR 0001 決定5）、連携が読むのは仕様一覧と検査結果だけ。表示の実装は Atelier（別リポジトリ sigil-atelier-desk）、署名・検証の実装は forge-attest（別リポジトリ sigil-forge-attest。仕様は sigil の ADR 0076: ECDSA P-256 + SHA-256、detached *.attest.json、結果コード Verified/Unsigned/UnverifiedDependency/ExpiredKey/InvalidSignature/RevokedKey/PolicyError、終了コード 0/1/2、既定は enforce）が持つ。本リポジトリは他リポジトリを変更しない。(7) プライバシーと鍵の扱い: 署名鍵・秘密をこのリポジトリに置かない。映像・音声を扱わない。(8) 見た目の良さ・仕様の正しさそのものは検査と証明の対象外（人間の判断に残る）。出所証明が保証するのは完全性と作成主体の真正性だけ。(9) Live2D 互換をうたわない。現状: チェッカは 3 値（検証済み・反例あり・未検証）と再現できる反例と未検証範囲（has_unverified_scope、unverified_scope）を spec_digest 付きの JSON（format karakuri-check-result、version 1）で標準出力に出す。仕様は SHA-256 ダイジェスト（正規 JSON）を持つ。素材は素材ハッシュで参照する。段 3 までで書き出し器・チェッカ・参照実装・ブラウザバックエンド・プレビューが揃っている。段4の完了条件（ADR 0001 決定7）: 連携が仕様一覧と検査結果を表示する。生成物の出所証明が付く。",
  "questions": {
    "q1_handoff_form": {
      "type": "choice",
      "criteria": {
        "digest_bound_file_bundle": "Karakuri が、仕様 JSON・検査結果 JSON・素材ハッシュの一覧を 1 つのディレクトリ（連携束）に書き出し、束の中身を列挙してダイジェストで束ねる小さなマニフェスト（形式名・版つき）を添える。Atelier は束を読み取り専用で読み、仕様のダイジェストと検査結果の spec_digest が一致しなければ表示せず拒否する。Karakuri は Atelier の API や常駐サーバーを持たない",
        "local_http_service": "Karakuri が仕様と検査結果を返すローカル HTTP サービスを常駐させ、Atelier がそれを呼ぶ",
        "atelier_imports_karakuri_code": "Atelier が Karakuri のチェッカ・書き出し器のコードを取り込み、自分で実行して表示する",
        "copy_into_atelier_repo": "仕様と検査結果を Atelier のリポジトリへ手でコピーして置く"
      }
    },
    "q2_check_result_format": {
      "type": "choice",
      "criteria": {
        "keep_v1_as_contract": "現在の karakuri-check-result v1（3 値・反例・未検証範囲・spec_digest）をそのまま表示と証明が読む契約として固定する。互換を壊す変更のときだけ版を上げ、未知の版は読み手が拒否する。追加の欄は互換を保つ範囲でだけ許す。段4で形式を変えない",
        "bump_to_v2_for_display": "表示用の要約欄（件数・見出し等）を足した karakuri-check-result v2 を段4で出す",
        "separate_display_report": "検査結果とは別に、表示専用の要約レポート形式を新設して Atelier はそれだけを読む",
        "text_only": "検査結果は人が読む文章だけで出し、機械可読形式を契約にしない"
      }
    },
    "q3_display_scope": {
      "type": "choice",
      "criteria": {
        "spec_list_and_check_result_only": "Atelier が見せるのは仕様一覧（素材・パラメータ・写像・デフォーマ・物理・表情・モーション・不変条件・適合宣言の要約と SHA-256 ダイジェスト）と検査結果（3 値・層ごとの検査・再現できる反例・未検証範囲・確かめた点の数）と出所証明の状態だけ。常に「未検証の範囲あり」を出し、検証済みを全域の保証として見せない。編集・プレビューの描画・素材バイト列の表示・実行はしない（ADR 0001 決定5 の境界）",
        "add_live_preview": "Atelier の画面に動作プレビュー（描画）も埋め込む",
        "add_editing": "Atelier から仕様を編集して書き戻せるようにする",
        "summary_badge_only": "Atelier には 3 値の判定バッジだけを出す"
      }
    },
    "q4_attestation_target": {
      "type": "choice",
      "criteria": {
        "attest_bundle_manifest": "連携束のマニフェスト（仕様・検査結果・素材ハッシュを列挙しダイジェストで束ねたもの）に対して 1 つの forge-attest 証明（*.attest.json）を付ける。証明のペイロードは、マニフェストの SHA-256 を成果物ダイジェストとし、入力（仕様ダイジェスト・チェッカと書き出し器の版とダイジェスト・参照実装の版・ソースコミット）を依存として結ぶ。仕様・検査結果・素材は束の中でダイジェストにより証明に連なる。プレビュー生成物は初版の対象に含めない",
        "attest_each_artifact": "仕様 JSON・検査結果 JSON・素材・プレビュー生成物のそれぞれに個別の証明を付ける",
        "attest_binaries_only": "チェッカ・書き出し器などの実行バイナリにだけ証明を付け、仕様と検査結果には付けない",
        "attest_preview_artifacts": "プレビューの生成データ・ページ一式に証明を付ける"
      }
    },
    "q5_verification_and_failure": {
      "type": "choice",
      "criteria": {
        "verify_at_atelier_and_ci_enforce": "検証は forge-attest の verify（Atelier の読み込み前と、リリース・配布前の CI）が行い、結果コードと執行モードは forge-attest の ADR 0076 決定3 に従う（既定 enforce）。証明が無い（Unsigned）・合わない（InvalidSignature）・失効鍵・ポリシー不備の束は、Atelier は内容を検証済みとして見せず、理由を示す（改ざん疑い・失効・基盤不備は常に遮断）。証明が付く前の開発中の束は、期限付きの warn でだけ「出所不明」と明示して表示できる。チェッカの 3 値と出所証明は独立で、証明は検査の正しさを保証しない",
        "attestation_optional_display": "出所証明は任意の付加情報とし、無い・合わなくても Atelier は通常どおり表示する",
        "block_everything_without_attestation": "証明が無い束は開発中でも一切表示しない（warn を認めない）",
        "karakuri_verifies_itself": "Karakuri が独自の署名・検証を実装して forge-attest を使わない"
      }
    },
    "q6_version_impact": {
      "type": "choice",
      "criteria": {
        "no_change_to_boundary_and_spec_v3": "境界 4 呼び出しと karakuri-spec v3 は変えない。新しい形式は連携束マニフェスト（新しい形式名・版 1）だけで、検査結果 v1 と仕様 v3 は別の版として独立に管理する。チェッカ・書き出し器の既存の出力は変えず、束を書く出口だけを足す",
        "bump_spec_to_v4": "連携束のための欄を仕様に足し karakuri-spec を v4 へ上げる",
        "add_boundary_call": "境界に束を書き出す呼び出しを足す",
        "embed_attestation_in_spec": "出所証明を仕様 JSON の中の欄として埋め込む"
      }
    },
    "q7_split": {
      "type": "choice",
      "criteria": {
        "bundle_then_attest_then_atelier_then_close": "4-1 検査結果形式 v1 の契約化（文書・形式の試験。実装変更は最小）と連携束マニフェストの形式、4-2 連携束の書き出し CLI（Sigil）と束の読み取り検証（ダイジェスト結び付けの拒否試験）、4-3 forge-attest 証明の付与と検証の接続（forge-attest 側の実装・対応する artifact 種別の追補が前提の依存。署名鍵は CI の隔離ジョブだけ）、4-4 Atelier 側の表示（sigil-atelier-desk の Issue として起票し、そちらで実装）、4-5 段4の完了対応表と端から端までの確認。各段は検査で測れる完了条件を持つ",
        "all_in_one_pr": "段4を 1 つの PR で実装する",
        "atelier_first": "Atelier の表示を先に作り、束と証明は後から足す",
        "attest_first": "出所証明を先に実装し、束と表示は後から足す"
      }
    }
  }
}
```

</details>

<details><summary>判定応答 JSON（karakuri-stage4-adr-20261214-output.json）</summary>

```json
{
  "model": "jev-1.13.0",
  "answers": {
    "q1_handoff_form": {
      "type": "choice",
      "choice": "digest_bound_file_bundle",
      "confidence": 1.0,
      "probabilities": {
        "digest_bound_file_bundle": 1.0,
        "local_http_service": 0.0,
        "atelier_imports_karakuri_code": 0.0,
        "copy_into_atelier_repo": 0.0
      }
    },
    "q2_check_result_format": {
      "type": "choice",
      "choice": "keep_v1_as_contract",
      "confidence": 1.0,
      "probabilities": {
        "keep_v1_as_contract": 1.0,
        "bump_to_v2_for_display": 0.0,
        "separate_display_report": 0.0,
        "text_only": 0.0
      }
    },
    "q3_display_scope": {
      "type": "choice",
      "choice": "spec_list_and_check_result_only",
      "confidence": 1.0,
      "probabilities": {
        "spec_list_and_check_result_only": 1.0,
        "add_live_preview": 0.0,
        "add_editing": 0.0,
        "summary_badge_only": 0.0
      }
    },
    "q4_attestation_target": {
      "type": "choice",
      "choice": "attest_bundle_manifest",
      "confidence": 0.96,
      "probabilities": {
        "attest_bundle_manifest": 0.97,
        "attest_each_artifact": 0.03,
        "attest_binaries_only": 0.0,
        "attest_preview_artifacts": 0.0
      }
    },
    "q5_verification_and_failure": {
      "type": "choice",
      "choice": "verify_at_atelier_and_ci_enforce",
      "confidence": 1.0,
      "probabilities": {
        "verify_at_atelier_and_ci_enforce": 1.0,
        "attestation_optional_display": 0.0,
        "block_everything_without_attestation": 0.0,
        "karakuri_verifies_itself": 0.0
      }
    },
    "q6_version_impact": {
      "type": "choice",
      "choice": "no_change_to_boundary_and_spec_v3",
      "confidence": 0.97,
      "probabilities": {
        "no_change_to_boundary_and_spec_v3": 0.98,
        "bump_spec_to_v4": 0.0,
        "add_boundary_call": 0.01,
        "embed_attestation_in_spec": 0.01
      }
    },
    "q7_split": {
      "type": "choice",
      "choice": "bundle_then_attest_then_atelier_then_close",
      "confidence": 1.0,
      "probabilities": {
        "bundle_then_attest_then_atelier_then_close": 1.0,
        "all_in_one_pr": 0.0,
        "atelier_first": 0.0,
        "attest_first": 0.0
      }
    }
  },
  "usage": {
    "input_tokens": 3443,
    "output_tokens": 489
  }
}
```

</details>
