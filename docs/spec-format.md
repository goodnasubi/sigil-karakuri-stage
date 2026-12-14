# Karakuri 仕様一覧 JSON 形式（`karakuri-spec`）

ADR 0001（決定 1〜3）および ADR 0002（決定 3・4）に基づき、Sigil の動き仕様モジュール（正本）から決定的に書き出す機械可読な仕様一覧 JSON の形式（現行 `version: 3`）、仕様チェッカの入出力・終了コード、および Sigil 参照実装の出力形式を定義する。

## 1. トップレベル構造と版番号

仕様一覧 JSON は次の 4 欄を持つ JSON オブジェクトである。

```json
{
  "digest": "<64文字小文字16進のSHA-256>",
  "format": "karakuri-spec",
  "spec": { ... },
  "version": 3
}
```

| 欄 | 型 | 説明 |
|---|---|---|
| `format` | `String` | 固定値 `"karakuri-spec"` |
| `version` | `Int` | 形式の版番号（現行 `3`） |
| `digest` | `String` | `digest` 欄を除いた正規 JSON の SHA-256（64 文字小文字 16 進数） |
| `spec` | `Object` | 動き仕様本体（§3） |

### 版番号 `karakuri-spec` の上げ方

- 後方互換性を壊す変更（必須欄の追加・削除、型や意味の変更、デフォーマ評価式・物理積分法・伸び率定義の変更、ダイジェスト計算対象の変更）を行うときは `version` を 1 上げる。
- `version: 2` では、`spec.conformance` 節、`spec.step_dt`、`meshes[].uvs`、`parts[].opacity` を必須欄として追加した。`version: 1` は黙って拡張・変換しない。
- `version: 3`（段 3-2。ADR 0003 決定 2・5）では、`spec.expressions`・`spec.motions` を必須欄として追加した（空配列は可）。物理（3-1）は v2 のまま入れ、版は上げなかった。口パク・顔追従は既存の `input_mappings` と入力名で表すので、これ以降の段で版を再度上げない。**v2 は黙って拡張・変換しない**（読み込みは `UnsupportedVersion`、チェッカは未検証）。移行は書き出し器（Sigil の仕様モジュール）の再実行で、`expressions`・`motions` を宣言した v3 を出し直す。
- チェッカおよび参照実装は既知の `format`（`"karakuri-spec"`）と対応する `version`（現行 `3`）だけを受け付ける。`version: 1`・`version: 2` を含む未知の形式・版は通さず「未検証」（理由: 版不一致、終了コード 2）として拒否する。

## 2. SHA-256 ダイジェストの対象範囲と計算方法

1. **対象範囲**: `digest` 欄を除いたトップレベルオブジェクト `{"format":"karakuri-spec","spec":{...},"version":3}`。`spec.conformance` 節・`spec.step_dt`・`meshes[].uvs`・`parts[].opacity` を含む `spec` 全体がダイジェスト計算対象である。
2. **決定的正規化**:
   - 空白・改行を入れない（compact JSON）。
   - すべての JSON オブジェクトのキーを UTF-8 バイト辞書順に並べる（`format` < `spec` < `version`、および `spec` 内部の全オブジェクトも再帰的に辞書順）。
   - 浮動小数点数の負のゼロ（`-0.0`）は `0.0` に正規化し、Sigil 標準ライブラリ `json.stringify` の決定的文字列表現を使う。
3. **ダイジェスト計算**: 正規化後の UTF-8 バイト列に対して SHA-256（`std.crypto.sha256`）を計算し、64 文字の小文字 16 進文字列にする。
4. **一致検証**:
   - 書き出し器（`sigil/karakuri/export.sigil`）は同じ正規化手順で `digest` を計算して出力するため、同じ仕様からは常に同一の JSON とダイジェストが出る。
   - チェッカ（`sigil/karakuri/checker.sigil`）および参照実装（`sigil/karakuri/reference.sigil`）は入力 JSON の `format`・`version`・`spec` から同じ正規 JSON を再構成して SHA-256 を再計算し、`digest` 欄と照合する。
   - `digest` の欠落、形式不正（64 文字小文字 16 進でない）、または再計算値との不一致がある場合は、仕様検査・評価へ進まず **「未検証」（理由: ダイジェスト不一致）** として拒否し、**終了コード 2** で終了する。

## 3. `spec` の欄一覧

| 欄 | 型 | 必須 | 内容 |
|---|---|---|---|
| `name` | `String` | 必須 | 仕様名（空文字不可） |
| `assets` | `Array<Asset>` | 必須 | 素材のハッシュ表（`id`, `sha256`）。v1 の形式をそのまま継承 |
| `parameters` | `Array<Parameter>` | 必須 | パラメータ定義一覧 |
| `input_mappings` | `Array<InputMapping>` | 必須 | 入力からパラメータへの区分線形写像一覧 |
| `meshes` | `Array<Mesh>` | 必須 | メッシュ（頂点・UV・三角形）一覧 |
| `deformers` | `Array<Deformer>` | 必須 | デフォーマ木（`transform` / `warp`）一覧 |
| `parts` | `Array<Part>` | 必須 | パーツ（素材・メッシュ・デフォーマ・描画順・不透明度）一覧 |
| `expressions` | `Array<Expression>` | 必須（v3） | 表情（パラメータ値の組）一覧。空可。§3.7a |
| `motions` | `Array<Motion>` | 必須（v3） | モーション（ステップ番号でキーを打つトラック）一覧。空可。§3.7a |
| `step_dt` | `Float` | 必須 | 共通の固定時間刻み（有限かつ `> 0.0`、`physics: []` でも必須） |
| `physics` | `Array<Physics>` | 必須 | 減衰付きバネ物理の一覧（全要素で `dt == spec.step_dt`） |
| `invariants` | `Invariants` | 必須 | 破綻条件（伸び率上限・重なり順不変条件） |
| `validation` | `ValidationConfig` | 必須 | 全域検査のサンプリング設定 |
| `conformance` | `Conformance` | 必須 | 適合宣言（参照実装識別子・許容誤差） |

