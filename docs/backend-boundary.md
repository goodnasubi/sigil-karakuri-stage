# ブラウザバックエンド境界（`browser/karakuri-backend.mjs`）

ADR 0002 決定 4「境界の呼び出しの具体的な型（型付き・名前付き・描画分離）」を、段 2-3 の実装に合わせて具体化する。
理念は ADR 0002 のとおり、**仕様が正本であり、実行部は交換可能なバックエンド**である。境界の外側で検査済みの値も内側で必ず再検査し、
扱えない入力は黙って近似・代替せず理由付きエラーで拒否する（失敗は閉じる）。描画そのものは境界に含めず、`frame()` は純粋な描画指示の列を返す。

- 実装: `browser/karakuri-backend.mjs`（外部依存なしの素の ES module。ブラウザと Node.js の両方でそのまま読み込める。
  `node:` import・`process`・`Buffer` を使わない。SHA-256 は同期の自前実装で、WebCrypto の非同期 API に依存しない）
- 試験: `browser/test_backend.mjs`（`test.sh` から Node.js で実行する）
- 適合試験（参照実装との自動比較）: [conformance.md](conformance.md)
- 評価規則の共有先: `docs/spec-format.md` §3.5 と Sigil 参照実装 `sigil/karakuri/reference.sigil`

## 1. 呼び出し

境界の呼び出しは 4 つに固定する。戻り値は例外ではなく型付き結果で返す。

```js
import { load, set_params, step, frame } from './karakuri-backend.mjs';
```

| 呼び出し | 入力 | 成功 `{ ok: true, value }` | 失敗 `{ ok: false, error }` |
|---|---|---|---|
| `load(spec, assets)` | `spec`: パース済みの `karakuri-spec` v2 オブジェクト（`digest` 欄を含む）。`assets`: `Map<AssetId, AssetBlob>` または plain object | `Handle` | `LoadError` |
| `set_params(handle, params)` | `params`: `Map<ParamId, Float>` または plain object | `undefined` | `ParamError` |
| `step(handle, dt)` | `dt`: number | `undefined` | `StepError` |
| `frame(handle)` | | `FrameDrawList` | `FrameError` |

結果オブジェクトとエラーは凍結（`Object.freeze`）されている。

`createBackend()` は独立したバックエンドを作る（モジュールの named export `load` 等は既定のバックエンド）。ハンドルは発行したバックエンドだけで有効である。

### `AssetBlob`

`{ bytes: Uint8Array, sha256: string }`。`load` が `bytes` の SHA-256 を再計算し、`sha256` と仕様内 `assets[id].sha256` の**両方**と一致を確認する。
検査するのは全パーツが参照する素材だけで、仕様に無い余分な素材は無視する。素材のバイト列は `load` 内で検査するだけで、ハンドルには保持しない
（`FrameDrawList` は素材を `asset_id` と `asset_sha256` で参照し、レンダラが `assets` から引く）。

### `Handle`（`load` が返す）

読み取り専用のプロパティだけを持つ凍結オブジェクト。呼び出し側が仕様・素材を後から書き換えても、ハンドルの状態（`load` 時点の検査済みの複製）は変わらない。

| プロパティ | 内容 |
|---|---|
| `spec_digest` | 検査済みの仕様ダイジェスト（64 文字小文字 16 進） |
| `step_count` | 受理した `step` の回数（`Int`。`frame` の `step_count` と同じ） |
| `rejection_log` | 拒否ログ（§4）。古い順の凍結配列。取得のたびに新しい配列を返す |

ハンドルの原型は凍結され `constructor` を持たない（ハンドルから発行手段へ到達できない）。未発行・偽造（`{}`、`Object.create(handle)`、`Object.create(Object.getPrototypeOf(handle))`、複製）・別バックエンドが発行したハンドルは、`set_params` / `step` / `frame` が各エラー型の `InvalidHandle` で拒否する。

## 2. エラー

すべてのエラーは次の共通の欄を持つ（該当しない欄は `null`、`reason` は日本語の理由文）。

