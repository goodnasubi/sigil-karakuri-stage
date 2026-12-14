# WebGL2 最小レンダラとシジ 1 キャラクターの動作プレビュー（段 2-5・3-4）

[ADR 0002](decisions/0002-karakuri-stage2-browser-backend.md) の段 2-5。段 2-2（PSD 取り込み）・2-3（ブラウザバックエンド境界）・2-4（適合試験）の成果を、実ブラウザの画面につなぐ。
**描画の見た目の良さ（かわいいか・自然か）はこの段では判定しない。人間が実表示を見て判断する。**

## 1. 構成

| 要素 | ファイル | 役割 |
|---|---|---|
| レンダラ | `browser/karakuri-renderer.mjs` | `FrameDrawList` と素材だけを受け取り WebGL2 で描く。外部ライブラリ・CDN に依存しない（import は相対パスだけ。`test_renderer.mjs` が静的に検査） |
| 合成素材 | `tools/make_siji_psd.py` | 合成 PSD「シジ（仮）」を決定的に作る（§3） |
| データ生成 | `browser/preview/build_preview_data.mjs` | PSD → 取り込み → 仕様の素材ハッシュ差し替えと再署名 → 段 1 チェッカ `verified` を要求 → 仕様・素材・結果・出自を出力。ページが読む `preview-data.mjs`（仕様・結果・出自・素材の base64 を JSON のリテラルで持つ生成物）も出す（段 3-4: ページのソースに `fetch` を持たないため） |
| モデル | `browser/preview/preview-model.mjs` | バックエンド境界（`load`/`set_params`/`step`/`frame`）とレンダラをつなぐ（DOM なし） |
| 駆動（段 3-4） | `browser/preview/preview-driver.mjs`、`browser/karakuri-clock.mjs` | 時計（実時間 → ステップ数）・入力適用・表情・モーション・物理の統合。毎ステップ `composeParams` → `set_params` → `step`（DOM なし。§10） |
| 表示 | `browser/preview/preview-view.mjs`、`index.html`、`preview.mjs` | 判定・ダイジェスト・未検証の範囲・素材の出自・失敗理由・拒否の記録を表示し、スライダーでパラメータを動かす |
| 配信・撮影 | `browser/preview/serve.mjs`、`capture.mjs` | `node:http` の静的配信（127.0.0.1 のみ）と、Playwright での画面撮影（CI の試験には含めない手動手順） |

## 2. レンダラの規則（ADR 0002 決定 1）

- 頂点シェーダーはビューポート変換（拡縮と平行移動）だけ。フラグメントシェーダーはテクスチャのサンプリング × パーツ不透明度だけ。
- 合成は通常のアルファ合成（`SRC_ALPHA, ONE_MINUS_SRC_ALPHA`）だけ。深度バッファ・並べ替えは使わず、**描画順は `commands` の並びのまま**（並べ替えはバックエンド `frame()` の責務）。
- 非通常ブレンド・ポストエフェクト・カスタムシェーダーは扱わない（範囲外）。
- **座標系**（仕様は軸と UV の向きを定義していないため、この段で次のように決めて文書化する。§6 に報告）: モデル座標は y 上向き、UV は左下原点（OpenGL の慣例）。画像の上端が v = 1。見本仕様（顔 ±100、前髪が上、リボンが上端 y 60〜100、UV が (0,0)(1,0)(0,1)(1,1) を頂点 (−,−)(+,−)(−,+)(+,+) に対応）と合う。`ImageBitmap` の取り込みでは `UNPACK_FLIP_Y_WEBGL` が効かないため、上下反転は復号時（`imageOrientation: 'flipY'`）に行う。
- **失敗は閉じる**: `webgl2` コンテキストを取得できなければ「WebGL2未対応（描画不可）」で `WebGL2Unavailable`、コンテキストを失ったら `ContextLost` で失敗し、**Canvas2D や `webgl` へ黙って落ちない**（要求するコンテキストは `webgl2` だけ）。素材のバイト列が宣言ハッシュと一致しない・復号できない、`FrameDrawList` に非有限・範囲外の添字・不正な不透明度・未知の素材がある場合も、**1 つも描かずに**型付きエラーで失敗する。

## 3. 素材: 合成素材を使う理由

実物のシジの PSD は、リポジトリ内外（この実行環境を含む）のどこにも見当たらなかった。Issue #19 の「代替素材を使う場合は理由を説明」に従い、見本仕様（`sigil/karakuri/sample_spec.sigil`）の素材 ID・メッシュの大きさに合わせた**合成素材**「シジ（仮）」を `tools/make_siji_psd.py` で作る（200×200 のキャンバス、レイヤー `face_base`・`hair_front`・`ribbon_top`）。絵は幾何学図形だけの仮のもので、キャラクターの最終的な見た目を表さない。出自は `provenance.json` の `material.kind: "synthetic"` と `reason` に記録し、画面にも表示する。