### 3.1 `assets[]`

v1 の形式をそのまま継承する。

- `id`: `String`（空不可、一意）
- `sha256`: `String`（64 文字小文字 16 進数）

### 3.2 `parameters[]`

- `id`: `String`（空不可、一意）
- `type`: `String`（`"Float"` のみ）
- `min`: `Float`（有限）
- `max`: `Float`（有限、`min <= max`）
- `default`: `Float`（有限、`min <= default <= max`）
- `unit`: `String`（例: `"deg"`, `"ratio"`, `"px"`）

### 3.3 `input_mappings[]`

- `id`: `String`（空不可、一意）
- `input_name`: `String`（空不可）
- `input_min`: `Float`（有限）
- `input_max`: `Float`（有限、`input_min <= input_max`）
- `target_param_id`: `String`（`parameters` に存在すること）
- `keys`: `Array<{"input": Float, "value": Float}>`（2 点以上、`input` が狭義単調増加で `[input_min, input_max]` を覆うこと）

#### 入力の適用（段 3-3。ADR 0003 決定 3・4）

入力写像は、入力名（例: `mouth_open_level` = 口の開き度 `[0, 1]`、`pointer_x`・`pointer_y` = 画面上のマウス位置を `[-1, 1]` に正規化した値、`camera_head_x` = トラッカーが出した数値）を駆動先パラメータの値へ、`keys` の区分線形補間で写す。入力源（マイク・カメラ・マウスのアダプタ）は本仕様の範囲外で、層が受け取るのは**有限な数値だけ**（音声・映像のバイト列は受け取らない）。

- 適用は境界の外側の層（`browser/karakuri-input.mjs`）が行い、結果を呼び出し側が `set_params` に渡す。境界の 4 呼び出しと版（v3）は変えない。
- **拒否は原子的**: 未知の入力名・非有限・数値でない値・`[input_min, input_max]` 外・同じ駆動先へ写る入力の同時指定（`target_conflict`）が 1 つでもあれば、どの値も適用せず、違反を全件列挙して返し、拒否ログ（最大 1024 件）に残す。
- **静的検査**: 入力写像の駆動先が物理の駆動先なら、チェッカは `input_mapping_targets` の反例（`input_mapping_physics_driven`）を返し、ブラウザの `load` は `InvalidSpec` で拒否する（物理の駆動先は他のどの駆動とも排他）。キーが入力範囲を覆わない写像は既存の `input_mapping_range`（`mapping_uncovered_range` / `mapping_out_of_range`）で反例になる。
- 優先順位（既定値 < 表情 < 入力写像 < モーション）は §3.7a のとおり。

### 3.4 `meshes[]`

- `id`: `String`（空不可、一意）
- `vertices`: `Array<[Float, Float]>`（3 頂点以上、全座標が有限）
- `uvs`: `Array<[Float, Float]>`（必須、`vertices` と同数、全座標が有限）
- `triangles`: `Array<[Int, Int, Int]>`（1 三角形以上、全インデックスが `0 <= idx < vertices.len()`、3 頂点が相異なり基準辺長 `> 0`）

### 3.5 `deformers[]`

- `id`: `String`（空不可、一意）
- `kind`: `String`（`"transform"` または `"warp"`）
- `parent_id`: `String`（ルートは `""`、それ以外は `deformers` に存在し循環しないこと）
- `param_id`: `String`（`parameters` に存在すること）
- `transform_keys`: `Array<TransformKey>`（`kind == "transform"` のとき 2 点以上、`param` 狭義単調増加）
  - 各要素: `{"param": Float, "tx": Float, "ty": Float, "rot_deg": Float, "sx": Float, "sy": Float, "dz": Float}`
  - 評価順: 頂点に対し、そのパーツのデフォーマから親へ遡って順に適用する。変換デフォーマは拡縮 `(sx, sy)` → 回転 `rot_deg` → 平行移動 `(tx, ty)` の順に適用し、描画順へ `dz` を加算する。
- `warp_grid`: `WarpGrid | null`（`kind == "warp"` のときオブジェクト必須、`"transform"` のとき `null`）
  - `x_min`, `x_max`, `y_min`, `y_max`: `Float`（`x_min < x_max`, `y_min < y_max`）
  - `keys`: `Array<{"param": Float, "offsets": [[dx00,dy00],[dx10,dy10],[dx01,dy01],[dx11,dy11]]}>`（2 点以上、`param` 狭義単調増加、4 制御点の双線形補間変位）

### 3.6 `parts[]`

- `id`: `String`（空不可、一意）
- `asset_id`: `String`（`assets` に存在すること）
- `asset_hash`: `String`（64 文字小文字 16 進数、かつ `assets[asset_id].sha256` と一致すること）
- `mesh_id`: `String`（`meshes` に存在すること）
- `deformer_id`: `String`（`""` または `deformers` に存在すること）
- `draw_order`: `Float`（有限、パーツ間で一意）
- `opacity`: `Float`（必須、有限かつ `0.0 <= opacity <= 1.0`）