| 欄 | 内容 |
|---|---|
| `type` | `"LoadError"` / `"ParamError"` / `"StepError"` / `"FrameError"` |
| `kind` | 種別（下表） |
| `target` | 対象 ID（素材 ID・パーツ ID・デフォーマ ID・パラメータ ID・欄のパスなど） |
| `expected` / `actual` | 期待値と実測値（文字列または数値。値を表せない場合は型名） |
| `reason` | 理由 |

### `LoadError`（ハンドルは発行されない）

検査は次の順に行い、最初に見つかった違反だけを返す。

| 順 | `kind` | 条件 |
|---|---|---|
| 1 | `UnsupportedFormat` | `format != "karakuri-spec"` |
| 2 | `UnsupportedVersion` | `version != 3`（v1・v2 を含め黙って変換しない。段 3-2 で一度だけ v3 に上げた） |
| 3 | `DigestMismatch` | `digest` が欠落・64 文字小文字 16 進でない（`target: "digest"`） |
| 4 | `InvalidConformance` / `InvalidSpec` | スキーマ検査: 未知の欄・必須欄の欠落・型違い・非有限数・安全でない整数・UTF-8 で表せない文字列。`spec.conformance` 配下と `spec.step_dt` の違反は `InvalidConformance`、それ以外は `InvalidSpec` |
| 5 | `DigestMismatch` | 正規 JSON の SHA-256 が `digest` と不一致（`expected`: 宣言値、`actual`: 再計算値） |
| 6 | `InvalidConformance` | `spec.step_dt` が有限かつ `> 0` でない、`physics[].dt != spec.step_dt`、`conformance.reference_impl`（`name`・`version` が空、`digest` が不正）、`tolerances`（`abs`・`rel` が `>= 0` でない） |
| 7 | `InvalidSpec` | 内部参照・値域の不整合（下記。段 3-2 で表情・モーションの規則を加えた: ID の空・重複、未知の `param_id`、値の範囲外、`param_id` 昇順・重複、トラックの重複、キーの個数・`step` の並びと範囲・`duration_steps >= 1`、物理の駆動先への駆動。規則は [spec-format.md §3.7a](spec-format.md)） |
| 8 | `MissingAsset` | 全パーツ参照素材のバイト列が無い（`assets` が Map / plain object でない、`bytes` が `Uint8Array` でない場合を含む） |
| 9 | `AssetHashMismatch` | バイト列の SHA-256 が仕様内 `assets[id].sha256`、または `AssetBlob.sha256` と不一致 |

順 7 の検査（`docs/spec-format.md` §3 の各欄定義と、参照実装 `validate_spec_for_eval`・チェッカの静的検査に対応）:
`spec.name` が空でない / assets・parameters・input_mappings・meshes・deformers・parts・physics の ID の空・重複 /
素材 `sha256` の形式 / パラメータ（`type == "Float"`、`min <= default <= max`）/ 入力写像（`input_name`・参照先・`input_min <= input_max`・キー 2 点以上で狭義単調増加し入力範囲を覆う）/
メッシュ（頂点 3 以上・三角形 1 以上・`uvs` と `vertices` が同数・三角形インデックスの範囲・重複・基準姿勢での辺長 0）/
デフォーマ（種別が `transform` / `warp`、`param_id`・`parent_id` の参照先、循環なし、変換キー 2 点以上で `param` 狭義単調増加、`warp_grid` の格子範囲・キー 2 点以上で `param` 狭義単調増加、種別と反対側の欄が空）/
パーツ（`opacity` が `[0, 1]`、`asset_id`・`mesh_id`・`deformer_id` の参照先、`asset_hash == assets[asset_id].sha256`）/
物理（`model`・`integrator` が固定値、`mass`・`stiffness`・`damping`・`max_*` が正、参照先）/ `invariants`（`max_stretch_ratio > 1`、順序不変条件の参照先）/ `validation` の値域。
**物理の安定性条件や伸び率・重なり順の全域検査はチェッカ（段 1）の責務であり、`load` は行わない**（`load` を通っても `verdict == "verified"` を意味しない）。