実物の PSD が用意できたら、`psd_import.py` の入力をそれに替えれば同じ経路を通る（レイヤー名を見本仕様の素材 ID に合わせる必要がある）。

## 4. 経路と素材ハッシュの差し替え

見本仕様の素材ハッシュは `karakuri:sample:siji:<素材ID>:v1` の SHA-256（画像ではない文字列）で、PSD 取り込みの PNG とは一致しない。そのためデータ生成は、取り込み結果（`parts.json`）の PSD レイヤー名を見本仕様の素材 ID に**名前で**対応づけ、`spec.assets[].sha256` と `spec.parts[].asset_hash` の**両方**を PNG の SHA-256 に差し替え、`digest` を再計算して署名し直す。これ以外の欄（メッシュ・パラメータ・デフォーマ・物理・`conformance` など）は変えない。対応づけできない素材があれば失敗する。差し替え後の仕様は段 1 チェッカに通し、`verified`（終了コード 0）でなければ以降に進まない（プレビューページも `verdict` が `verified` でなければ描画しない）。

## 5. 手順

```sh
# 書き出し器・チェッカのビルドは test.sh と同じ（sigil が PATH にある前提）
sigil build --root sigil --raw-argv sigil/karakuri/export.sigil main -o "$tmp/export"
sigil build --root sigil --raw-argv sigil/karakuri/checker.sigil main -o "$tmp/checker"
"$tmp/export" > "$tmp/sample.json"

# プレビュー用データの生成（出力先は存在しないか空）
node browser/preview/build_preview_data.mjs "$tmp/sample.json" --checker "$tmp/checker" --out "$tmp/preview-data"

# 配信して、ブラウザで http://127.0.0.1:8765/ を開く
node browser/preview/serve.mjs "$tmp/preview-data"

# 画面の撮影（Playwright の Chromium。--no-webgl で WebGL2 を無効にした失敗表示も撮る）
node browser/preview/capture.mjs "$tmp/preview-data" docs/preview
node browser/preview/capture.mjs "$tmp/preview-data" docs/preview --no-webgl
```

`node browser/test_renderer.mjs`（偽 GL でレンダラの規則）と `node browser/test_preview.mjs <サンプル JSON> <チェッカ>`（経路全体）は `test.sh` が実行する（Node.js と python3 だけで動く）。実ブラウザでの表示は上の手順で別に確認する（CI の試験には含めない）。

## 6. 実表示の確認（画像）

ソフトウェア GL（SwiftShader）の Chromium（`WebGL 2.0 (OpenGL ES 3.0 Chromium)`）で撮影。コンソールエラーなし。

| 画像 | 内容 |
|---|---|
| [preview-default.png](preview/preview-default.png) | 既定パラメータ。チェッカ判定 `verified`、未検証の範囲の表示、合成素材の表示 |
| [preview-pose.png](preview/preview-pose.png) | `head_yaw = 20`・`hair_sway = 0.8`（`set_params` → `frame` → 描画）。顔・前髪・リボンが変形して動く。**この画像は段 2-5 時点のもの**で、段 3-1 から `hair_sway` は物理の駆動先となり `set_params` では設定できない（`physics_driven` で拒否。プレビューへの物理の統合は段 3-4）。`capture.mjs` は `head_yaw` だけで撮り直す |
| [preview-nan-rejected.png](preview/preview-nan-rejected.png) | `head_yaw` に NaN を送ると拒否され、絵と直前の状態が変わらず、拒否の記録が出る |
| [preview-no-webgl2.png](preview/preview-no-webgl2.png) | WebGL2 を無効にした環境: 「描画できません: WebGL2未対応（描画不可）」と明示。絵は描かない |

**見た目の良さの判定は人間が行う**（この画像は合成素材の動作確認であり、最終的なシジの見た目の確認ではない）。

## 7. ADR 0001 決定 7「段 2」完了条件との対応