### 3.7 `step_dt` と `physics[]`

- `spec.step_dt`: `Float`（必須、有限かつ `> 0.0`）。`physics: []` でも必須。
- `physics[]`:
  - `id`: `String`（空不可、一意）
  - `model`: `String`（`"damped_spring"` 固定）
  - `integrator`: `String`（`"semi_implicit_euler"` 固定）
  - `dt`: `Float`（固定時間刻み、`dt > 0.0` かつ `dt == spec.step_dt` 必須）
  - `mass`: `Float`（`> 0`）
  - `stiffness`: `Float`（`> 0`）
  - `damping`: `Float`（`> 0`）
  - `input_param_id`: `String`（`parameters` に存在すること）
  - `input_gain`: `Float`（有限）
  - `target_param_id`: `String`（`parameters` に存在すること）
  - `max_displacement`, `max_velocity`, `max_acceleration`: `Float`（いずれも `> 0`）

#### 積分の意味（段 3-1 追補。ADR 0003 決定 1）

- **駆動先の排他**: 1 つのパラメータを `target_param_id` にできる物理は 1 つだけ（重複は反例 `physics_target_duplicate`）。`input_param_id == target_param_id` も不可（`physics_target_is_input`）。駆動先のパラメータは物理の変位 `x` そのもので、外部から `set_params` で設定できない（バックエンドは違反種別 `physics_driven` で拒否する）。
- **入力の読み取り**: ステップ `n`（0 始まり）では、物理を仕様に宣言された順に処理するが、入力 `u` は**ステップ開始時点のパラメータ値の写し**から読む。物理 A の駆動先を物理 B の入力にした連鎖では、B は 1 ステップ前の A の変位を読む（宣言順に依らない）。
- **式と飽和の順序**（半陰的オイラー）: `a_raw = ((0 - k) * x - c * v + g * u) / m`、`a = clamp(a_raw, ±max_acceleration)`、`v = clamp(v + dt * a, ±max_velocity)`、`x = clamp(x + dt * v, ±max_displacement)`。この順（加速度 → 速度 → 変位）と演算順は参照実装・ブラウザバックエンド・チェッカで同じ。
- **飽和の記録**: 飽和前の値の絶対値が上限を**厳密に超える**ときだけ飽和とし、ステップ番号・物理 ID・上限の種別（`max_acceleration` / `max_velocity` / `max_displacement`）を記録する。
- **非有限は閉じて失敗**: いずれかの値が `NaN`・`±Infinity` になったら、そのステップの状態は進めず（原子的）`NonFiniteState` で失敗する。
- **初期値**: 初期状態は `x = 0`・`v = 0`。駆動先の最初のステップ前の値は宣言された `default`（`x` が 0 でない `default` を持つ駆動先は、最初のステップで `x` に置き換わる。現時点の制約）。
- **チェッカの判定は飽和前の値**（レビュー注記 1）: 上限検査は飽和（クランプ）を入れずに積分した値が上限を超えるかを見る。実行部は同じ式・順序で飽和させ記録するので、チェッカが反例を出したステップで実行部も同じ上限を飽和させる（試験で固定）。
- **変位の範囲の部分集合**（レビュー注記 2）: `[-max_displacement, +max_displacement]` が駆動先パラメータの `[min, max]` に収まらなければ反例 `physics_displacement_range`（非対称な範囲も区間で判定する）。ロードでも同じ規則で `InvalidSpec` とする。

- **固定入力列の静止値**: `impulse_max` は最初のステップで入力パラメータの `max`、以降は**静止値**（`0` を入力パラメータの宣言範囲 `[min, max]` に収めた値。範囲が `0` を含むなら `0`）。範囲が `0` を含まない仕様でも、入力はつねに宣言範囲内で `set_params` に受理される。チェッカ・参照実装・適合ハーネスで同じ定義（列の定義で揃える方針。仕様に「範囲は 0 を含む」という新たな制約は足さない）。
- **物理記録の定義（ADR 0003 決定 5・1 の範囲）**: ステップごとの物理の記録は、飽和の記録（`physics_log`）と、各物理の現在の状態（入力・位置・速度・加速度。`physics_state`）で構成する。`FrameDrawList` に速度・加速度が現れないので、決定 1 の物理出力（変位・速度・加速度）を適合で比べるには状態の読み出しが要る。`physics_state` は読み取り専用で、呼び出しの名前・型は増やさない。
- **物理記録の上限**: `physics_log` は最大 1024 件で古い順に落とす。`seq` は落ちても通し番号のままなので、適合は `seq` から落ちた件数と飽和の総数を求め、保持している範囲を完全一致で比べ、総数も参照実装と照合する。

#### 安定性条件（静的検査）

半陰的オイラー法 $v_{n+1} = v_n + \Delta t \cdot a_n,\; x_{n+1} = x_n + \Delta t \cdot v_{n+1},\; a_n = (-k x_n - c v_n + g u_n)/m$ の線形安定性（$\omega_0^2 = k/m,\; \gamma = c/m$）:

- $\gamma \Delta t < 2$
- $\omega_0^2 \Delta t^2 + 2 \gamma \Delta t < 4$

### 3.7a `expressions[]` と `motions[]`（段 3-2。ADR 0003 決定 2）

