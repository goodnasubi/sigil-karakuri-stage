# Karakuri 仕様一覧 JSON 形式（`karakuri-spec`）

ADR 0001（決定 1〜3）および ADR 0002（決定 3・4）に基づき、Sigil の動き仕様モジュール（正本）から決定的に書き出す機械可読な仕様一覧 JSON の形式（現行 `version: 2`）、仕様チェッカの入出力・終了コード、および Sigil 参照実装の出力形式を定義する。

## 1. トップレベル構造と版番号

仕様一覧 JSON は次の 4 欄を持つ JSON オブジェクトである。

```json
{
  "digest": "<64文字小文字16進のSHA-256>",
  "format": "karakuri-spec",
  "spec": { ... },
  "version": 2
}
```

| 欄 | 型 | 説明 |
|---|---|---|
| `format` | `String` | 固定値 `"karakuri-spec"` |
| `version` | `Int` | 形式の版番号（現行 `2`） |
| `digest` | `String` | `digest` 欄を除いた正規 JSON の SHA-256（64 文字小文字 16 進数） |
| `spec` | `Object` | 動き仕様本体（§3） |

### 版番号 `karakuri-spec` の上げ方

- 後方互換性を壊す変更（必須欄の追加・削除、型や意味の変更、デフォーマ評価式・物理積分法・伸び率定義の変更、ダイジェスト計算対象の変更）を行うときは `version` を 1 上げる。
- `version: 2` では、`spec.conformance` 節、`spec.step_dt`、`meshes[].uvs`、`parts[].opacity` を必須欄として追加した。`version: 1` は黙って拡張・変換しない。
- チェッカおよび参照実装は既知の `format`（`"karakuri-spec"`）と対応する `version`（現行 `2`）だけを受け付ける。`version: 1` を含む未知の形式・版は通さず「未検証」（理由: 版不一致、終了コード 2）として拒否する。

## 2. SHA-256 ダイジェストの対象範囲と計算方法

1. **対象範囲**: `digest` 欄を除いたトップレベルオブジェクト `{"format":"karakuri-spec","spec":{...},"version":2}`。`spec.conformance` 節・`spec.step_dt`・`meshes[].uvs`・`parts[].opacity` を含む `spec` 全体がダイジェスト計算対象である。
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

#### 安定性条件（静的検査）

半陰的オイラー法 $v_{n+1} = v_n + \Delta t \cdot a_n,\; x_{n+1} = x_n + \Delta t \cdot v_{n+1},\; a_n = (-k x_n - c v_n + g u_n)/m$ の線形安定性（$\omega_0^2 = k/m,\; \gamma = c/m$）:

- $\gamma \Delta t < 2$
- $\omega_0^2 \Delta t^2 + 2 \gamma \Delta t < 4$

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
| `"unverified"` | `"未検証"` | `2` | 入力破損、ファイル読込・JSON パース失敗、版不一致（v1 含む）、ダイジェスト不一致、または検査未完了（`reason` を明示） |

### 反例の再現形式

- **静的・全域検査（デフォーマ・伸び率・重なり順・入力写像・適合宣言・固定刻み・UV・不透明度）**: 違反種別、対象 ID、違反したパラメータ値（または入力値）、実測値と上限を記録する。
- **物理（バネ）の上限検査**: 対象 `physics_id`、固定入力列の識別子 `input_sequence_id`（`"step_max"` / `"step_min"` / `"impulse_max"` / `"oscillate_full"`）、初期状態 `{"position": 0.0, "velocity": 0.0}`、固定ステップ幅 `dt`、違反したステップ番号 `step`、そのステップの入力値と `(position, velocity, acceleration)`・上限を記録する。

## 5. Sigil 参照実装（`sigil/karakuri/reference.sigil`）の出力形式

Sigil 参照実装は、`karakuri-spec` v2 JSON と任意のパラメータ上書き JSON（省略時は各パラメータの `default` 値）・`--step-count`（省略時は `0`）を受け取り、デフォーマ（変換・ワープ）を評価して `FrameDrawList` 相当を決定的な正規 JSON（キー UTF-8 バイト辞書順、compact、`-0.0` → `0.0`）として標準出力へ出力する。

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
