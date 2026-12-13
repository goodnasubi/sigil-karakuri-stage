# 0002: Karakuri 段 2 ブラウザバックエンド設計（描画・PSD 取り込み・適合宣言・境界の型）

- **状態**: 提案（[Issue #7](https://github.com/goodnasubi/sigil-karakuri-stage/issues/7)、2026-12-13）。
- **前提**: [ADR 0001](0001-karakuri-motion-spec-and-validation.md)（段 0）、段 1 仕様チェッカ（PR #5 マージ済み、`karakuri-spec` v1、[docs/spec-format.md](../spec-format.md)）。
- **判定の記録**: 判断点 1〜4 は理念・固定評価軸に照らし、typesafe-ai（モデル `jev-1.13.0`）で正式判定を実施済み（実施: クマ／Muse 系統、2026-12-13、Issue #7「ブロッカー解消」コメント）。本 ADR は 4 点すべてを判定結果どおり採用する。判定の入出力 JSON 全文を末尾の「付録: typesafe-ai 正式判定の記録」に残す。
- **範囲**: ADR のみ。実装は含まない。

## 背景

[ADR 0001](0001-karakuri-motion-spec-and-validation.md) 決定 7 により、Karakuri の段 2 は「ブラウザバックエンドで 1 キャラクターを動かす（MVP の核）」と定められている。段 1 では、Sigil ソースを正本とする決定的な仕様一覧 `karakuri-spec` v1 と SHA-256 ダイジェスト、静的検査・全域検査の 3 値結果（`verified` / `counterexample` / `unverified`）、`Float` 篩型による範囲外パラメータの拒否宣言が完成した。

段 2 の実装へ入る前に、ADR 0001 で未決・段 2 ADR 送りとしていた次の 4 点、および段 1 成果の受け取り方と段 2 実装の分割を確定する。

1. 描画の細部（WebGL かどうか、シェーダー）
2. PSD から取り込む範囲と、扱えない構造の拒否規則
3. 参照実装と許容誤差の宣言方法（仕様のどこに書くか）
4. 境界の呼び出し（`load`・`set_params`・`step`・`frame`）の具体的な型

本 ADR でも ADR 0001 の原則を維持する。**仕様が正本であり、実行部は交換可能なバックエンドとする。扱えない入力や環境は黙って近似・代替せず拒否して理由を出す（失敗は閉じる）。** また、「Live2D」互換は主張せず、moc3 等の既存独自形式の扱いはライセンス・公開状況の調査後に別 ADR で判断するため本 ADR では決めない。

## 決定 1　描画方式（WebGL2 最小構成・外部ライブラリ不使用）

- **採用**: `webgl2_minimal`（typesafe-ai 判定: 確率 0.78、confidence 0.71。次点 `canvas2d` 0.22）。
- **WebGL2 を直接使う**: 外部の 2D 描画ライブラリ（PixiJS 等）には依存しない。描画層を小さく保ち、将来の Sigil 実行部（ADR 0001 決定 4・段 5）への移行コストと挙動差異を抑える。
- **シェーダーの最小構成**:
  - **頂点シェーダー**: 境界の `frame()`（決定 4）が返す変形済みメッシュ頂点座標 `(x, y)` と UV 座標 `(u, v)` を受け取り、ビューポート変換のみを行って正規化デバイス座標（NDC）へ写像する。デフォーマの計算自体は境界内の変形評価で完結させ、シェーダー側に変形ロジックを分散させない。
  - **フラグメントシェーダー**: パーツに紐づくテクスチャのサンプリングと、パーツ不透明度（`opacity`）の乗算、通常アルファ合成（`SRC_ALPHA, ONE_MINUS_SRC_ALPHA`）のみを行う。非通常ブレンド、独自ポストエフェクト、カスタムシェーダーは段 2 の範囲外とする。
- **描画順**: `frame()` が返す描画指示の列（有効描画順の昇順）をそのまま順に描画する。深度バッファによる並び替えは行わない（重なり順の不変条件は仕様と検査器で担保する）。
- **未対応環境の拒否（失敗は閉じる）**: WebGL2 コンテキストを取得できない環境（非対応ブラウザ・GPU 無効化・コンテキスト喪失を含む）では、Canvas2D 等へ黙ってフォールバックせず、「WebGL2 未対応（描画不可）」として明示的に失敗させる。

根拠: Canvas2D の三角形アフィン近似はメッシュ変形のつなぎ目や精度に制約があり、WebGPU はフォールバック併用で実装と検証面が膨らむ。外部描画ライブラリはシーングラフの暗黙挙動を持ち込む。WebGL2 直接利用の最小シェーダー構成が、決定的・小規模・移行容易という理念に最も合う。

覆す条件: WebGL2 が主要実行環境（対象ブラウザ・Kagami）で保守不能または利用不可になったとき、あるいは段 5 の Sigil 実行部移行に伴い描画バックエンド仕様を刷新するとき。

## 決定 2　PSD 取り込みの範囲と拒否規則（厳格・最小・全体拒否）

- **採用**: `strict_minimal_reject`（typesafe-ai 判定: 確率 0.94、confidence 0.92。次点 `strict_with_bake_optin` 0.05）。
- **一方向・素材限定**: PSD の読み取りのみを行う。PSD への書き戻し・PSD 編集機能は範囲外とする。取り込み出力は、決定的なパーツ表（名前・位置・大きさ・描画順・不透明度・画像参照）と可逆画像素材（PNG）であり、仕様からは素材の SHA-256 ハッシュでのみ参照する。
- **取り込む範囲（最小）**:
  - 対象レイヤー種別: 表示状態（`visible == true`）のラスターレイヤーと表示状態のグループ（フォルダ）のみ。グループは階層・描画順を整理する構造用途に限り、オフスクリーン合成を伴う設定は許可しない。
  - 対象属性: レイヤー名（グループ階層を含めた一意パス）、位置 `(x, y)`、大きさ `(width, height)`、描画順（PSD レイヤー順から決定的に算出）、ラスターレイヤーの不透明度（`0.0`〜`1.0`、通常ブレンド Normal・塗り不透明度 `1.0`（100%）固定）、グループは Pass Through または Normal かつ不透明度・塗り不透明度ともに `1.0`（100%）固定、および 8-bit RGB/RGBA のピクセルデータ。
  - 決定性: 同一の PSD バイト列からは常に同一の画像素材バイト列・同一 SHA-256 ハッシュ・同一パーツ表を出力する（メタデータ時刻や非決定的圧縮に依存しない）。
- **拒否規則（黙って落とさない・取り込み全体を拒否）**:
  - 次のいずれかを含む PSD は、部分的な近似・焼き込み・無視・警告付き続行を一切行わず、**取り込み全体を拒否**する。拒否時は該当する**レイヤー名（グループパス含む）と拒否理由**を全件列挙して返す。
    - 非表示レイヤー・非表示グループ（`visible == false`）（予備差分レイヤー等を黙って落とすことも、意図せず表示パーツとして取り込むことも防ぐため）
    - 塗り不透明度が `1.0` 未満（100% 未満）のラスターレイヤー（ラスターレイヤーは通常の不透明度 `opacity` のみを扱い、塗り不透明度の見落としによる実効アルファ乖離を防ぐため）
    - 不透明度または塗り不透明度が `1.0` 未満（100% 未満）のグループ（グループ内をオフスクリーン合成した後に全体へ不透明度を掛ける挙動は、決定 1・決定 4 のフラットなパーツ単位 `DrawCommand` 描画では重なり部分のアルファを再現できないため）
    - レイヤーマスク、ベクトルマスク
    - クリッピングマスク
    - 調整レイヤー（トーンカーブ、色相・彩度等）
    - レイヤー効果（ドロップシャドウ、光彩、境界線等）
    - 通常以外のブレンドモード（乗算、スクリーン、オーバーレイ等）
    - スマートオブジェクト
    - テキストレイヤー、シェイプレイヤー、塗りつぶしレイヤー
    - 非対応カラーモード（RGB/RGBA 以外: CMYK、Lab、グレースケール等）および 8-bit 以外のビット深度
    - グループパスを含めたレイヤー名の重複、または幅・高さが 0 の空ラスターレイヤー
  - 入力破損・非対応 PSD バージョンも同様に理由付きで拒否する。

根拠: 扱えないレイヤー構造を黙って落としたり近似焼き込みしたりすると、「仕様と素材の意図が食い違ったまま動く」状態を生み、理念（扱えないものは黙って落とさず拒否して理由を出す）に反する。厳格・最小から始め、必要なら将来の別 ADR で対応構造を明示的に拡張する。

覆す条件: 実際のキャラクター制作運用（例: 「シジ」以降の制作）で、非表示レイヤー・マスク・グループ不透明度・特定のブレンドモードの取り込みが必須となり、決定的な仕様と検証規則を定義できる見通しが立ったとき（別 ADR で拡張する）。

## 決定 3　参照実装と許容誤差の宣言方法（仕様一覧 JSON 内へ統合）

- **採用**: `in_spec_json`（typesafe-ai 判定: 確率 0.90、confidence 0.87。次点 `separate_conformance_file` 0.09）。
- **仕様一覧 JSON 内の適合宣言節（`conformance`）**: `karakuri-spec` JSON の `spec` 内に `conformance` 節を必須欄として追加し、参照実装の識別子と許容誤差を宣言する。
  - `reference_impl`:
    - `name`: `String`（参照実装名。例: `"sigil-karakuri-ref"`）
    - `version`: `String`（参照実装の版）
    - `digest`: `String`（参照実装のソースまたは成果物の 64 文字小文字 16 進 SHA-256 ダイジェスト）
  - `tolerances`（各項目は `{"abs": Float, "rel": Float}`。いずれも有限かつ `>= 0.0`）:
    - `vertex_position`: 変形済み頂点座標 `(x, y)` の許容誤差
    - `parameter_value`: パラメータ値（入力写像結果を含む）の許容誤差
    - `physics_output`: 物理出力（変位・速度・加速度）の許容誤差（段 2 で枠を固定し、段 3 以降の物理適合でも同一形式を使う）
    - `draw_order`: 有効描画順 `effective_draw_order` の許容誤差（前後関係の順序一致は別途必須）
- **ダイジェスト対象と整合検査**: `conformance` 節は `spec` の一部として SHA-256 ダイジェストの計算対象に含める。バックエンドは `load` 時に仕様ダイジェストを再計算して照合し、宣言と異なる組を拒否する。
- **適合試験の判定規則**:
  - 適合試験は `karakuri-spec` JSON 内の `conformance` 節だけを読んで判定する。テストコード側への許容誤差のハードコードや、バックエンド側の自己申告値は使わない。
  - 各数値要素（実測値 $a$、参照値 $r$）について $|a - r| \le \text{abs} + \text{rel} \cdot |r|$ を満たすことを合格条件とする。$a$ または $r$ が非有限（`NaN`, `±Infinity`）の場合は許容誤差に関わらず無条件で不合格とする。
  - パーツの描画順（決定 4 のタイブレーク規則を含む `commands` の列の順序）および参照する `asset_sha256` は完全一致を要求する。
- **`karakuri-spec` の版上げ**: [docs/spec-format.md](../spec-format.md) §1 の版管理規則（必須欄追加・ダイジェスト対象変更は版を上げる）に従い、`conformance` 節・共通固定刻み `step_dt`（決定 4）・段 2 描画に必要なメッシュ UV とパーツ不透明度を導入する仕様一覧は `version: 2` とする。`version: 1` を黙って拡張しない。

根拠: 許容誤差を別ファイルやテスト定数へ逃がすと、仕様本体との乖離や差し替えをダイジェストで検知できない。仕様一覧 JSON 自体に統合してダイジェスト対象にすることで、「どの参照実装に対してどの誤差まで許すか」も仕様の正本・レビュー対象として一元化できる。

覆す条件: 複数の異なる実行環境ごとに別の許容誤差プロファイルを切り替える運用が不可避になったとき（その場合もダイジェストで紐づく形式を別 ADR で定義する）。

## 決定 4　境界の呼び出しの具体的な型（型付き・名前付き・描画分離）

- **採用**: `typed_result_named_params`（typesafe-ai 判定: 確率 1.00、confidence 1.00）。
- **境界の基本原則**:
  - 境界の呼び出しは `load`・`set_params`・`step`・`frame` の 4 つに固定する。
  - 暗黙の型変換、位置依存の平坦配列、未型付け JSON 文字列の丸投げを行わない。
  - **二重防御（外側を信用しない）**: 境界の外側（Sigil チェッカ・制御層）で検査済みの値であっても、境界の内側で必ず再検査し、違反があれば理由付きのエラーで拒否する。
- **固定刻みの宣言場所（`spec.step_dt`）**:
  - `karakuri-spec` v2 の `spec` 直下に必須欄 `step_dt: Float`（有限かつ `> 0.0`）を定義し、`step(handle, dt)` が照合する唯一の固定刻みとする。
  - `physics: []`（物理を使わない仕様）であっても `spec.step_dt` は必須であり、複数物理を定義する場合は全要素で `physics[i].dt == spec.step_dt` を静的検査（チェッカ）および `load()` の双方で強制する。これにより、物理の有無や個数に関わらず `step` の受理条件と `InvalidDeltaTime(expected, actual)` の `expected` が常に一意に定まる。
- **4 つの呼び出しの型と契約**:

| 呼び出し | 入力の型 | 戻り値の型 | 境界内側の検査と契約 |
|---|---|---|---|
| `load` | `(spec: KarakuriSpecV2, assets: Map<AssetId, AssetBlob>)` | `Result<Handle, LoadError>` | `format == "karakuri-spec"`・`version == 2` を確認。正規 JSON の SHA-256 を再計算して `digest` と照合。`conformance` 節および `spec.step_dt`（有限かつ `> 0.0`、全 `physics[].dt == spec.step_dt`）の妥当性、全パーツ参照素材の欠落なし、各素材バイト列の SHA-256 一致、仕様内部参照の整合を検査。違反時は理由付き `LoadError` で拒否し `Handle` を発行しない |
| `set_params` | `(handle: Handle, params: Map<ParamId, Float>)` | `Result<(), ParamError>` | 未知の `ParamId`、非有限値（`NaN`, `±Infinity`）、仕様宣言 `[min, max]` 範囲外をすべて検査。**1 件でも違反があれば部分適用せず直前の有効状態を維持**し、拒否の事実・対象 `ParamId`・値・許容範囲を拒否ログへ記録した上で `Err(ParamError)` を返す |
| `step` | `(handle: Handle, dt: Float)` | `Result<(), StepError>` | `dt` が有限かつ `dt == spec.step_dt` と厳密一致することを検査（可変刻み・`dt <= 0`・`spec.step_dt` 不一致は状態を進めず `Err(StepError::InvalidDeltaTime(expected: spec.step_dt, actual: dt))` で拒否）。段 2 では物理の揺れ本体は段 3 に送るが、固定刻み検査とステップ進行の契約を境界に固定する |
| `frame` | `(handle: Handle)` | `Result<FrameDrawList, FrameError>` | 現在の有効パラメータからデフォーマ木（変換・ワープ）を評価し、**描画そのものは含まない**純粋な描画指示の列 `FrameDrawList` を返す。評価結果に非有限値が生じた場合は描画指示を出さず `Err(FrameError)` で失敗を閉じる |

- **主なデータ型・エラー型の定義**:
  - `AssetBlob`: `{ bytes: Uint8Array, sha256: String }`（`load` 内で `bytes` の SHA-256 を再計算し、`sha256` および仕様内 `assets[id].sha256` の両方と一致確認する）。
  - `FrameDrawList`: `{ spec_digest: String, step_count: Int, commands: Array<DrawCommand> }`（`commands` は次の全順序タイブレーク規則で昇順に整列済みとし、段 2-1 の Sigil 参照実装と段 2-3 のブラウザバックエンドで同一規則を共有する: ①第一キー `effective_draw_order` 昇順 → ②第二キー 仕様の基準 `parts[].draw_order` 昇順（パーツ間で一意） → ③第三キー `part_id` の UTF-8 バイト辞書順昇順）。
  - `DrawCommand`: `{ part_id: String, asset_id: String, asset_sha256: String, draw_order: Float, opacity: Float, vertices: Array<[Float, Float]>, uvs: Array<[Float, Float]>, triangles: Array<[Int, Int, Int]> }`。
  - `LoadError`: `UnsupportedFormat` / `UnsupportedVersion` / `DigestMismatch` / `MissingAsset` / `AssetHashMismatch` / `InvalidConformance` / `InvalidSpec`（いずれも対象 ID・期待値・実測値または理由文字列を持つ）。
  - `ParamError`: `InvalidHandle` / `ParamViolations(Array<{ param_id: String, kind: "unknown" | "non_finite" | "out_of_range", value: Float?, min: Float?, max: Float? }>)`。
  - `StepError`: `InvalidHandle` / `InvalidDeltaTime(expected, actual)` / `NonFiniteState(reason)`。
  - `FrameError`: `InvalidHandle` / `NonFiniteOutput(part_id, detail)`。
- **描画との分離**: 決定 1 の WebGL2 レンダラは `FrameDrawList` と `assets` だけを入力としてキャンバスへ描画する。これにより、適合試験（決定 3）は WebGL2 や画面描画に依存せず、`frame()` の出力を Sigil 参照実装の出力と直接・決定的に比較できる。

根拠: 名前付きの型・`Result` 戻り値・描画指示の分離により、パラメータ順の取り違えを防ぎ、範囲外拒否と拒否記録（ADR 0001 決定 3）を境界契約として強制でき、かつ参照実装との適合試験を純粋なデータ比較として自動化できる。

覆す条件: 実測で `Map<ParamId, Float>` や `FrameDrawList` の割り当てが 60 FPS（16.6 ms/フレーム）の予算を圧迫すると証明されたとき（その場合も名前解決と再検査・描画分離の契約を保ったまま、事前ハンドル解決やバッファ再利用へ最適化する別 ADR を出す）。

## 段 1 成果の受け取り方

段 2 は段 1（PR #5）の成果を次のように受け取り、二重管理や手作業の変換を持ち込まない。

1. **決定的な仕様一覧（`karakuri-spec`）と SHA-256 ダイジェスト**:
   - 段 1 の `karakuri-spec` v1 の正規化規則（キー UTF-8 バイト辞書順・compact JSON・`-0.0` → `0.0`・`digest` 除外で SHA-256 算出）をそのまま継承し、`conformance` 節・共通固定刻み `step_dt`・描画に必要な最小属性（メッシュ UV・パーツ不透明度）を加えた `karakuri-spec` v2 を定義する。
   - 段 1 の書き出し器（`sigil/karakuri/export.sigil`）を v2 対応へ更新し、ブラウザバックエンドの `load()` は同じ正規化手順で SHA-256 を再計算して `digest` を検証する。
2. **静的検査・全域検査の 3 値結果（`karakuri-check-result` v1）**:
   - プレビュー起動および CI 適合試験の前段ゲートとして段 1 仕様チェッカを実行し、`verdict == "verified"`（終了コード `0`）の仕様だけを段 2 へ通す。
   - `verdict == "counterexample"`（終了コード `1`）および `verdict == "unverified"`（終了コード `2`）の仕様は実行を拒否する。
   - `verified` であっても有限点検査であるため `has_unverified_scope: true` を持つ。段 2 のプレビュー UI およびログでは、未検証範囲が存在する事実を隠さず表示する。
3. **範囲外パラメータの拒否宣言（Sigil `Float` 篩型と `parameters[].min/max`）**:
   - 正本 Sigil モジュールの `Float` 篩型宣言から書き出された `parameters[].min/max` を、そのままブラウザバックエンドの `set_params()` の再検査規則として使用する。
   - 外側（入力写像・UI スライダ）が範囲内に収めても、境界内側の `set_params()` で範囲外・NaN・未知パラメータを原子拒否し、拒否ログを記録する。

## 段 2 実装の分割（PR の段割り・順序・依存）

段 2 は小さな PR を順に積み上げる。各 PR は単一責務とし、先行 PR の完了後に後続へ進む（2-2 のみ 2-1 の素材ハッシュ表形式が確定していれば並行可）。

| 段割り | 内容 | 依存 | 主な完了確認 |
|---|---|---|---|
| **2-1** | `karakuri-spec` v2 拡張と Sigil 参照実装（`frame` 評価出力） | 本 ADR（0002） | `docs/spec-format.md` の v2 更新（`conformance` 節・必須 `step_dt` と全 `physics[].dt == spec.step_dt` 検査・UV・不透明度）、書き出し器・チェッカの v2 対応（v1 拒否含む）、タイブレーク規則（`effective_draw_order` → 基準 `draw_order` → `part_id`）に従い `FrameDrawList` 相当を決定的に出力する Sigil 参照実装とテスト |
| **2-2** | PSD 取り込みツール（厳格・最小・全体拒否） | 2-1（素材ハッシュ表の形式） | 表示状態のラスターレイヤー・グループのみの決定的取り込み（PNG＋パーツ表＋SHA-256）、および非対応構造（非表示レイヤー／グループ・ラスター塗り不透明度 `< 1.0`・グループ不透明度 `< 1.0`・マスク・クリッピング・調整レイヤー・レイヤー効果・非通常ブレンド・スマートオブジェクト等）ごとの全体拒否＋レイヤー名・理由出力テスト |
| **2-3** | ブラウザバックエンド境界（`load`・`set_params`・`step`・`frame`）と変形評価 | 2-1 | 4 つの境界 API と変換・ワープデフォーマ評価の実装。ダイジェスト不一致・素材欠落/ハッシュ不一致・範囲外/NaN/未知パラメータの原子拒否と拒否記録・`spec.step_dt` 違反・非有限出力拒否・`effective_draw_order` 同点時のタイブレーク整列の単体テスト |
| **2-4** | 適合試験（参照実装との自動比較・CI 組み込み） | 2-1、2-3 | `conformance` 節のみを読み、Sigil 参照実装とブラウザバックエンド `frame()` の出力を比較する自動試験。正常系合格に加え、許容誤差超過・描画順入替・NaN 出力の意図的破壊ケースが不合格になること |
| **2-5** | WebGL2 最小レンダラと「シジ」1 キャラクター動作プレビュー（MVP 統合） | 2-2、2-3、2-4 | `FrameDrawList` を描画する最小 WebGL2 レンダラ（外部ライブラリ不使用・WebGL2 非対応環境での明示的失敗）、キャラクター「シジ」の PSD 素材＋段 1 `verified` 仕様でのブラウザ動作、未検証範囲の表示、段 2 完了条件（ADR 0001 決定 7）の一気通貫確認 |

## 範囲外・本 ADR で決めないこと

- **既存独自形式（moc3 等）**: Live2D 互換は主張しない。moc3 等の取り込み・書き出しはライセンス・公開状況の調査後に別 ADR で判断する（ADR 0001 決定 6）。
- **リポジトリのライセンス**: 所有者の判断事項であり、本 ADR では決めない（ADR 0001 決定 6）。
- **段 3 以降の機能**: 物理の揺れ本体（バネ積分の実行・物理適合試験）、表情・モーション、口パク、顔追従入力は段 3。Atelier 連携と forge-attest 出所証明は段 4。Kagami／ネイティブへの Sigil 実行部展開は段 5。

## 影響

- 段 2 の実装 PR（2-1〜2-5）は本 ADR の決定 1〜4 および分割順序に従う。決定を変える場合は先に ADR の追補 PR を出す。
- `karakuri-spec` は段 2-1 で `version: 2` へ上がる。段 1 チェッカおよび書き出し器も 2-1 で v2 へ更新し、版不一致の仕様は常に「未検証」または `LoadError::UnsupportedVersion` で閉じる。
- ブラウザバックエンドは `FrameDrawList` と WebGL2 レンダラを分離するため、ヘッドレス環境（CI）でも参照実装との適合試験を決定的に実行できる。

---

## 付録: typesafe-ai 正式判定の記録

- **実施日**: 2026-12-13（JST）
- **実施者**: クマ（Muse 系統、判定済み環境）
- **モデル**: `jev-1.13.0`
- **元記録**: [Issue #7 コメント（ブロッカー解消）](https://github.com/goodnasubi/sigil-karakuri-stage/issues/7)

| 判断点 | 採用選択肢 | 確率 | confidence | 次点 |
|---|---|---|---|---|
| 1. 描画方式（`q1_drawing`） | `webgl2_minimal` | 0.78 | 0.71 | `canvas2d` (0.22) |
| 2. PSD 取り込み範囲と拒否規則（`q2_psd_scope`） | `strict_minimal_reject` | 0.94 | 0.92 | `strict_with_bake_optin` (0.05) |
| 3. 参照実装と許容誤差の宣言（`q3_tolerance_declaration`） | `in_spec_json` | 0.90 | 0.87 | `separate_conformance_file` (0.09) |
| 4. 境界の型（`q4_boundary_types`） | `typed_result_named_params` | 1.00 | 1.00 | なし (0.00) |

<details><summary>判定入力 JSON（karakuri-stage2-adr-20261213-input.json）</summary>

```json
{
  "state": "Karakuri (sigil-karakuri-stage) 段2 ADR の判断点1〜4を決める。段2はブラウザバックエンドで1キャラクターを動かすMVP。段1完了済み: 決定的な仕様一覧 karakuri-spec v1 とSHA-256ダイジェスト、静的検査・全域検査の3値結果(検証済み/反例あり/未検証)、範囲外パラメータ拒否宣言(Float篩型確認済み)。\n理念・評価軸(固定): (1)仕様が正本、実行部は交換可能バックエンド。検証判定ロジックはバックエンド非依存、描画・変形実行だけを境界内側に閉じ込める。(2)宣言した可動範囲で絵が崩れたら通さない。扱えないものは黙って落とさず拒否して理由を出す(失敗は閉じる)。(3)人間が不幸にならない: 人間はパラメータ範囲と破綻条件だけレビューし、見た目の良さは人間の判断に残す。運用負担・手戻り・将来のSigil実行部への移行コストを増やさない。(4)Live2D互換はうたわない、moc3等はライセンス調査後に別ADR。(5)小さく決定的に: 同じ入力から同じ出力、適合試験で測れること、段2の範囲を膨らませない。",
  "questions": {
    "q1_drawing": {
      "type": "choice",
      "question": "判断点1: 段2ブラウザバックエンドの描画方式(WebGLかどうか、シェーダー)をどう決めるか",
      "criteria": {
        "webgl2_minimal": "WebGL2を直接使い、頂点シェーダーでメッシュ頂点変形(デフォーマ適用結果の座標)を、フラグメントはテクスチャ貼付と通常アルファ合成のみの最小構成にする。外部描画ライブラリに依存しない。WebGL2が無い環境は黙って代替せず、未対応として明示的に失敗させる",
        "canvas2d": "Canvas2Dでパーツ画像を描画し、メッシュ変形は三角形ごとのアフィン変換で近似する。シェーダーは使わない",
        "webgpu_first": "WebGPUを第一とし、コンピュート/レンダーシェーダーで変形と描画を行う。未対応ブラウザ向けにWebGL2フォールバックも併せて作る",
        "webgl_library": "WebGL基盤の既存2D描画ライブラリ(PixiJS等)を採用し、そのシーングラフ/メッシュ機能に描画を委ねる"
      }
    },
    "q2_psd_scope": {
      "type": "choice",
      "question": "判断点2: PSDから取り込む範囲と、扱えない構造の拒否規則をどう決めるか",
      "criteria": {
        "strict_minimal_reject": "厳格・最小: ラスターレイヤーとグループ(名前・位置・大きさ・描画順・画像)だけ取り込む。通常ブレンド・不透明度のみ許容し、マスク・クリッピング・調整レイヤー・レイヤー効果・非通常ブレンド・スマートオブジェクト等は、黙って落とさず取り込み全体を拒否して対象レイヤー名と理由を出す。素材はハッシュ参照、一方向のみ",
        "broad_approximate": "広く取り込み近似する: ブレンドモード・マスク・クリッピング等も可能な範囲で焼き込み/近似して取り込み、扱えないものは警告を出して落として続行する",
        "flatten_only": "グループごとに1枚へ平坦化して取り込む。レイヤー単位のパーツ分けはPSDからは行わず、仕様側で定義する",
        "strict_with_bake_optin": "厳格・最小を既定としつつ、マスクやブレンドは利用者が明示指定した場合に限り画像へ焼き込んで取り込む。指定なしの扱えない構造は全体拒否+理由提示"
      }
    },
    "q3_tolerance_declaration": {
      "type": "choice",
      "question": "判断点3: 参照実装と許容誤差の宣言方法(仕様のどこに書くか)をどう決めるか",
      "criteria": {
        "in_spec_json": "仕様一覧 karakuri-spec JSON の中に適合宣言の節を持ち、参照実装の識別子(名前・版・ダイジェスト)と許容誤差(頂点座標・パラメータ・物理出力ごとの絶対/相対誤差)を宣言する。ダイジェスト対象に含め、バックエンドは宣言と違う組を拒否する。適合試験はこの宣言だけを読んで判定する",
        "separate_conformance_file": "仕様とは別の適合宣言ファイル(conformance.json)に参照実装と許容誤差を書き、仕様ダイジェストで対応付ける",
        "adr_and_test_constants": "ADR本文と適合試験コード内の定数として許容誤差を固定し、仕様一覧には書かない",
        "backend_self_declare": "各バックエンドが自らの許容誤差を自己申告し、試験は申告値で判定する"
      }
    },
    "q4_boundary_types": {
      "type": "choice",
      "question": "判断点4: 境界の呼び出し load・set_params・step・frame の具体的な型をどう決めるか",
      "criteria": {
        "typed_result_named_params": "型付きで小さく固定: load(spec: karakuri-spec JSON+素材ハッシュ表) -> Result<Handle, LoadError>(ダイジェスト不一致・未対応版・素材欠落は理由付き拒否)、set_params(handle, 名前→Floatの表) -> Result<(), ParamError>(未知の名前・範囲外・NaNは拒否し記録、部分適用しない)、step(handle, 固定刻み) -> Result<(), StepError>(仕様宣言の刻み以外は拒否)、frame(handle) -> 描画指示の列(パーツごとの変形済み頂点・描画順・素材ハッシュ参照。描画そのものは含まない)。境界外で検査済みでも内側で再検査する",
        "untyped_json_strings": "全呼び出しをJSON文字列の入出力とし、型の検査は各バックエンド実装に委ねる",
        "positional_arrays": "set_paramsは仕様のパラメータ順のFloat配列、frameは頂点座標の平坦なFloat配列を返す位置依存の型にする。名前は境界で扱わない",
        "direct_render_frame": "frame()が描画指示ではなく実際にキャンバスへ描画まで行い、戻り値は成否のみとする"
      }
    }
  }
}
```

</details>

<details><summary>判定出力 JSON（karakuri-stage2-adr-20261213-output.json）</summary>

```json
{
  "model": "jev-1.13.0",
  "answers": {
    "q1_drawing": {
      "type": "choice",
      "choice": "webgl2_minimal",
      "confidence": 0.71,
      "probabilities": {
        "webgl2_minimal": 0.78,
        "canvas2d": 0.22,
        "webgpu_first": 0.0,
        "webgl_library": 0.0
      }
    },
    "q2_psd_scope": {
      "type": "choice",
      "choice": "strict_minimal_reject",
      "confidence": 0.92,
      "probabilities": {
        "strict_minimal_reject": 0.94,
        "broad_approximate": 0.0,
        "flatten_only": 0.01,
        "strict_with_bake_optin": 0.05
      }
    },
    "q3_tolerance_declaration": {
      "type": "choice",
      "choice": "in_spec_json",
      "confidence": 0.87,
      "probabilities": {
        "in_spec_json": 0.9,
        "separate_conformance_file": 0.09,
        "adr_and_test_constants": 0.01,
        "backend_self_declare": 0.0
      }
    },
    "q4_boundary_types": {
      "type": "choice",
      "choice": "typed_result_named_params",
      "confidence": 1.0,
      "probabilities": {
        "typed_result_named_params": 1.0,
        "untyped_json_strings": 0.0,
        "positional_arrays": 0.0,
        "direct_render_frame": 0.0
      }
    }
  },
  "usage": {
    "input_tokens": 2211,
    "output_tokens": 251
  }
}
```

</details>