| 完了条件 | 確認 |
|---|---|
| PSD から素材を取り込み（扱えない構造は拒否）、仕様で動かせる | `psd_import.py`（段 2-2）で取り込み、`build_preview_data.mjs` が仕様に結びつけ、`preview-pose.png` で動く。拒否は段 2-2 の試験（`tools/test_psd_import.py`）、対応づけできない素材はデータ生成が失敗（`test_preview.mjs`） |
| 実行時にパラメータの範囲外が拒否される | プレビュー経路の `set_params` が NaN・Infinity・範囲外・未知 ID・文字列を拒否し、直前の状態と描画指示を保つ（`test_preview.mjs`、`preview-nan-rejected.png`） |
| 参照実装との適合試験（許容誤差内）が通る | 段 2-4（`run_conformance.mjs`、`test.sh` が実行）。プレビューが描くのはそのバックエンド `frame()` の出力 |
| （段 2-5 固有）WebGL2 非対応・コンテキスト喪失で明示的に失敗する | `test_renderer.mjs`、`preview-no-webgl2.png` |
| （段 2-5 固有）`has_unverified_scope: true` が画面に出る | `preview-view.mjs` の `id="unverified-scope"`（`test_preview.mjs` が true で出る・false で出ないを検査）、`preview-default.png` |

## 8. 未検証の範囲（`verified` でも残るもの）

- 描画の**ピクセル単位の正しさ**は検査していない（偽 GL の試験は呼び出し列・規則を確かめるもので、実 GPU の出力ではない）。実ブラウザの画面確認は上の画像 1 環境（ソフトウェア GL の Chromium）のみで、GPU・他ブラウザ・他 OS は未確認。
- 全域検査は有限のサンプル点のみ（チェッカの `unverified_scope` のとおり）。
- 素材は合成素材。実物のシジでの確認は未実施。
- `conformance.reference_impl.digest` と実際の参照実装の対応は、段 2-4 の文書のとおり未検証。

## 9. 段 3-4: 物理・モーション・表情・入力のプレビュー統合

[ADR 0003](decisions/0003-karakuri-stage3-physics-motion-lipsync-tracking.md) 決定 6 の 3-4。プレビュー（合成素材のまま）で、物理の揺れ・モーション再生・表情・マウス入力・口の開き度が動く。境界の呼び出し 4 つ（`load` / `set_params` / `step` / `frame`）の名前・型と `karakuri-spec` v3 は変えない。

- **駆動**（`preview-driver.mjs`）: 毎ステップ、入力適用（`karakuri-input.mjs`）→ 合成（`composeParams`: 既定値 < 表情 < 入力写像 < モーション）→ `set_params` → `step`。物理の駆動先（`hair_sway`）は合成に含めず、`step` の内側の物理が `head_yaw` に追従して動かす。
- **入力**は有限な数値だけ。マウス位置はキャンバス上の位置を `[-1, 1]`（y は上向き、範囲外は端に丸める）に正規化した `pointer_x`・`pointer_y`、口の開き度は `mouth_open_level`（画面上のスライダー、または固定の数値列 `MOUTH_SEQUENCE` を `MOUTH_HOLD_STEPS` ステップずつ保って周回。ステップ番号だけで決まる）。映像・画像・音声を受け取らず、保存も外部送信もしない。入力適用層が範囲外・非有限・未知の入力名を部分適用せず拒否し、拒否ログに残る（そのステップは入力を適用せず、画面に出る）。`pointer_y` はサンプルの仕様に写像が無いので適用先が無く、渡さない（正規化の数値としては用意している）。
- **画面**: 「再生 / 停止」、表情・モーションの選択、「マウス位置で顔を追う」、口の開き度、口パクの固定列。再生中は駆動が毎ステップ全パラメータを決めるので手動のスライダーは無効にし、停止中だけ動かせる。スマホ幅（1 列、横スクロールなし）で使える。
- **静的なプライバシー試験**（ADR 0003 決定 4）: `browser/test_preview_drive.mjs` が、ページの入口（`preview.mjs`）から相対 import をたどった**全ソース**（駆動・モデル・表示・入力適用・再生・時計・レンダラ・バックエンド）と `index.html` に、`fetch`・`XMLHttpRequest`・`WebSocket`・`sendBeacon`・`MediaRecorder`・`getUserMedia`・`toDataURL`・`toBlob`・外部 URL などが含まれないことを確かめる（コメントは除く）。入口から追えるファイルが増えれば自動で対象に入る（静的 import・副作用 import・`export … from`、単一・二重引用符を追い、追えない import の形が残れば試験が落ちる。コメント除去は文字列リテラルの中の `//` を消さない）。生成データ（`preview-data.mjs`）は URL・import を含まない JSON のリテラルだけであることを別に確かめる。配信（`serve.mjs`）・撮影（`capture.mjs`）・データ生成は Node.js 側の道具でページには入らない。

### 実表示の確認（段 3-4。ソフトウェア GL の Chromium、コンソールエラーなし）