宣言は**ステップ番号**で打つ（秒ではない。`spec.step_dt` で時間に直す）。再生は `(仕様, ステップ番号 n)` だけで決まる純関数で、状態を持たない。再生は境界（`load` / `set_params` / `step` / `frame`）の**外側**が行い、毎ステップ計算した値を `set_params` に渡す（境界に `play_motion` などは足さない。呼び出しの名前・型は変えない）。

- `expressions[]`: `{ "id": String, "values": Array<{ "param_id": String, "value": Float }> }`
  - `id`: 空不可・表情の中で一意。
  - `values[]`: `param_id` は `parameters` に存在し、**昇順（UTF-8 バイト辞書順）で重複なし**（重複は昇順違反としても現れる）。`value` は有限で、そのパラメータの宣言範囲 `[min, max]` 内。
- `motions[]`: `{ "id": String, "loop": Bool, "duration_steps": Int, "tracks": Array<{ "param_id": String, "keys": Array<{ "step": Int, "value": Float }> }> }`
  - `id`: 空不可・モーションの中で一意。`duration_steps >= 1`。
  - `tracks[]`: `param_id` は `parameters` に存在し、トラックの中で重複しない。トラックの並びは宣言順（出力もこの順）。
  - `keys[]`: **2 点以上**、`step` は**狭義単調増加**で `0 <= step <= duration_steps`、`value` は有限でパラメータの宣言範囲内。
- **物理の駆動先は排他**: 表情・モーションのどちらも、物理の `target_param_id` を駆動できない（反例 `expression_param_driven` / `motion_track_driven`。ロードでも `InvalidSpec`）。
- **静的検査の反例種別**（検査 ID `expressions` / `motions`）: `expression_id`、`expression_param_unknown`、`expression_param_order`、`expression_value_range`、`expression_param_driven`、`motion_id`、`motion_duration`、`motion_track_duplicate`、`motion_track_unknown_param`、`motion_track_driven`、`motion_key_count`、`motion_key_step_range`、`motion_key_step_order`、`motion_key_value_range`。`duration_steps < 1` のモーションはキーの `step` の範囲も満たせないため `motion_duration` と `motion_key_step_range` が同時に出る。

#### 再生の意味（決定的な純関数）

- **表情**: `values` をそのまま返す（`param_id` 昇順）。
- **モーション**（ステップ `n >= 0`）: 局所ステップ `s = loop ? n % duration_steps : n`。各トラックの値は
  - `s <= 先頭キーの step` → 先頭キーの値を保つ（**先頭キーの `step` が 0 でない場合の決定**。補外しない）。
  - `s >= 最終キーの step` → 最終キーの値を保つ（最終キーが `duration_steps` より前でも同じ。補外しない）。
  - それ以外はキー `a`・`b`（`a.step <= s < b.step`）の区分線形補間 `a.value + (b.value - a.value) * (to_float(s - a.step) / to_float(b.step - a.step))`。この式と演算順は参照実装・再生モジュールで同じ。
- **`step == duration_steps` の意味（決定）**: `loop == true` では `n % duration_steps` が `duration_steps` になることはなく、**`s == duration_steps` には到達しない**（周期の頭 `s = 0` に戻る）。`step == duration_steps` のキーは、直前の区間の補間の終点としてだけ効き、ループの継ぎ目（最終値から先頭値）は補間せず**跳ぶ**。継ぎ目を滑らかにしたいときは、先頭キーの値を最終キーの値に合わせて宣言する。`loop == false` では `n >= duration_steps` で最終値（`step == duration_steps` のキーがあればその値）に到達し、以降それを保つ。
- **駆動の優先順位**: 同じパラメータに複数の駆動があるときは、既定値 < 表情 < 入力写像 < モーションの順で**上書き**する（加算・重み付き合成・遷移のブレンドは段 3 では扱わない）。物理の駆動先はどの駆動にも含めない。入力写像の評価そのものは 3-3。
- **適合**: 参照実装（`--expression` / `--motion … --motion-steps`、§5）と再生モジュール（`browser/karakuri-playback.mjs`）の値は `conformance.tolerances.parameter_value` の内側で一致させる（[conformance.md](conformance.md)）。

### 3.8 `invariants`

- `max_stretch_ratio`: `Float`（`> 1.0`）。基準姿勢の三角形の各辺長 $L_0$ に対する変形後辺長 $L$ の比 $L / L_0$ の上限。
- `order_invariants`: `Array<{"front_part_id": String, "back_part_id": String}>`。全サンプル点で `effective_draw_order(front) > effective_draw_order(back)` であること。

### 3.9 `validation`

- `grid_steps`: `Int`（`>= 2`、各パラメータ軸の格子分割数・端点含む）
- `random_samples`: `Int`（`>= 1`、固定乱数種による追加サンプル点数）
- `random_seed`: `Int`（固定乱数種。決定的な LCG で点列を生成）
- `physics_steps`: `Int`（`>= 1`、規定入力列ごとの積分ステップ数）

### 3.10 `conformance`

適合試験の基準となる参照実装と許容誤差を宣言する（ダイジェスト対象に含む）。

- `reference_impl`:
  - `name`: `String`（空不可。例: `"sigil-karakuri-ref"`）
  - `version`: `String`（空不可）
  - `digest`: `String`（64 文字小文字 16 進 SHA-256）
- `tolerances`（各項目は `{"abs": Float, "rel": Float}`。いずれも有限かつ `>= 0.0`）:
  - `vertex_position`: 変形済み頂点座標 `(x, y)` の許容誤差
  - `parameter_value`: パラメータ値（入力写像結果を含む）の許容誤差
  - `physics_output`: 物理出力（変位・速度・加速度）の許容誤差
  - `draw_order`: 有効描画順 `effective_draw_order` の許容誤差（前後関係の順序一致は別途必須）