`parts[].draw_order` の重複は拒否しない（参照実装と同じ。整列は `part_id` まで含めて全順序になる）。

### `ParamError`

| `kind` | 内容 |
|---|---|
| `InvalidHandle` | 無効なハンドル |
| `InvalidArgument` | `params` が `Map` でも plain object でもない |
| `ParamViolations` | 1 件以上の違反。`violations`（凍結配列）に**全件**を列挙する（欄は §4） |

### `StepError`

| `kind` | 内容 |
|---|---|
| `InvalidHandle` | 無効なハンドル |
| `InvalidDeltaTime` | `dt` が有限かつ `spec.step_dt` と厳密一致（`===`）でない。`expected`: `spec.step_dt`、`actual`: 渡された `dt`（そのままの値） |
| `NonFiniteState` | `step_count` が安全な整数の上限に達した（実際には到達しない契約上の保護）。段 3-1: 物理の積分値が非有限になったときも（`physics_id` を持つ。状態は進まない） |

### `FrameError`

| `kind` | 内容 |
|---|---|
| `InvalidHandle` | 無効なハンドル |
| `NonFiniteOutput` | 評価結果が非有限。`part_id`（`target` と同じ）・`detail`（実効描画順 / 頂点座標 / 不透明度 / UV のどれか）を持つ |

## 3. 契約

### `set_params`

- 検査: 未知の `ParamId`、非有限値（`NaN`・`±Infinity`）、型違い、仕様宣言 `[min, max]` の範囲外。範囲の端は受理する。
- **原子性**: 1 件でも違反があれば部分適用せず（同じ呼び出しの正常値も適用しない）、直前の有効状態を維持して `ParamError::ParamViolations` を返す。
- 適用は**マージ**: 指定したパラメータだけを更新し、未指定のパラメータは直前の値を保つ。初期値は各パラメータの `default`。
- `ParamId` の照合は仕様のパラメータ表だけで行い、`__proto__` や `constructor` のような名前を既知の ID と取り違えない。

### `step`

`dt` が有限かつ `spec.step_dt` と**厳密一致**する場合だけ `step_count` を 1 増やす。可変刻み・`dt <= 0`・非有限・型違いは状態を進めずに `InvalidDeltaTime` で拒否する。
**段 3-1**: 仕様に `physics[]` があれば、`step` は [spec-format.md §3.7](spec-format.md) の式・順序で各物理を積分し（入力はステップ開始時点の値の写し）、駆動先パラメータの値を変位 `x` に更新する。非有限になったら状態を進めず `NonFiniteState` で失敗する（原子的）。飽和は読み取り専用プロパティ `handle.physics_log`（`{seq, step, physics_id, limit, raw, bound}`、最大 1024 件で古い順に落とす）に記録し、`handle.physics_state`（`{physics_id, input, position, velocity, acceleration}` の凍結配列）で現在の状態を読める（呼び出し 4 つの名前・型は変えない）。`physics_state` は ADR 0003 決定 5 の「物理記録」の定義に含める（`FrameDrawList` に速度・加速度が無く、決定 1 の物理出力を比べるために要る。根拠は [spec-format.md §3.7](spec-format.md)）。

### `frame` と `FrameDrawList`

`{ spec_digest, step_count, commands }`。`commands` は次の全順序で昇順に整列済みである（参照実装と同一規則）。

1. 第一キー: 実効描画順 `effective_draw_order`（基準 `parts[].draw_order` + 祖先の変換デフォーマの `dz`）
2. 第二キー: 基準 `parts[].draw_order`
3. 第三キー: `part_id` の **UTF-8 バイト辞書順**（UTF-16 コード単位順とは異なりうる。例: `U+FF5E` は `U+1F600` より UTF-8 では前、UTF-16 では後）

