#!/bin/sh
# Karakuri 段1・段2-1 仕様チェッカおよび Sigil 参照実装のテスト。
# sigil が PATH にある前提（CI では版固定で build する）。
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# 1. Sigil モジュールの型検査・効果検査
sigil check --root sigil sigil/karakuri/types.sigil
sigil check --root sigil sigil/karakuri/sample_spec.sigil
sigil check --root sigil sigil/karakuri/export.sigil
sigil check --root sigil sigil/karakuri/checker.sigil
sigil check --root sigil sigil/karakuri/ref_eval.sigil

# 2. 書き出し器・チェッカ・参照実装をネイティブビルド
sigil build --root sigil --raw-argv sigil/karakuri/export.sigil main -o "$tmp/export"
sigil build --root sigil --raw-argv sigil/karakuri/checker.sigil main -o "$tmp/checker"
sigil build --root sigil --raw-argv sigil/karakuri/ref_eval.sigil main -o "$tmp/ref_eval"
exporter="$tmp/export"
checker="$tmp/checker"
ref_eval="$tmp/ref_eval"

# 3. 書き出しの決定性（karakuri-spec v2）: 2回書き出して完全一致（同じ JSON とダイジェスト）
"$exporter" > "$tmp/sample1.json"
"$exporter" > "$tmp/sample2.json"
cmp -s "$tmp/sample1.json" "$tmp/sample2.json"
grep -q '"format":"karakuri-spec"' "$tmp/sample1.json"
grep -q '"version":2' "$tmp/sample1.json"
grep -q '"digest":"[0-9a-f]\{64\}"' "$tmp/sample1.json"
grep -q '"step_dt":0.016' "$tmp/sample1.json"
grep -q '"conformance":{' "$tmp/sample1.json"
grep -q '"uvs":\[' "$tmp/sample1.json"
grep -q '"opacity":' "$tmp/sample1.json"
echo "ok: deterministic v2 export"

# 4. 正常系: 終了コード0、verdict=verified（検証済み）、未検証の範囲あり明示、カバレッジ記録
out=$("$checker" "$tmp/sample1.json")
echo "$out" | grep -q '"format":"karakuri-check-result"'
echo "$out" | grep -q '"verdict":"verified"'
echo "$out" | grep -q '"verdict_ja":"検証済み"'
echo "$out" | grep -q '"has_unverified_scope":true'
echo "$out" | grep -q '未検証の範囲あり'
echo "$out" | grep -q '"id":"step_dt","reason":[^}]*"verdict":"verified"'
echo "$out" | grep -q '"id":"conformance","reason":[^}]*"verdict":"verified"'
echo "$out" | grep -q '"parameter_points_checked":45'
echo "$out" | grep -q '"random_seed":42'
echo "$out" | grep -q '"counterexamples":\[\]'
echo "ok: valid v2 sample spec (exit 0)"

# 5. 壊した仕様: 終了コード1、verdict=counterexample（反例あり）、想定した検査IDと反例種別
expect_counterexample() {
  variant=$1
  check_id=$2
  ce_kind=$3
  "$exporter" --variant "$variant" > "$tmp/$variant.json"
  set +e
  out=$("$checker" "$tmp/$variant.json")
  code=$?
  set -e
  if [ "$code" -ne 1 ]; then
    echo "NG: $variant は終了コード 1 のはずが $code"
    echo "$out"
    exit 1
  fi
  echo "$out" | grep -q '"verdict":"counterexample"'
  echo "$out" | grep -q '"verdict_ja":"反例あり"'
  echo "$out" | grep -q "\"id\":\"$check_id\",\"reason\":[^}]*\"verdict\":\"counterexample\""
  echo "$out" | grep -q "\"kind\":\"$ce_kind\""
  echo "ok: $variant (exit 1, $check_id / $ce_kind)"
}