## 4. チェッカの出力 JSON と終了コード

チェッカ（`sigil/karakuri/checker.sigil`）は標準出力へ機械可読 JSON（`format: "karakuri-check-result"`, `version: 1`）を出力する。

### 判定（3 値）と終了コード

| `verdict` | `verdict_ja` | 終了コード | 条件 |
|---|---|---|---|
| `"verified"` | `"検証済み"` | `0` | 静的検査・全域検査が完了し、反例が 0 件（`has_unverified_scope: true` と未検証範囲を必ず明示） |
| `"counterexample"` | `"反例あり"` | `1` | 静的検査または全域検査で 1 件以上の違反を検出（再現可能な `counterexamples` を記録） |
| `"unverified"` | `"未検証"` | `2` | 入力破損、ファイル読込・JSON パース失敗、版不一致（v1・v2 含む）、ダイジェスト不一致、または検査未完了（`reason` を明示） |

### 反例の再現形式

（段 3-1 追補: 物理の静的検査 `physics_targets` は反例種別 `physics_target_duplicate`・`physics_target_is_input`・`physics_displacement_range` を出す。）

- **静的・全域検査（デフォーマ・伸び率・重なり順・入力写像・適合宣言・固定刻み・UV・不透明度）**: 違反種別、対象 ID、違反したパラメータ値（または入力値）、実測値と上限を記録する。
- **物理（バネ）の上限検査**: 対象 `physics_id`、固定入力列の識別子 `input_sequence_id`（`"step_max"` / `"step_min"` / `"impulse_max"` / `"oscillate_full"`）、初期状態 `{"position": 0.0, "velocity": 0.0}`、固定ステップ幅 `dt`、違反したステップ番号 `step`、そのステップの入力値と `(position, velocity, acceleration)`・上限を記録する。

### 4.1 検査結果 `karakuri-check-result` v1 の契約（段 4-1。ADR 0004 決定 2）

段 4 では、検査結果の形式を **変えずに** 「Atelier の表示と forge-attest の証明が読む契約」として固定する。出力は既存のチェッカのまま（書き換えない）。以下は、読み手が頼ってよい欄と意味の取り決めである。

| 欄 | 型 | 意味 |
|---|---|---|
| `format` | `String` | 固定値 `"karakuri-check-result"` |
| `version` | `Int` | 検査結果の版（現行 `1`） |
| `verdict` | `String` | 全体の判定。閉集合 `"verified"` / `"counterexample"` / `"unverified"`（上の表） |
| `verdict_ja` | `String` | `verdict` の日本語表示（`検証済み` / `反例あり` / `未検証`）。表示専用で、判定には `verdict` を使う |
| `reason` | `String` | 判定の理由（人が読む文）。機械処理の分岐に使わない |
| `has_unverified_scope` | `Bool` | 未検証の範囲があるか。`verdict` が `verified` でも `true`（有限サンプル点の検査と実行時検査の未実装のため） |
| `unverified_scope` | `Array<String>` | 未検証の範囲の説明。`has_unverified_scope` が `true` のとき 1 件以上 |
| `spec_digest` | `String` | 通常経路では、検査した仕様の `digest`（64 文字小文字 16 進）。早期経路では `""`、または入力の `digest` 欄の文字列そのまま（形式不正の値を含みうる。読み手は早期経路で 16 進形式を前提にしない） |
| `spec_name` | `String` | 仕様名。通常経路（下記）では常に出力される。入力破損などの早期経路の `unverified` の出力には欄が無い（読み手は欠落を許す） |
| `counterexamples` | `Array<Object>` | 反例の一覧。`verdict` が `counterexample` のときだけ 1 件以上。各要素は `kind`（`String`）・`layer`（`"static"` / `"exhaustive"`）・`target_id`（`String`）・`detail`（`String`）を持ち、種別ごとの再現情報（§4「反例の再現形式」）の追加欄を持つ |
| `layers` | `Object` | `static`・`exhaustive`・`runtime` の 3 層。各層は `verdict`（上と同じ閉集合）を持つ。`static`・`exhaustive` は `checks`（`id`・`verdict`・`reason` の配列）、`runtime` は `reason` を持つ |
| `coverage` | `Object` または `null` | 検査したサンプル点の記録（パラメータ範囲・点数・乱数種・物理の入力列）。早期経路（下記）の `unverified` だけ `null` |

- **出力の 2 経路**: 現行チェッカの出力は、組み立ての経路が 2 つある。`verdict` だけでは経路は決まらない（`unverified` は両方にある）ので、読み手は `coverage` が `null` かどうかで区別する。
  - **早期経路**（入力破損・JSON として読めない・版不一致・ダイジェスト不一致・仕様構造の破損など、仕様との結び付けが取れない場合。`verdict` は常に `unverified`、終了コード 2）: `spec_name` の欄が無く、`coverage` は `null`、`layers.static.checks`・`layers.exhaustive.checks` は空配列、`counterexamples` は空。`spec_digest` は、入力の `digest` 欄が文字列でない・欠落している・仕様が読めないなど取り出せないときは `""`、文字列として取り出せたときはその文字列そのまま（64 文字小文字 16 進でない値や、再計算値と一致しない値を含む）。
  - **通常経路**（仕様を読み、静的検査・全域検査へ進んだ場合。`verdict` は `verified`・`counterexample`、または評価結果が非有限になるなど検査を完了できなかった `unverified`）: `spec_name` があり、`coverage` は `Object`、`spec_digest` は検査した仕様の `digest` と一致する。