`DrawCommand`: `{ part_id, asset_id, asset_sha256, draw_order（実効描画順）, opacity, vertices: [[x, y]], uvs: [[u, v]], triangles: [[a, b, c]] }`。
`-0.0` は `0.0` に正規化して返す。返した値を書き換えても内部状態は変わらない。

変形評価（`docs/spec-format.md` §3.5）: パーツのデフォーマから親へ遡って順に適用する。変換は拡縮 `(sx, sy)` → 回転 `rot_deg` → 平行移動 `(tx, ty)`、`dz` を描画順へ加算。
ワープは 4 制御点（`x_min`〜`x_max`・`y_min`〜`y_max` の格子で `clamp01` した位置の）双線形補間変位。キー間は `param` の値で区分線形補間し、範囲外は端のキーで止める。
演算の順序・補助関数（`lerp`・`seg_t`・`clamp01`、Taylor 級数による `sin_deg` / `cos_deg`、IEEE 754 の厳密な剰余による角度の正規化）は参照実装と同じで、
サンプル仕様では参照実装の出力と完全一致する（`test.sh` が複数の姿勢で確認する）。
実効描画順・頂点座標・不透明度・UV に非有限値が生じたら、描画指示を一切出さず `FrameError::NonFiniteOutput` で失敗を閉じる。

## 4. 拒否ログ（`handle.rejection_log`）

境界の呼び出しは増やさず、`Handle` の読み取り専用プロパティとして公開する。`set_params` の拒否 1 回につき 1 件（古い順）。
`InvalidHandle` と `InvalidArgument` はログを持つハンドルが無い・対象が定まらないため記録しない。`step` / `frame` の拒否は記録しない。

```text
LogEntry = {
  seq: Int,                 // ハンドルごとの通し番号（1 から。拒否のたびに 1 増える。欠番は無い）
  op: "set_params",
  outcome: "rejected",
  step_count: Int,          // 拒否時点の step_count
  violations: Array<Violation>,   // 全件（引数の列挙順）
}
Violation = {
  param_id: String,
  kind: "unknown" | "non_finite" | "out_of_range" | "invalid_type" | "physics_driven",
  value: Float | null,      // 渡された number。number でないときは null
  value_text: String,       // 値の文字列表記（"NaN"・"Infinity"・"-Infinity"・数値、number 以外は型名）
  min: Float | null,        // 仕様宣言の下限。未知の ParamId は null
  max: Float | null,        // 同上限。未知の ParamId は null
}
```

- `kind` は ADR 0002 の `unknown` / `non_finite` / `out_of_range` に、JavaScript 固有の `invalid_type`（number でない値）を足したもの。未知の ID は値に関わらず `unknown`。
- `physics_driven`（段 3-1）: 物理の駆動先のパラメータは `set_params` で設定できない。他の違反と同じ呼び出しなら、そのキーについてはこの種別が優先し、原子的に全体を拒否する。
- `load` は、駆動先の重複・入力 == 駆動先・変位の範囲が駆動先の `[min, max]` に収まらない仕様を `InvalidSpec` で拒否する（チェッカと同じ規則）。
- `value` は JSON にすると `NaN` が失われるため、`value_text` を併記する。
- ログは最大 1024 件で、超えたら古い順に落とす（`seq` で欠落を検知できる）。拒否ログは凍結配列で、利用者が書き換えられない。
- 拒否ログに記録するのはパラメータ ID と値だけで、素材のバイト列やダイジェストは含まない。

## 5. 参照実装との共有規則