expect_counterexample broken_ref references broken_reference
expect_counterexample deformer_cycle deformer_cycles deformer_cycle
expect_counterexample param_range param_ranges param_range
expect_counterexample physics_unstable physics_stability physics_stability
expect_counterexample draw_order_dup draw_order draw_order
expect_counterexample asset_hash_mismatch asset_hashes asset_hash
expect_counterexample stretch_violation stretch_ratio stretch_ratio
expect_counterexample order_violation order_invariants order_invariant
expect_counterexample mapping_out_of_range input_mapping_range input_mapping_range
expect_counterexample physics_limit_violation physics_limits physics_acceleration_limit

# 5b. 段2-1 (v2) 新規検査の反例テスト
expect_counterexample bad_step_dt step_dt step_dt
expect_counterexample physics_dt_mismatch step_dt physics_dt_mismatch
expect_counterexample bad_conformance conformance conformance
expect_counterexample bad_uv_len references mesh_uv
expect_counterexample bad_uv_range references mesh_uv
expect_counterexample bad_opacity references part_opacity

# 6. 反例の再現記録と決定性（パラメータ値・物理の入力列/初期状態/dt/ステップ番号）
set +e
ce_stretch1=$("$checker" "$tmp/stretch_violation.json")
ce_stretch2=$("$checker" "$tmp/stretch_violation.json")
ce_phys1=$("$checker" "$tmp/physics_limit_violation.json")
ce_phys2=$("$checker" "$tmp/physics_limit_violation.json")
set -e
[ "$ce_stretch1" = "$ce_stretch2" ]
echo "$ce_stretch1" | grep -q '"parameters":{'
[ "$ce_phys1" = "$ce_phys2" ]
echo "$ce_phys1" | grep -q '"input_sequence_id":"'
echo "$ce_phys1" | grep -q '"initial_state":{"position":0.0,"velocity":0.0}'
echo "$ce_phys1" | grep -q '"dt":0.016'
echo "$ce_phys1" | grep -q '"step":'
echo "ok: reproducible counterexamples"

# 7. 未検証系（終了コード2）: ダイジェスト改ざん・本体改ざん・壊れたJSON・v1拒否・未知の版・存在しないファイル
expect_unverified() {
  label=$1
  file=$2
  reason_pat=$3
  set +e
  out=$("$checker" "$file")
  code=$?
  set -e
  if [ "$code" -ne 2 ]; then
    echo "NG: $label は終了コード 2 のはずが $code"
    echo "$out"
    exit 1
  fi
  echo "$out" | grep -q '"verdict":"unverified"'
  echo "$out" | grep -q '"verdict_ja":"未検証"'
  echo "$out" | grep -q "$reason_pat"
  echo "ok: $label (exit 2)"
}

# 7a. digest 欄の1文字改ざん
sed 's/"digest":"[0-9a-f]\{64\}"/"digest":"0000000000000000000000000000000000000000000000000000000000000000"/' "$tmp/sample1.json" > "$tmp/bad_digest.json"
expect_unverified digest_tampered "$tmp/bad_digest.json" "ダイジェスト不一致"

# 7b. spec 本体の改ざん（digest そのまま）
sed 's/"siji_minimal"/"siji_tampered"/' "$tmp/sample1.json" > "$tmp/body_tampered.json"
expect_unverified body_tampered "$tmp/body_tampered.json" "ダイジェスト不一致"

# 7c. 壊れた JSON
printf '{broken json' > "$tmp/broken.json"
expect_unverified broken_json "$tmp/broken.json" "JSONとして読めない"

# 7d. v1 の拒否（karakuri-spec v2 専用）
sed 's/"version":2/"version":1/' "$tmp/sample1.json" > "$tmp/v1_rejected.json"
expect_unverified v1_rejected "$tmp/v1_rejected.json" "非対応の karakuri-spec 版番号"

# 7e. 非対応の版番号
sed 's/"version":2/"version":99/' "$tmp/sample1.json" > "$tmp/bad_version.json"
expect_unverified bad_version "$tmp/bad_version.json" "非対応の karakuri-spec 版番号"