- **欄の集合**: 上の 12 欄がトップレベルの全てである。通常経路の出力は過不足なくこの 12 欄を、早期経路の出力は `spec_name` を除く 11 欄を出す。
- **3 値の意味**: `verified` は「検査した範囲で反例が無い」であって、仕様が正しい・動きが良いことの保証ではない。`counterexample` は再現できる反例がある。`unverified` は入力破損・版不一致・ダイジェスト不一致・検査未完了で、仕様との結び付けが取れていないことがある。
- **互換の規則（版の上げ方）**:
  - 版上げが要る: 欄の削除、欄の型や意味の変更、`verdict`・`layer` の値の意味の変更、反例の種別 `kind` の意味の変更。
  - 版上げが要らない（互換追加）: 欄の追加、反例の種別の追加、`layers[*].checks` の検査 ID の追加。
- **読み手の取り決め**: 未知の欄（互換追加された欄）は、拒否せず、黙って捨てずに「未知」として表示する（表示の具体形は読み手側の段で決める）。未知の反例種別 `kind` も同じく拒否せず「未知」として表示する。未知の `format`・`version`、`verdict`（または層の `verdict`）が閉集合に無い値、必須欄の欠落は拒否する（失敗は閉じる）。`verdict_ja` と `reason` は表示専用とする。
- **書き手（チェッカ）の取り決め**: 同じ仕様（同じダイジェスト）からは同じバイト列を出す（決定的）。

## 5. Sigil 参照実装（`sigil/karakuri/reference.sigil`）の出力形式

段 3-1 追補: `--steps N [--sequence step_max|step_min|impulse_max|oscillate_full|ramp]`（既定 `step_max`）を付けると、`FrameDrawList` ではなく**積分記録**を出す。出力は `{"format":"karakuri-physics-trace","physics":[{"id":…,"steps":[{"acc","input","pos","step","vel"}…]}…],"saturations":[{"limit","physics_id","step"}…],"sequence":…,"spec_digest":…,"step_count":N,"version":1}`。入力列は 4 規定列と `ramp`（`u_min + (u_max - u_min) * ((step % 100) / 99)`）。`--steps` は `--params`・`--step-count`（値が 0 でも）と併用できず、`--steps`・`--sequence` の重複指定も不可、`--sequence` は `--steps` が必要・未知の列は使い方の誤りで終了コード 2。不正な物理（駆動先重複・入力==駆動先・変位の範囲外など）は `InvalidSpec`（2）、積分が非有限になったら `NonFiniteState`（1）で、積分記録は出さない。

段 3-3 追補: `--input-trace <ファイル>` は入力適用の値を出す（`FrameDrawList` は出さない）。ファイルは `{"<入力名>": [数値…]}`（入力名ごとの、ステップをそろえた配列）。出力: `{"format":"karakuri-input-trace","mappings":[{"input_name","mapping_id","param_id","values":[…]}…],"spec_digest":…,"step_count":N,"version":1}`。未知の入力名・範囲外・非有限・配列でない値・長さの不一致・空・同じ駆動先への複数入力は `InputRejected`（終了コード 1、値は出さない）。壊れた JSON・ファイルを読めない・他のモード（`--params`・`--step-count`・`--steps`・`--sequence`・`--expression`・`--motion`）との併用・重複指定は終了コード 2。

段 3-2 追補: `--expression <ID>` は表情の値、`--motion <ID> --motion-steps <N>` はモーションの `n = 0 .. N-1` の値を出す（`FrameDrawList` は出さない）。表情: `{"expression_id":…,"format":"karakuri-expression","spec_digest":…,"values":[{"param_id","value"}…],"version":1}`。モーション: `{"format":"karakuri-motion-trace","motion_id":…,"spec_digest":…,"step_count":N,"tracks":[{"param_id","values":[…]}…],"version":1}`。2 つのモードは互いに、また `--params`・`--step-count`・`--steps`・`--sequence` と併用できず、重複指定・未知の ID・`--motion-steps` が 1 未満・`--motion` なしの `--motion-steps` は使い方の誤り（終了コード 2）。表情・モーションの宣言が規則（§3.7a）に反する仕様は `InvalidSpec`（2）で、値は出さない。

Sigil 参照実装は、`karakuri-spec` v3 JSON と任意のパラメータ上書き JSON（省略時は各パラメータの `default` 値）・`--step-count`（省略時は `0`）を受け取り、デフォーマ（変換・ワープ）を評価して `FrameDrawList` 相当を決定的な正規 JSON（キー UTF-8 バイト辞書順、compact、`-0.0` → `0.0`）として標準出力へ出力する。

### 正常出力（終了コード `0`）

```json
{
  "commands": [
    {
      "asset_id": "face_base",
      "asset_sha256": "<64文字小文字16進>",
      "draw_order": 10.0,
      "opacity": 1.0,
      "part_id": "part_face",
      "triangles": [[0,1,2],[1,3,2]],
      "uvs": [[0.0,0.0],[1.0,0.0],[0.0,1.0],[1.0,1.0]],
      "vertices": [[-100.0,-100.0],[100.0,-100.0],[-100.0,100.0],[100.0,100.0]]
    }
  ],
  "spec_digest": "<仕様の64文字小文字16進ダイジェスト>",
  "step_count": 0
}
```