| 項目 | 規則 |
|---|---|
| 数値の正規表現 | Sigil の `json.stringify` は binary64 を**厳密な 10 進展開**（最短表現ではない）で書く。例: `0.016` → `0.01600000000000000033306690738754696212708950042724609375`、`1.0` → `1.0`（整数値の Float は `.0`、末尾の 0 は落として最低 1 桁、指数表記なし）。`load` の正規化はこれを BigInt で再現する。`JSON.stringify` は使わない |
| 文字列の表現 | `"` と `\` はバックスラッシュで、U+0000〜U+001F は `\u00xx`（小文字 16 進。`\n` も `\u000a`）、それ以外は UTF-8 のまま |
| Int と Float | パース済みオブジェクトでは `1` と `1.0` を区別できないため、欄定義（スキーマ）で決める。Int 欄: `version`・`triangles` の添字・`validation.*`。それ以外の数値欄はすべて Float |
| 表現できない範囲 | 絶対値が `2^53 - 1` を超える整数（`validation.random_seed` など）は JavaScript の number で厳密に表せないため、近似せず `InvalidSpec` で拒否する。孤立サロゲートを含む文字列、非有限の Float も同様 |
| ダイジェスト | `digest` 欄を除いた `{format, spec, version}` を上記の規則で正規化し、UTF-8 の SHA-256。書き出し器の実出力（`test.sh` が生成する v3 サンプル）で一致を確認する |
| 評価規則・整列規則 | §3 のとおり参照実装と同一。参照実装との自動比較・CI 組み込みは段 2-4 の範囲 |

`parts[].draw_order` の重複、物理の安定性、伸び率・重なり順の全域検査の扱いは `docs/spec-format.md` と同じ（`load` は拒否しない／検査しない）。

## 6. 範囲外（本段で扱わない）

口パク・顔追従の入力源アダプタ（カメラ・音声。3-3 は入力写像の適用層まで）、プレビューへの物理の統合（3-4）、moc3 等の取り込み・書き出し。

（段 2-4 の適合試験は [conformance.md](conformance.md)、段 2-5 の WebGL2 レンダラとプレビューは [preview.md](preview.md)。`canonicalSpecJson` は素材ハッシュを差し替えた仕様の再署名用の補助で、境界の呼び出しではない。）

## 段 3-2: 表情・モーションの再生は境界の外側

境界の呼び出し（`load` / `set_params` / `step` / `frame`）は名前も型も変えない。表情・モーションの再生（`(仕様, ステップ番号 n)` から決まるパラメータ値）は、境界の**外側**の層（`browser/karakuri-playback.mjs`。外部依存なしの ES module）が計算し、呼び出し側が毎ステップ `set_params` に渡す。`play_motion` のような呼び出しは境界に足さない。

- `expressionValues` / `motionValues` / `composeParams`（既定値 < 表情 < 入力 < モーションの上書き。物理の駆動先は出さない）は純関数で、内部状態を持たない。
- 再生側の取り違え（範囲外・NaN・未知の ID・物理の駆動先）は、`set_params` が原子的に拒否し、状態を変えず、拒否ログに残す（既存の規則のまま。二重防御）。
- 入力写像（顔追従・口パクの入力）の評価は 3-3 の層（`browser/karakuri-input.mjs`。外部依存なしの ES module）が行う。`composeParams` の `inputs` は、`applyInputs` が写した値を受け取る。

## 段 3-4: プレビューへの統合も境界の外側

実時間とステップ刻みの対応（`karakuri-clock.mjs`）と駆動（`preview-driver.mjs`）は境界の外側で、毎ステップ `set_params` → `step` を呼ぶだけ。境界の呼び出し 4 つ・`karakuri-spec` v3 は変えない。規則は [preview.md §9・§10](preview.md)。

## 段 3-3: 入力適用も境界の外側

入力適用（`applyInputs` / `createInputLayer` / `inputTrace`）は境界に呼び出しを足さない。拒否（未知・非有限・範囲外・同じ駆動先の重複）は原子的で、拒否ログに残り、`set_params` へは何も渡らない。`load` は、入力写像の駆動先が物理の駆動先のとき `InvalidSpec` で拒否する。この層のソースは `fetch`・`XMLHttpRequest`・`WebSocket`・`sendBeacon`・`MediaRecorder`・`getUserMedia`・`toDataURL`・`toBlob`・外部 URL を含まず、静的な試験（`browser/test_input.mjs`）で固定している。