# 7f. 存在しないファイル
expect_unverified missing_file "$tmp/does_not_exist.json" "仕様ファイルを読めない"

# 8. 数値境界・エッジケース回帰テスト（PR #5 レビュー指摘4件）
# 8a. 大きな回転角（1e20度）でも有限時間で終了し verified（終了コード0）
"$exporter" --variant large_rot_deg > "$tmp/large_rot_deg.json"
out=$("$checker" "$tmp/large_rot_deg.json")
echo "$out" | grep -q '"verdict":"verified"'
echo "ok: large_rot_deg (exit 0, finite-time angle wrap)"

# 8b. 微小スケール（1e-12）メッシュでの伸び率違反を検出（終了コード1）
expect_counterexample tiny_scale_stretch stretch_ratio stretch_ratio

# 8c. パラメータが空のゼロ次元仕様で基準姿勢の重なり順違反を検出（終了コード1）
expect_counterexample empty_params_order_violation order_invariants order_invariant

# 8d. 変形オーバーフローによる非有限結果を未検証（終了コード2）として拒否（完了済みの静的検査結果も保持）
"$exporter" --variant deform_overflow > "$tmp/deform_overflow.json"
expect_unverified deform_overflow "$tmp/deform_overflow.json" "非有限"
set +e
out_ov=$("$checker" "$tmp/deform_overflow.json")
set -e
echo "$out_ov" | grep -q '"id":"param_ranges","reason":[^}]*"verdict":"verified"'
echo "$out_ov" | grep -q '"parameter_points_checked":45'
echo "ok: deform_overflow preserves completed static checks and coverage"

# 8e. 伸び率反例を検出した後に物理で非有限が発生しても、反例・静的検査・未検証項目・カバレッジを保持する
"$exporter" --variant stretch_and_physics_overflow > "$tmp/stretch_and_physics_overflow.json"
set +e
out_sp=$("$checker" "$tmp/stretch_and_physics_overflow.json")
code_sp=$?
set -e
if [ "$code_sp" -ne 1 ]; then
  echo "NG: stretch_and_physics_overflow は終了コード 1 のはずが $code_sp"
  echo "$out_sp"
  exit 1
fi
echo "$out_sp" | grep -q '"verdict":"counterexample"'
echo "$out_sp" | grep -q '"kind":"stretch_ratio"'
echo "$out_sp" | grep -q '"id":"param_ranges","reason":[^}]*"verdict":"verified"'
echo "$out_sp" | grep -q '"id":"physics_limits","reason":[^}]*"verdict":"unverified"'
echo "$out_sp" | grep -q '"parameter_points_checked":45'
echo "$out_sp" | grep -q '物理積分の状態が非有限'
echo "ok: stretch_and_physics_overflow preserves counterexample and unverified physics"

# 8f. 広大範囲 [-2^1023, 2^1023] でも補間がオーバーフローせず中央格子点で伸び率違反を検出（終了コード1）
expect_counterexample wide_range_stretch stretch_ratio stretch_ratio

# 8g. 入力写像のキー列が [input_min, input_max] を覆っていない場合に静的検査で検出（終了コード1）
expect_counterexample mapping_uncovered_range references broken_reference

# 9. 段2-1 Sigil 参照実装（FrameDrawList 決定性・タイブレーク・境界拒否）
# 9a. 既定パラメータでの決定性（2回実行して完全一致）と主要フィールド確認
"$ref_eval" "$tmp/sample1.json" > "$tmp/frame1.json"
"$ref_eval" "$tmp/sample1.json" > "$tmp/frame2.json"
cmp -s "$tmp/frame1.json" "$tmp/frame2.json"
grep -q '"format":"karakuri-frame-draw-list"' "$tmp/frame1.json"
grep -q '"step_count":0' "$tmp/frame1.json"
grep -q '"part_id":"part_face".*"part_id":"part_hair".*"part_id":"part_ribbon"' "$tmp/frame1.json"
grep -q '"opacity":0.9' "$tmp/frame1.json"
grep -q '"uvs":\[\[0.0,0.0\],\[1.0,0.0\],\[0.0,1.0\],\[1.0,1.0\]\]' "$tmp/frame1.json"
echo "ok: ref_eval deterministic default frame"

