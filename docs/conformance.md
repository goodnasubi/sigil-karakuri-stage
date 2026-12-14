# 適合試験（段 2-4）

ADR 0002 決定 3「参照実装と許容誤差の宣言方法」と段割り 2-4 の実装。理念は ADR 0002 のとおり、**仕様が正本であり、実行部は交換可能なバックエンド**である。
適合試験は `karakuri-spec` JSON 内の `conformance` 節だけを読んで判定し、試験コード側への許容誤差のハードコードやバックエンド側の自己申告値は使わない。

- 比較器: `browser/karakuri-conformance.mjs`（外部依存なし・Node.js 固有 API なしの ES module）
- ランナー: `browser/run_conformance.mjs`（Node.js。参照実装の実行と前段ゲート）
- 試験: `browser/test_conformance.mjs`（`test.sh` が実行する）

## 1. 手順

```
node browser/run_conformance.mjs <spec.json> --checker <チェッカ> --reference <Sigil 参照実装> [--params '<JSON>']... [--steps 0,1,5]
```

1. **前段ゲート**: 段 1 仕様チェッカの `verdict == "verified"`（終了コード `0`）の仕様だけを通す（ADR 0002「段 1 成果の受け取り方」2）。
   `counterexample`（終了コード `1`）・`unverified`（終了コード `2`）の仕様、チェッカを実行できない場合は、比較へ進まず拒否する（ランナーの終了コード `2`）。
2. **ケース**: パラメータの組（既定値、全パラメータ最小値、全パラメータ最大値、`--params` で渡した代表点）× ステップ数（既定は `0`・`1`・`5`）。
3. 各ケースで同じ仕様・同じパラメータ・同じステップ数から `FrameDrawList` を 2 つ得る。
   - 参照実装: `reference <spec.json> [--params <file>] --step-count N`
   - ブラウザバックエンド: `load` → `set_params` → `step(spec.step_dt)` を N 回 → `frame`。素材のバイト列は書き出し器サンプルの既知の文字列 `karakuri:sample:siji:<素材ID>:v1`（段 2-3 の試験と同じ）
4. 比較器 `compareFrames(spec, actual, reference)` が下の規則で比べる。不合格は全件を集めて出力する（最初の 1 件で止めない）。

終了コード: `0` 全件合格、`1` 不合格、`2` 前段ゲートで拒否または使い方の誤り。

## 2. 判定規則

許容誤差は `spec.conformance.tolerances` だけから読む。欠落・非有限・負の値は暗黙の既定値で補わず拒否する（`readTolerances`）。

| 対象 | 規則 |
|---|---|
| `commands[i].vertices` の各座標 | `tolerances.vertex_position`: `\|a - r\| <= abs + rel * \|r\|`（`a` はバックエンド、`r` は参照） |
| `commands[i].draw_order`（実効描画順） | `tolerances.draw_order`: 同じ式 |
| `a` または `r` が非有限（`NaN`・`±Infinity`）・数値でない | 許容誤差に関わらず無条件で不合格 |
| `commands` の列の順序（タイブレーク規則を含む）・件数 | 完全一致（インデックスごとに `part_id` が一致すること） |
| `part_id`・`asset_id`・`asset_sha256`・`triangles`・`spec_digest`・`step_count`・`opacity`・`uvs`、欄の集合 | 完全一致（`opacity`・`uvs` は仕様からそのまま写る値で、許容誤差の対象にしない） |
| `tolerances.parameter_value` | `frame` の比較では使わない。**再生の適合**（§7）が使う |
| `tolerances.physics_output` | **物理の適合**（§6）が使う。`frame` の比較には使わない |

不合格の出力は、パーツ・欄・実測値・参照値・許容誤差（上限 `abs + rel * |r|`）を 1 行ずつ示す（`formatFailure`）。

## 6. 物理の適合（段 3-1）

`runPhysicsConformance`（`browser/run_conformance.mjs`）は、前段ゲート（チェッカ `verified`）を通った仕様について、参照実装の積分記録（`--steps`）とバックエンドの物理の状態（`handle.physics_state` / `physics_log`。`FrameDrawList` には速度・加速度が無いための読み取り専用プロパティ）を**ステップごと**に比べる。

- 入力列の `impulse_max` の静止値は `0` を入力パラメータの宣言範囲に収めた値（[spec-format.md §3.7](spec-format.md)）。
- 入力列: `step_max` / `step_min` / `impulse_max` / `oscillate_full` / `ramp` の 5 種 × 長さ 2 種（`validation.physics_steps` とその 10 倍）。
- 変位・速度・加速度: `tolerances.physics_output` の `|a - r| <= abs + rel * |r|`。非有限は無条件で不合格。
- 物理記録（`physics_log`）は最大 1024 件で古い順に落ちる。ハーネスは `seq` から落ちた件数 `saturation_offset` と総数 `saturation_total` を求め、参照実装の飽和記録のうち保持範囲だけを完全一致で比べ、総数も照合する（長い列・`ramp` で飽和が 1024 件を超えても、積分が一致していれば不合格にならない）。
- 入力値・ステップ番号・件数・物理 ID・`step_count`・`sequence`・`spec_digest`・欄の集合・**飽和記録（ステップ・物理 ID・上限の種別）**は完全一致。
- `frame` の比較は、物理のある仕様では `step 0` だけ（駆動先は `set_params` で設定できない）。`step > 0` の描画は、積分記録から求めた駆動先の値で参照実装が作った `frame` とバックエンドの `frame` を比べる `frame:<列>` ケースで見る。ハーネスは駆動先パラメータを `set_params` の組から除く。
- 意図的破壊（`browser/test_conformance.mjs`）: 許容誤差の超過・飽和順序の入れ替え・NaN/Infinity・飽和記録や入力値の不一致は不合格。チェッカの上限検査の反例と実行部の最初の飽和が、同じステップ・同じ上限で起きることも試験で固定する。

