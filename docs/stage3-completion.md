# 段 3 完了条件への対応表（段 3-4 時点）

[ADR 0001](decisions/0001-karakuri-motion-spec-and-validation.md) 決定 7 の段 3 の完了条件は「各機能の仕様と検査（物理の上限を含む）が通り、動く」。
[ADR 0003](decisions/0003-karakuri-stage3-physics-motion-lipsync-tracking.md) 決定 6 は、これが 3-1〜3-4 の完了で満たされるとした。下の表は、決定ごとの証拠（文書・実装・試験）へのリンクである。
**検査が通ることは、見た目の良さ（自然か・かわいいか）を保証しない。それは人間が実表示で判断する。** カメラ入力・音声入力源は完了条件に含めない（決定 4・決定 6）。

| 決定 | 内容 | 証拠（仕様・文書） | 証拠（実装） | 証拠（試験） |
|---|---|---|---|---|
| ADR 0003 決定 1 | 物理の揺れは境界の内側の `step()` で積分（v2 の `physics[]`） | [spec-format.md §3.7](spec-format.md)、[backend-boundary.md](backend-boundary.md) | `sigil/karakuri/checker.sigil`（物理の静的検査）、`reference.sigil`（積分）、`browser/karakuri-backend.mjs` | `test.sh`（物理の反例・`--steps`）、`browser/test_backend.mjs`、`browser/test_conformance.mjs`、[conformance.md](conformance.md)（物理の適合）。**物理の上限**: 加速度・最大変位・安定性条件の静的検査（`physics_limits` / `physics_stability`） |
| ADR 0003 決定 2 | 表情・モーションはステップ番号で宣言する決定的な再生（境界の外側。v3） | [spec-format.md §3.7a](spec-format.md)、[conformance.md §7](conformance.md) | `browser/karakuri-playback.mjs`、`reference.sigil`（`--expression` / `--motion`）、チェッカの `expressions` / `motions` | `test.sh`、`browser/test_backend.mjs`（再生）、`browser/test_conformance.mjs`（`comparePlayback`・意図的破壊） |
| ADR 0003 決定 3 | 口パクは開き度（0〜1）の写像の宣言と検査に限る | [spec-format.md §3.3](spec-format.md)（入力の適用） | サンプルの `lip_mouth_open`、`browser/karakuri-input.mjs` | `browser/test_input.mjs`（`mouth_open_level` → `mouth_open`、拒否、優先順位）、チェッカの `input_mapping_range`（キー範囲が入力範囲を覆わない写像は反例） |
| ADR 0003 決定 4 | 顔追従入力は数値だけ。映像は境界の中に入れない | [spec-format.md §3.3](spec-format.md)、[preview.md §9](preview.md) | `karakuri-input.mjs`（有限な数値だけ・原子的な拒否）、`browser/preview/preview-driver.mjs`（マウス位置の正規化） | `browser/test_input.mjs`・`browser/test_preview_drive.mjs`: **静的プライバシー試験**（プレビュー全体の全ソースに `fetch`・`XMLHttpRequest`・`WebSocket`・`sendBeacon`・`MediaRecorder`・`getUserMedia`・`toDataURL`・`toBlob`・外部 URL が無い） |
| ADR 0003 決定 5 | 境界 4 呼び出しは変えない。版は 1 回だけ上げる（v3） | [spec-format.md §1](spec-format.md)、[backend-boundary.md](backend-boundary.md) | `browser/karakuri-backend.mjs`（`load` / `set_params` / `step` / `frame`） | `browser/test_input.mjs`（境界の名前・引数の数、仕様は v3 のまま）、`test.sh`（版ゲート） |
| ADR 0003 決定 6 | 段の分割と各段の完了条件 | 本表、[preview.md §9〜§11](preview.md) | 3-1 PR #24 / 3-2 PR #26 / 3-3 PR #28 / 3-4 本 PR | 各段の `test.sh` 全量（CI `checker`） |
| ADR 0001 決定 7（段 3） | 各機能の仕様と検査（物理の上限を含む）が通り、動く | 上の各行 | プレビュー（[preview.md §9](preview.md)）: 物理・モーション・表情・マウス入力・口パクが動く | 実ブラウザの画像（[preview.md §9](preview.md) の 3 枚）、`browser/test_preview_drive.mjs` |
| ADR 0003 限界 | 実時間とステップ刻みの対応 | [preview.md §10](preview.md) | `browser/karakuri-clock.mjs` | `browser/test_preview_drive.mjs`（追い上げ上限・端数・決定性） |

## 完了していないこと（段 3 の外）

- カメラのトラッカー数値アダプタ（別 ADR、3-5 以降。決定 4 の条件を ADR で決めてから）、音声入力源アダプタ（Web Audio 等。別 ADR）。
- 母音切替・音素からの口形決定、Live2D 互換の主張、moc3 等の取り込み・書き出し、Atelier 連携・forge-attest の出所証明（段 4 以降）。
- 見た目の良さの判定（人間）、実物のシジの素材（現状は合成素材）、描画のピクセル単位の保証（[preview.md §8](preview.md)）。