# 9b. パラメータ指定評価と step_count 指定
printf '{"head_yaw":30.0,"hair_sway":1.0}' > "$tmp/params_pose.json"
"$ref_eval" "$tmp/sample1.json" --params "$tmp/params_pose.json" --step-count 5 > "$tmp/frame_pose1.json"
"$ref_eval" "$tmp/sample1.json" --params "$tmp/params_pose.json" --step-count 5 > "$tmp/frame_pose2.json"
cmp -s "$tmp/frame_pose1.json" "$tmp/frame_pose2.json"
grep -q '"step_count":5' "$tmp/frame_pose1.json"
if cmp -s "$tmp/frame1.json" "$tmp/frame_pose1.json"; then
  echo "NG: パラメータ変更後もフレーム出力が変わっていない"
  exit 1
fi
echo "ok: ref_eval deterministic posed frame with step_count"

# 9c. タイブレーク規則（effective_draw_order 同点時に基準 draw_order 昇順へ整列）
"$exporter" --variant tie_draw_order > "$tmp/tie_draw_order.json"
tie_chk=$("$checker" "$tmp/tie_draw_order.json")
echo "$tie_chk" | grep -q '"verdict":"verified"'
printf '{"head_yaw":30.0}' > "$tmp/params_tie.json"
tie_out=$("$ref_eval" "$tmp/tie_draw_order.json" --params "$tmp/params_tie.json")
echo "$tie_out" | grep -q '"draw_order":20.0[^}]*"part_id":"part_a_base10".*"draw_order":20.0[^}]*"part_id":"part_b_base20".*"draw_order":20.0[^}]*"part_id":"part_c_base30"'
echo "ok: ref_eval tie-break ordering on effective_draw_order tie"

# 9d. タイブレーク3段規則の自己検証（effective_draw_order -> 基準 draw_order -> part_id UTF-8 辞書順）
tb_out=$("$ref_eval" --self-test-tiebreak)
echo "$tb_out" | grep -q '"part_id":"part_w".*"part_id":"part_z".*"part_id":"part_a".*"part_id":"part_b"'
echo "ok: ref_eval 3-level tie-break self-test"

# 9e. 参照実装の境界拒否（v1 拒否・ダイジェスト不一致・未知パラメータ・範囲外パラメータ・非有限出力）
expect_ref_err() {
  label=$1
  expected_code=$2
  expected_kind=$3
  shift 3
  set +e
  out=$("$ref_eval" "$@")
  code=$?
  set -e
  if [ "$code" -ne "$expected_code" ]; then
    echo "NG: ref_eval/$label は終了コード $expected_code のはずが $code"
    echo "$out"
    exit 1
  fi
  echo "$out" | grep -q '"format":"karakuri-frame-error"'
  echo "$out" | grep -q "\"kind\":\"$expected_kind\""
  echo "ok: ref_eval/$label (exit $expected_code, $expected_kind)"
}

expect_ref_err v1_rejected 2 unsupported_version "$tmp/v1_rejected.json"
expect_ref_err digest_tampered 2 digest_mismatch "$tmp/bad_digest.json"
printf '{"unknown_param":1.0}' > "$tmp/params_unknown.json"
expect_ref_err unknown_param 1 param_violation "$tmp/sample1.json" --params "$tmp/params_unknown.json"
printf '{"head_yaw":99.0}' > "$tmp/params_oor.json"
expect_ref_err out_of_range_param 1 param_violation "$tmp/sample1.json" --params "$tmp/params_oor.json"
expect_ref_err non_finite_output 1 non_finite_output "$tmp/deform_overflow.json" --params "$tmp/params_tie.json"

echo "全テスト合格"