### `commands` の整列規則（全順序タイブレーク）

`commands` は次の 3 段階のキーで昇順に整列する。

1. 第一キー: `effective_draw_order`（`DrawCommand.draw_order`）昇順
2. 第二キー: 仕様の基準 `parts[].draw_order` 昇順
3. 第三キー: `part_id` の UTF-8 バイト辞書順昇順

基準 `parts[].draw_order` の重複は、チェッカ（`draw_order` 検査）では反例として拒否するが、参照実装は拒否せず受理する。参照実装の整列は第三キー（`part_id`）まで含めて全順序になるため、重複があっても出力は定義順に依存せず決定的である（試験 9c でこの受理と第三キーを確認する）。一方 `part_id` 自体の空・重複は整列を定義順依存にするため、参照実装でも構造不正として拒否する。

### 失敗時の挙動（失敗は閉じる）

仕様の版不一致・ダイジェスト不一致・構造不正・パラメータ範囲外/未知/非有限・評価結果（変形済み頂点座標・実効描画順・不透明度・UV）の非有限値が発生した場合、`commands` を一切出力せず理由付きエラー JSON（`{"error":"...","ok":false,"part_id":"...","reason":"..."}`）を出力して非ゼロ（終了コード `1` または `2`）で終了する。

ここでの構造不正には、チェッカの静的検査と同じ次の項目を含む: assets / parameters / meshes / deformers / parts の ID の空・重複、デフォーマ種別が `transform` / `warp` 以外、`warp` で格子が無いか範囲が不正、transform / warp のキーが 2 点未満または非昇順、三角形の頂点インデックスの範囲外・重複・基準姿勢での辺長 0。

`--step-count` は物理ステップを進めない。指定値をそのまま出力の `step_count` に写すだけで、評価するのは現在の有効パラメータ（既定値または上書き値）のみである。

## 6. 連携束 `karakuri-bundle` v1 の形式（段 4-1。ADR 0004 決定 1）

Atelier での表示と forge-attest による出所証明のために、仕様・検査結果・マニフェストを 1 つのディレクトリにまとめた **連携束** の形式を定める。この節は形式（欄・規則・上限）だけを固定する。束の書き出しと検証の CLI（段 4-2）、証明の付与・検証の接続（段 4-3）は本節の範囲外である。境界（`load` / `set_params` / `step` / `frame`）、`karakuri-spec` v3、`karakuri-check-result` v1 は変えない。

### 6.1 束を成すファイル

| ファイル | 中身 |
|---|---|
| `spec.json` | `karakuri-spec` v3 の仕様一覧（書き出し器の出力そのまま。バイト列を変えない） |
| `check-result.json` | `karakuri-check-result` v1（チェッカの標準出力そのまま。バイト列を変えない） |
| `bundle.json` | 束のマニフェスト（`format: "karakuri-bundle"`、`version: 1`） |

束と同じディレクトリに置いてよい任意のファイルは `bundle.json.attest.json`（forge-attest の detached 証明。ADR 0004 決定 4）だけである。これは束の検証（§6.4）の対象外で、存在してもしなくても束の検証は変わらない（余剰ファイルとして拒否しない）。証明の検証は別の工程（段 4-3）が行う。これ以外のファイルは余剰として拒否する。

### 6.2 マニフェスト `bundle.json`

マニフェストは正規 JSON（§2 の規則: 空白・改行なし、キーを UTF-8 バイト辞書順、負のゼロの正規化。末尾に改行を付けない）で、次の欄を持つ。マニフェストに `digest` 欄は無い（`bundle.json` 自体の SHA-256 が、証明の対象になる）。

| 欄 | 型 | 説明 |
|---|---|---|
| `format` | `String` | 固定値 `"karakuri-bundle"` |
| `version` | `Int` | 現行 `1` |
| `files` | `Array<Object>` | **ちょうど 2 要素**: `path` が `check-result.json`（`role` は `"check_result"`）と `spec.json`（`role` は `"spec"`）。この順（`path` の昇順）。各要素は `path`・`role`・`sha256`（64 文字小文字 16 進）・`bytes`（`Int`、0 以上）の 4 欄だけを持つ。重複・欠落・余分な要素・`path` と `role` の入れ替えは拒否する（`MissingField`） |
| `spec_digest` | `String` | 仕様の `digest` と同じ値 |
| `spec_name` | `String` | 仕様名 |
| `generator` | `Object` | 次の 4 欄だけ: `exporter`・`checker`（それぞれ `Object`: `id`＝空でない `String`、`sha256`＝64 文字小文字 16 進。書き出し器・チェッカのバイナリの SHA-256）、`reference_impl`（空でない `String`。参照実装の識別子）、`spec_version`（`Int`。仕様の版。現行 `3`） |
| `source` | `Object` | `repo`・`commit` の 2 欄だけ（どちらも `String`）。ソースがあるときは `repo` は空でない文字列、`commit` は 40 文字小文字 16 進。ソースが無いときは両方とも `""` と明示する（`null`・欄の省略は不可）。片方だけが空の値は拒否する（`MissingField`）。空の束には証明を付けられない（ADR 0004 決定 4） |

**マニフェストは、仕様の中身・検査結果の判定・素材のバイト列を複製しない。** 素材は仕様の `assets[].sha256` だけで連なり、束に素材のバイト列は入れない。

### 6.3 入力サイズの上限