| 画像 | 内容 |
|---|---|
| [preview-motion-expression.png](preview/preview-motion-expression.png) | 表情 `sleepy` ＋ モーション `nod`（ステップ 11 まで）。`head_yaw = 15`・`eye_open = 0.5`（モーションが表情を上書き）|
| [preview-pointer-mouth-physics.png](preview/preview-pointer-mouth-physics.png) | マウス位置（キャンバス右端付近 → `pointer_x ≒ 0.90`）で `head_yaw ≒ 26.9`、口の開き度 0.5 → `mouth_open = 0.7`、40 ステップ進めて物理が `hair_sway` を揺らした状態 |
| [preview-mobile.png](preview/preview-mobile.png) | スマホ幅（390×844、タッチ端末の設定）。1 列で表示され、横スクロールなし（`scrollWidth = 390`）。モーション `sweep` のステップ 20 |

実時間の再生（`requestAnimationFrame`）も撮影手順で動かし、1.2 秒の再生で 116 ステップ進み、追い上げで捨てたステップは 0 だった。`capture.mjs` は画像の再現性のため、**ステップ数を決めて進めた状態**を撮る（実時間のフレーム数に依存しない）。**見た目の良さ（自然か・かわいいか）の判定は人間が行う。**

## 10. 実時間とステップ刻みの対応（段 3-4 で決定。ADR 0003「限界」で 3-4 に委ねられた点）

`karakuri-clock.mjs`（純関数）の規則:

- 1 ステップは仕様の `step_dt`（秒。サンプルは 0.016）。描画フレームの経過時間（ミリ秒）を蓄積し、`step_dt` ごとに 1 ステップ進める。蓄積は `step_dt` 未満の端数だけを持ち越す。
- **追い上げの上限は 1 フレーム 5 ステップ**（`MAX_CATCH_UP_STEPS`）。遅れがそれを超えても超えた分は**捨てる**（追い上げない）。タブが裏に回った後などに大量のステップを一度に走らせて固まるのを防ぐ。捨てた分は画面に「追い上げで捨てたステップ」として出す。
- 経過時間が非有限・負の値は 0 として扱う（時計の逆行・NaN で状態を壊さない）。
- **決定的再生は壊さない**: 時計は実行するステップの**数**だけを決め、値の計算には入らない。状態は「実行したステップ番号の列」だけで決まる。フレームの切り方（細かい・粗い・不規則）が違っても、同じステップ数なら同じ状態になる（`test_preview_drive.mjs` が固定）。捨てたステップがあると、その分だけ再生は壁時計より遅れる（遅れを取り戻さない）。
- 60 fps の表示で 1 フレームは約 16.7 ms で、`step_dt = 0.016` なので通常は 1 フレーム 1 ステップ（約 4% の端数が蓄積して、まれに 2 ステップ）。上限 5 は、約 83 ms 以上の遅れ（12 fps 未満）から捨て始める値。

## 11. 段 2-5 引き継ぎ軽微指摘の扱い（PR #20 のレビュー）

| 指摘 | 扱い |
|---|---|
| `createRenderer` が途中で失敗したとき GL 資源が解放されない | **本段で修正**。失敗する各経路でシェーダー・プログラム・作成済みテクスチャ・イベントリスナを解放する（`test_renderer.mjs` が偽 GL の呼び出し列で固定。`dispose` もシェーダーを解放） |
| 「任意の値を送る」フォームの空欄が黙って 0 になる | **本段で修正**。空欄・空白だけは送らずメッセージを出す（`parseRawValue`。`NaN`・`Infinity` は検査用にそのまま通す。`test_preview_drive.mjs` が固定） |
| 画像の再現性（`antialias: true`・`preserveDrawingBuffer: true` の記述、GPU・ドライバ依存） | **修正せず記録**。画像はソフトウェア GL（SwiftShader）の 1 環境の撮影で、ピクセル単位の一致は保証しない（§8）。撮影は「ステップ数を決めた状態」を撮って、実時間のフレーム数に依存させない。アンチエイリアスの有無・GPU 差は画素に出るが、`frame()` の出力（座標・描画順・不透明度）は適合試験で保証済みで、描画の見た目は人間の判断に残る |

段 3-3 再レビューの観測（`composeParams` が通常オブジェクトへの代入で、パラメータ ID `__proto__` の値が落ちる）も本段で修正した。`Map` で重ねて `Object.fromEntries` で作る（`expressionValues`・`motionValues` も同様）。`browser/test_input.mjs` が既定値・表情・入力・モーションの各層で固定する（修正前のコードでは失敗することを確認済み）。