## 7. 表情・モーション再生の適合（段 3-2）

`runPlaybackConformance`（`browser/run_conformance.mjs`）は、前段ゲート（チェッカ `verified`）を通った仕様について、参照実装の再生値（`--expression <ID>`、`--motion <ID> --motion-steps <N>`）と再生モジュール（`browser/karakuri-playback.mjs`）の値を `comparePlayback` で比べる。

- 許容誤差は `tolerances.parameter_value` だけ（`|a - r| <= abs + rel * |r|`。非有限は無条件で不合格）。形式・版・`spec_digest`・ID・`param_id` の並び・`step_count`・値の個数・欄の集合は完全一致。
- ステップ: モーションごとに `3 * duration_steps + 5` ステップ（ループの境目を 3 回以上またぐ。`step == duration_steps`・先頭キー前・最終キー後を含む）。
- 再生した値を合成し（`composeParams`）、バックエンドの `set_params` に渡した `frame` が、同じ値を参照実装の `--params` に渡した `frame` と一致することも見る（先頭・先頭キー付近・周期の境目・周期 2 倍の頭・最後）。
- 意図的破壊（`browser/test_conformance.mjs`）: 許容誤差の超過・NaN/Infinity・ループの剰余の誤り・1 ステップのずれ・保持の誤り・値やトラックの欠け・ID・版・`spec_digest` の食い違い・余分な欄は不合格。

## 6b. 入力適用の適合（段 3-3）

`runInputConformance`（`browser/run_conformance.mjs`）は、前段ゲート通過後、入力名ごとの固定の数値列（入力範囲の 33 点等分・キー点と中点）と、駆動先が重ならない入力の同時指定を、参照実装（`--input-trace`）と入力適用層（`inputTrace`）で比べる（`compareInputTrace`。許容誤差は `tolerances.parameter_value` だけ。形式・版・`spec_digest`・入力名・写像 ID・`param_id`・`step_count`・値の個数・欄の集合は完全一致）。適用した値は `composeParams` と `set_params` を通し、`frame` が参照実装の `--params` の `frame` と一致することも見る。意図的破壊（許容誤差超過・NaN/Infinity・1 ステップのずれ・写像・駆動先の取り違え・欠け・余分な欄・ダイジェスト食い違い）は `browser/test_input.mjs` で不合格を確認する。

## 3. 意図的破壊ケース（`browser/test_conformance.mjs`）

- 許容誤差の境界: 全頂点座標・全要素について、上限の半分ずれは合格、2 倍ずれは不合格。二進で正確な数による「上限ちょうどは合格・超えれば不合格」。`draw_order` の超過。
- 描画順入替: `commands` の順序を入れ替えた複製（数値は各要素で一致）は、許容誤差を極端に広げても不合格。
- `NaN`・`±Infinity`: 頂点座標・`draw_order`・参照側の非有限・数値でない値は、許容誤差が `1e300` でも不合格。
- 完全一致欄（`opacity`・`uvs`・`triangles`・`asset_*`・`spec_digest`・`step_count`・件数・欄の集合）は、許容誤差を広げても緩まない。
- 前段ゲート: 反例の仕様（`stretch_violation`）・未検証の仕様（ダイジェスト改ざん）・存在しないチェッカでは比較へ進まない。
- 統合: ランナーの比較前にバックエンド出力を改ざんし、全パラメータ・ステップで不合格になること、範囲内のずれは合格することを確認する。

## 4. 許容誤差の出所とダイジェスト

許容誤差が仕様の `conformance` 節から読まれていることは、**比較器単体の確認**で示す。同じ実測値・参照値に対し、仕様の `tolerances` を書き換えると合否が変わる
（比較器はダイジェストを検証せず、渡された仕様の許容誤差を使う）。一方、許容誤差を書き換えた仕様をバックエンドの `load` へ渡すと、ダイジェスト不一致（`LoadError`）で拒否される
（`conformance` 節はダイジェスト対象）。ダイジェストを再計算して再署名した場合だけ受理される。つまり許容誤差を黙って広げた仕様は、バックエンド側の `load` で検知され、
ダイジェストの完全一致要求（`spec_digest`）とは衝突しない。仕様を書き換える試験は、この比較器単体の確認に限る。

## 5. 未検証の範囲（`verified` でも残るもの）

- **有限点検査**: チェッカの `verified` は有限個のパラメータ点・入力列での検査結果であり、全域の証明ではない。適合試験も同様に、既定値・全最小・全最大・代表点の有限個と、ステップ数 `0`・`1`・`5` だけを比べる。
- 対象の仕様はサンプル仕様（書き出し器の出力）とタイブレーク用バリアントだけで、他の仕様・キャラクターには試験していない。
- バックエンドは参照実装の評価規則（演算の順序・補助関数）を同じ手順で移植しており、現状は出力が完全一致する。そのため許容誤差の実効的な余裕（どの程度ずれても通るか）は
  実測では使われておらず、バックエンドと参照実装が同じ誤りを共有する場合（共通原因の誤り）は、この比較では検出できない。
- 物理（揺れ）は段 3。`step` はステップ数を進めるだけで有効パラメータを変えない（段 2-3）ため、ステップ数を変えた比較は物理を動かさない。
- `conformance.reference_impl.digest`（参照実装の識別子）が、比べた参照実装の実際のビルドと対応することは、本段では検証しない（宣言の書式検査のみ）。
- 実行環境は Node.js のみ。ブラウザ（Chromium・Firefox・Safari）での実行は適合試験に含めない（段 2-5 のレンダラ以降）。
