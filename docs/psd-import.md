# PSD 取り込み（段 2-2）

[ADR 0002](decisions/0002-karakuri-stage2-browser-backend.md) 決定 2 の実装。
PSD から表示状態のラスターレイヤーとグループだけを取り込み、決定的なパーツ表と PNG 素材を出力する。
対応外の構造を 1 つでも含む PSD は、近似・焼き込み・無視をせず**全体を拒否**する。

実装は [tools/psd_import.py](../tools/psd_import.py)（Python 3 標準ライブラリのみ。テストは `tools/test_psd_import.py`、`sh test.sh` から実行）。
正本は本書の出力形式と素材ハッシュであり、実装言語ではない。

```sh
python3 tools/psd_import.py <入力.psd> --out <出力ディレクトリ>
```

## 終了コード

| コード | 意味 | stdout / stderr |
|---|---|---|
| `0` | 取り込み成功 | stdout に結果 JSON（`status: "ok"`、`parts_sha256`、`part_count`） |
| `1` | 取り込み拒否 | stdout に拒否 JSON。出力ディレクトリは作らない |
| `2` | 使用法・入出力エラー（入力が読めない、出力先が空でない既存物、引数不正） | stderr にエラー。出力は作らない |

出力は一時ディレクトリへ全て書いてから出力ディレクトリへ移す。拒否時・失敗時に部分的な出力は残らない。
`--out` は存在しないか空のディレクトリでなければならない。

## 出力

```
<out>/parts.json
<out>/assets/<sha256>.png
```

### `parts.json`

キーを辞書順に並べ、区切りは `,` と `:`（空白なし）、UTF-8（非 ASCII はそのまま）、末尾に改行 1 つ。

| 欄 | 型 | 内容 |
|---|---|---|
| `format` | String | `"karakuri-psd-parts"` |
| `version` | Int | `1` |
| `canvas` | `{width, height}` | PSD のキャンバス寸法 |
| `assets` | Array | `{id, sha256}`。`docs/spec-format.md` 3.1 の `assets[]` と同形。`id` 昇順 |
| `groups` | Array | `{path, draw_order_first, draw_order_last}`（構造情報。見出しの出現順＝ファイル順 DFS で先に開くもの順） |
| `parts` | Array | ラスターレイヤー 1 件 1 要素。`draw_order` 昇順 |

`parts[]`:

- `name`: グループ階層を含む一意パス（`/` 区切り。例 `head/face`）
- `x`, `y`: レイヤー左上の位置（キャンバス座標。負値あり）
- `width`, `height`: 大きさ（> 0）
- `draw_order`: 描画順（Int、0 始まりの連番）
- `opacity`: レイヤー不透明度（`0.0`〜`1.0`。PSD の 0〜255 を `/255` して小数 6 桁に丸める）
- `asset_id`, `asset_sha256`: 画像素材参照（`assets` の `id`・`sha256` と一致）

### 描画順の規則

PSD のレイヤー記録は下から上の順で並ぶ。この順（ファイル順）にグループを深さ優先で辿り、ラスターレイヤーだけに 0 から連番を付ける（グループは番号を持たず、`groups` に範囲だけ記録する）。番号が小さいほど先（下）に描かれる。同じ PSD からは常に同じ番号になる。

### 素材（PNG）の決定的書き出し規則

- 形式: RGBA 8-bit（色型 6）、インターレースなし。PSD にアルファチャンネルが無い場合はアルファ `255`。
- チャンクは `IHDR`、`IDAT`、`IEND` のみ（補助チャンク・時刻なし）。
- 各行はフィルタ種別 `0`。`IDAT` は zlib ヘッダ `78 01`、deflate の非圧縮（stored）ブロック（最大 65535 バイト）、Adler-32。圧縮ライブラリの版に依存しない。
- 素材識別子: `asset_sha256` は PNG ファイル全体の SHA-256（小文字 16 進 64 文字）、`asset_id` は `"asset_"` + その先頭 16 文字。ファイル名は `assets/<sha256>.png`。同一ピクセルのレイヤーは同じ素材を共有する。

同一の PSD バイト列からは常に同一の PNG・SHA-256・`parts.json` を出力する。

## 対応する PSD

PSD（version 1）、RGB、8-bit。レイヤー画像の圧縮は RAW・RLE・ZIP・ZIP（予測付き）に対応。

## 拒否規則

次のいずれかを含む PSD は全体を拒否する。拒否 JSON は理由を全件列挙する（最初の 1 件で止めない）。

| 理由コード | 内容 |
|---|---|
| `hidden` | 非表示のレイヤー・グループ |
| `fill_opacity` | 塗り不透明度が 1.0 未満のラスターレイヤー |
| `group_opacity` | 不透明度または塗り不透明度が 1.0 未満のグループ |
| `mask` | レイヤーマスク |
| `vector_mask` | ベクトルマスク |
| `clipping` | クリッピングマスク |
| `adjustment_layer` | 調整レイヤー |
| `layer_effect` | レイヤー効果 |
| `blend_mode` | Normal 以外のラスター、Pass Through / Normal 以外のグループ |
| `smart_object` | スマートオブジェクト |
| `text_layer` | テキストレイヤー |
| `shape_layer` | シェイプレイヤー |
| `fill_layer` | 塗りつぶしレイヤー |
| `unsupported_color_mode` | RGB 以外 |
| `unsupported_bit_depth` | 8-bit 以外 |
| `unsupported_version` | PSB（version 2）などの非対応版 |
| `duplicate_name` | グループパスを含む名前の重複（グループとレイヤーが同じパスの場合を含む） |
| `empty_layer` | 幅または高さが 0 のラスターレイヤー |
| `empty_group` | 子を持たないグループ |
| `invalid_name` | 空の名前、または `/` を含む名前 |
| `no_layers` | レイヤーが 1 つもない |
| `corrupt` | 入力破損（グループの対応不整合、ピクセルデータ不整合を含む） |

ヘッダーの理由（`unsupported_*`、ヘッダー破損）は全体に対する理由であり、レイヤーの解釈に進まない。レイヤーを特定できない破損も全体に対する単一の理由（`layer: null`）とする。

### 拒否 JSON

```json
{"format":"karakuri-psd-import-result","reasons":[{"code":"hidden","layer":"head/eye","message":"非表示（visible == false）"}],"status":"rejected","version":1}
```

- `layer`: グループパスを含むレイヤー名。全体に対する理由は `null`。
- `reasons` の順序はレイヤーのファイル順 DFS、同一レイヤー内は固定の検査順（決定的）。
- `message` は人間向けの説明で、機械処理は `code` と `layer` を使う。

## 範囲外

PSD への書き戻し、焼き込み・近似取り込み、moc3 等の既存形式、段 2-3 以降（ブラウザバックエンド・適合試験・レンダラ）。