読み手は、ファイルを読む前（または読みながら）に次の上限を確かめ、超えたら拒否する（`SizeLimitExceeded`）。上限は検証の入力にだけ適用し、既存の仕様・検査結果の形式は変えない。

| ファイル | 上限（バイト） | 根拠 |
|---|---|---|
| `bundle.json` | 65536（64 KiB） | 固定の少数欄と 2 要素の `files` だけで、現行のサンプルでも数百バイトに収まる |
| `check-result.json` | 1048576（1 MiB） | 現行のサンプルの出力は約 4 KB。反例が多い場合の余裕を見込む |
| `spec.json` | 16777216（16 MiB） | 現行のサンプルは約 6 KB。メッシュ頂点の多い実仕様の余裕を見込む |

上限を引き上げるときは、本節の値を改訂する（束の `version` は上げない。読み手は常に本節の値を使う）。

### 6.4 束の検証（読み手が必ず確かめる結び付け）

1. `files` の各ファイルの実測 SHA-256・バイト数がマニフェストと一致する。
2. `spec.json` の `digest` が、§2 の規則で再計算した値と一致する。
3. `check-result.json` の `spec_digest` ＝ `spec.json` の `digest` ＝ マニフェストの `spec_digest`。
4. `format`・`version` が既知（未知の形式名・版、必須欄の欠落、§6.1 の例外以外の余剰ファイル、パスの `..` や絶対パスは拒否）。
5. §6.3 の上限を超えない。

どれか 1 つでも満たさなければ、束を表示せず拒否し、次の理由の語を出す。

| 理由の語 | 条件 |
|---|---|
| `BundleDigestMismatch` | 結び付け 1 に違反（実測の SHA-256・バイト数がマニフェストと合わない） |
| `SpecDigestMismatch` | 結び付け 2 に違反、または結び付け 3 の `spec_digest` が一致しない |
| `UnknownFormat` | 未知の `format`・`version` |
| `MissingField` | 必須欄の欠落、型・形の不正、マニフェスト・`files`・`generator`・`source` の余分な欄、`files` の要素の集合が（`check-result.json`／`spec.json` のちょうど 2 件に）合わない（重複・欠落・余分・`role` の入れ替え）、`source` の片方だけが空 |
| `ExtraFile` | §6.1 の例外以外の余剰ファイル |
| `PathEscape` | `path` に `..` や絶対パスがある |
| `SizeLimitExceeded` | §6.3 の上限を超える |

書き出し側は、チェッカが `unverified`（仕様との結び付けが取れない結果）を返したときは束を作らない（段 4-2）。`verified`・`counterexample` の検査結果は束にできる。

### 6.5 書き出し CLI と検証 CLI（段 4-2）

形式（§6.1〜§6.4）は変えず、次の 2 つの CLI が §6 を実装する。

- **書き出し**（Sigil。`sigil/karakuri/bundle.sigil`）: `bundle <spec.json> <check-result.json> <出力ディレクトリ> --exporter-sha256 <hex64> --checker-sha256 <hex64> [--source-repo <repo> --source-commit <hex40>]`。`spec.json`・`check-result.json` は入力のバイト列をそのまま書き（変えない）、`bundle.json` を §6.2 の正規 JSON で決定的に書く。検査結果が `unverified`、検査結果の `spec_digest`・`spec_name` が仕様と一致しない、`--source-repo` と `--source-commit` の片方だけ、形式不正の引数のときは、何も書かず（出力ディレクトリも作らず）理由を標準エラーへ出して終了コード 2 で終わる。出力ディレクトリが既に存在して空でないときも、何も書かず（既存のファイルを変えず）終了コード 2 で拒否する（余剰ファイルの残る束を成功として申告しない。既存の束への上書きもしない）。空の既存ディレクトリへは書く。書き込みの途中で失敗した場合に一部のファイルが残ることは防げない（その場合も終了コード 2 で、検証が拒否する）。書き出し器・チェッカの SHA-256 は呼び出し側が渡す（`sha256sum` など）。
- **検証**（Node。`browser/karakuri-bundle.mjs`、CLI は `node browser/verify_bundle.mjs <束のディレクトリ>`）: §6.4 の結び付け 1〜5 を確かめ、標準出力へ `{"ok":true}` または `{"ok":false,"reason":<理由の語>,"detail":<説明>}` を出す。終了コード 0=受理、1=拒否、2=使い方の誤り。ファイルは読み取りのみ。`bundle.json.attest.json` は存在してもしなくても検証の結果を変えない（中身を見ない）。拒否の順序は、余剰ファイル・非通常ファイル（`ExtraFile`・`PathEscape`）→サイズ上限→マニフェストの形式・版・欄（`generator.spec_version` が現行の仕様の版 `3` でないときは `UnknownFormat`）→`files` の `path`（`PathEscape`）と集合→実測の SHA-256・バイト数→検査結果の形式・版と `verdict`（`verified`・`counterexample` 以外、つまり `unverified` や未知の値は `UnknownFormat`。書き出し側の「`unverified` では束を作らない」を読み手側でも閉じる）→仕様の形式・版→仕様のダイジェスト再計算→`spec_digest` の三者一致→`spec_name`（`bundle.json`・`spec.json` の `spec.name`・`check-result.json` の三者一致。不一致は `SpecDigestMismatch`）。マニフェストが正規 JSON であること（空白・キー順）は検証で強制しない（証明は `bundle.json` のバイト列に付く）。

拒否試験は `browser/test_bundle.mjs`（`test.sh` 経由で CI の `checker` ジョブが実行する）。
