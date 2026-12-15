#!/bin/sh
# Karakuri 段1〜3-2 仕様チェッカ・書き出し器・Sigil 参照実装・PSD 取り込み・ブラウザバックエンド境界・適合試験・WebGL2 レンダラとプレビューのテスト。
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
sigil check --root sigil sigil/karakuri/reference.sigil
sigil check --root sigil sigil/karakuri/bundle.sigil

# 2. 書き出し器・チェッカ・参照実装をネイティブビルド
sigil build --root sigil --raw-argv sigil/karakuri/export.sigil main -o "$tmp/export"
sigil build --root sigil --raw-argv sigil/karakuri/checker.sigil main -o "$tmp/checker"
sigil build --root sigil --raw-argv sigil/karakuri/reference.sigil main -o "$tmp/reference"
sigil build --root sigil --raw-argv sigil/karakuri/bundle.sigil main -o "$tmp/bundle"
exporter="$tmp/export"
checker="$tmp/checker"
reference="$tmp/reference"

# 正規 JSON の digest を再計算して埋め込む補助（入力は digest 欄が先頭にある書き出し出力）
resign_spec() {
  in_file=$1
  out_file=$2
  body=$(sed 's/^{"digest":"[0-9a-f]\{64\}",/{/' "$in_file")
  new_digest=$(printf '%s' "$body" | sha256sum | cut -d' ' -f1)
  printf '%s' "$body" | sed "s/^{/{\"digest\":\"$new_digest\",/" > "$out_file"
}

# 3. v3 書き出しの決定性: 2回書き出して完全一致（同じ JSON とダイジェスト）
"$exporter" > "$tmp/sample1.json"
"$exporter" > "$tmp/sample2.json"
cmp -s "$tmp/sample1.json" "$tmp/sample2.json"
grep -q '"format":"karakuri-spec"' "$tmp/sample1.json"
grep -q '"version":3' "$tmp/sample1.json"
grep -q '"digest":"[0-9a-f]\{64\}"' "$tmp/sample1.json"
grep -q '"conformance":{"reference_impl":' "$tmp/sample1.json"
grep -q '"step_dt":0.016' "$tmp/sample1.json"
grep -q '"uvs":\[' "$tmp/sample1.json"
grep -q '"opacity":1.0' "$tmp/sample1.json"
echo "ok: deterministic v3 export"

# 4. 正常系: 終了コード0、verdict=verified（検証済み）、未検証の範囲あり明示、カバレッジ記録
out=$("$checker" "$tmp/sample1.json")
echo "$out" | grep -q '"format":"karakuri-check-result"'
echo "$out" | grep -q '"verdict":"verified"'
echo "$out" | grep -q '"verdict_ja":"検証済み"'
echo "$out" | grep -q '"has_unverified_scope":true'
echo "$out" | grep -q '未検証の範囲あり'
echo "$out" | grep -q '"parameter_points_checked":52'
echo "$out" | grep -q '"random_seed":42'
echo "$out" | grep -q '"counterexamples":\[\]'
echo "$out" | grep -q '"id":"conformance","reason":[^}]*"verdict":"verified"'
echo "$out" | grep -q '"id":"step_dt","reason":[^}]*"verdict":"verified"'
echo "$out" | grep -q '"id":"mesh_uvs","reason":[^}]*"verdict":"verified"'
echo "$out" | grep -q '"id":"part_opacity","reason":[^}]*"verdict":"verified"'
echo "ok: valid v3 sample spec (exit 0)"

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
expect_counterexample physics_target_duplicate physics_targets physics_target_duplicate
expect_counterexample physics_target_is_input physics_targets physics_target_is_input
expect_counterexample physics_displacement_range physics_targets physics_displacement_range
expect_counterexample physics_displacement_asymmetric physics_targets physics_displacement_range

# 5b. v2 新規検査の反例検出（conformance・step_dt・UV・opacity）
expect_counterexample conformance_neg_tol conformance conformance
expect_counterexample conformance_bad_digest conformance conformance
expect_counterexample step_dt_non_positive step_dt step_dt
expect_counterexample physics_dt_mismatch step_dt step_dt
expect_counterexample mesh_uv_mismatch mesh_uvs mesh_uv
expect_counterexample part_opacity_out_of_range part_opacity part_opacity
expect_counterexample part_opacity_negative part_opacity part_opacity
# 段3-2: 表情・モーション（ADR 0003 決定 2）の静的検査
expect_counterexample expression_id_dup expressions expression_id
expect_counterexample expression_param_unknown expressions expression_param_unknown
expect_counterexample expression_param_order expressions expression_param_order
expect_counterexample expression_param_duplicate expressions expression_param_order
expect_counterexample expression_value_range expressions expression_value_range
expect_counterexample expression_param_driven expressions expression_param_driven
expect_counterexample motion_id_dup motions motion_id
expect_counterexample motion_duration motions motion_duration
expect_counterexample motion_track_unknown_param motions motion_track_unknown_param
expect_counterexample motion_track_duplicate motions motion_track_duplicate
expect_counterexample motion_track_driven motions motion_track_driven
expect_counterexample input_mapping_physics_driven input_mapping_targets input_mapping_physics_driven
expect_counterexample motion_key_count motions motion_key_count
expect_counterexample motion_key_step_order motions motion_key_step_order
expect_counterexample motion_key_step_duplicate motions motion_key_step_order
expect_counterexample motion_key_step_range motions motion_key_step_range
expect_counterexample motion_key_step_negative motions motion_key_step_range
expect_counterexample motion_key_value_range motions motion_key_value_range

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

# 7. 未検証系（終了コード2）: ダイジェスト改ざん・本体改ざん・conformance改ざん・壊れたJSON・v1拒否・未知の版・欠落/非有限・存在しないファイル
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

# 7b2. conformance 節の改ざん（digest 対象に含まれていることの確認）
sed 's/"sigil-karakuri-ref"/"tampered-ref"/' "$tmp/sample1.json" > "$tmp/conf_tampered.json"
expect_unverified conformance_tampered "$tmp/conf_tampered.json" "ダイジェスト不一致"

# 7c. 壊れた JSON
printf '{broken json' > "$tmp/broken.json"
expect_unverified broken_json "$tmp/broken.json" "JSONとして読めない"

# 7d. v1 仕様の拒否（版不一致、終了コード2）
sed 's/"version":3}$/"version":1}/' "$tmp/sample1.json" > "$tmp/v1_raw.json"
resign_spec "$tmp/v1_raw.json" "$tmp/v1_spec.json"
expect_unverified v1_rejected "$tmp/v1_spec.json" "版不一致"

# 7d1. v2 仕様の拒否（段3-2 で版 3 へ一度だけ上げた。v2 は読まない。移行は書き出し器の再実行）
sed 's/"version":3}$/"version":2}/' "$tmp/sample1.json" > "$tmp/v2_raw.json"
resign_spec "$tmp/v2_raw.json" "$tmp/v2_spec.json"
expect_unverified v2_rejected "$tmp/v2_spec.json" "版不一致"
set +e
out_v2=$("$reference" "$tmp/v2_spec.json")
code_v2=$?
set -e
if [ "$code_v2" -ne 2 ]; then echo "NG: 参照実装は v2 を終了コード 2 で拒否するはずが $code_v2"; exit 1; fi
echo "$out_v2" | grep -q '"error":"UnsupportedVersion"'
echo "$out_v2" | grep -q '版不一致'

# 7d2. 非対応の版番号（99）
sed 's/"version":3}$/"version":99}/' "$tmp/sample1.json" > "$tmp/bad_version.json"
expect_unverified bad_version "$tmp/bad_version.json" "版不一致"

# 7e. 存在しないファイル
expect_unverified missing_file "$tmp/does_not_exist.json" "仕様ファイルを読めない"

# 7f. step_dt 欠落（ダイジェスト再署名済みで構造欠落として拒否）
sed 's/"step_dt":[^,]*,//' "$tmp/sample1.json" > "$tmp/no_step_dt_raw.json"
resign_spec "$tmp/no_step_dt_raw.json" "$tmp/no_step_dt.json"
expect_unverified missing_step_dt "$tmp/no_step_dt.json" "step_dt"

# 7g. conformance 許容誤差に非有限表現（JSON の NaN / 非数値 null）
sed 's/"draw_order":{"abs":0.0,"rel":0.0}/"draw_order":{"abs":NaN,"rel":0.0}/' "$tmp/sample1.json" > "$tmp/nan_tol_json.json"
expect_unverified conformance_nan_token "$tmp/nan_tol_json.json" "JSONとして読めない"
sed 's/"draw_order":{"abs":0.0,"rel":0.0}/"draw_order":{"abs":null,"rel":0.0}/' "$tmp/sample1.json" > "$tmp/null_tol_raw.json"
resign_spec "$tmp/null_tol_raw.json" "$tmp/null_tol.json"
expect_unverified conformance_null_tol "$tmp/null_tol.json" "abs"

# 7h. UV / opacity に非有限（null）を含む場合
sed 's/"uvs":\[\[0.0,0.0\]/"uvs":[[null,0.0]/' "$tmp/sample1.json" > "$tmp/null_uv_raw.json"
resign_spec "$tmp/null_uv_raw.json" "$tmp/null_uv.json"
expect_unverified null_uv "$tmp/null_uv.json" "有限数値でない"
sed 's/"opacity":1.0/"opacity":null/' "$tmp/sample1.json" > "$tmp/null_opacity_raw.json"
resign_spec "$tmp/null_opacity_raw.json" "$tmp/null_opacity.json"
expect_unverified null_opacity "$tmp/null_opacity.json" "opacity"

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
echo "$out_ov" | grep -q '"parameter_points_checked":52'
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
echo "$out_sp" | grep -q '"parameter_points_checked":52'
echo "$out_sp" | grep -q '物理積分の状態が非有限'
echo "ok: stretch_and_physics_overflow preserves counterexample and unverified physics"

# 8f. 広大範囲 [-2^1023, 2^1023] でも補間がオーバーフローせず中央格子点で伸び率違反を検出（終了コード1）
expect_counterexample wide_range_stretch stretch_ratio stretch_ratio

# 8g. 入力写像のキー列が [input_min, input_max] を覆っていない場合に静的検査で検出（終了コード1）
expect_counterexample mapping_uncovered_range references broken_reference

# 9. Sigil 参照実装（sigil/karakuri/reference.sigil）のテスト
# 9a. 決定的出力（既定パラメータ・パラメータ上書き＋step_count 指定）
"$reference" "$tmp/sample1.json" > "$tmp/ref_default1.json"
"$reference" "$tmp/sample1.json" > "$tmp/ref_default2.json"
cmp -s "$tmp/ref_default1.json" "$tmp/ref_default2.json"
grep -q '"spec_digest":"[0-9a-f]\{64\}"' "$tmp/ref_default1.json"
grep -q '"step_count":0' "$tmp/ref_default1.json"
grep -q '"part_id":"part_face"' "$tmp/ref_default1.json"
grep -q '"asset_sha256":"[0-9a-f]\{64\}"' "$tmp/ref_default1.json"
grep -q '"opacity":1.0' "$tmp/ref_default1.json"
grep -q '"uvs":\[\[0.0,0.0\],\[1.0,0.0\],\[0.0,1.0\],\[1.0,1.0\]\]' "$tmp/ref_default1.json"
grep -q '"triangles":\[\[0,1,2\],\[1,3,2\]\]' "$tmp/ref_default1.json"
echo "ok: reference deterministic default output"

printf '{"head_yaw":15.0,"hair_sway":0.5}' > "$tmp/params_pose.json"
"$reference" "$tmp/sample1.json" --params "$tmp/params_pose.json" --step-count 5 > "$tmp/ref_pose1.json"
"$reference" "$tmp/sample1.json" --params "$tmp/params_pose.json" --step-count 5 > "$tmp/ref_pose2.json"
cmp -s "$tmp/ref_pose1.json" "$tmp/ref_pose2.json"
grep -q '"step_count":5' "$tmp/ref_pose1.json"
if cmp -s "$tmp/ref_default1.json" "$tmp/ref_pose1.json"; then
  echo "NG: パラメータ変更後も参照実装の出力が変化していない"
  exit 1
fi
echo "ok: reference deterministic pose output"

# 9b. effective_draw_order 同点時のタイブレーク整列（② 基準 parts[].draw_order 昇順）
"$exporter" --variant draw_order_tiebreak > "$tmp/tiebreak.json"
out_tb_chk=$("$checker" "$tmp/tiebreak.json")
echo "$out_tb_chk" | grep -q '"verdict":"verified"'
printf '{"head_yaw":30.0}' > "$tmp/params_tie.json"
"$reference" "$tmp/tiebreak.json" --params "$tmp/params_tie.json" > "$tmp/ref_tie.json"
# 全3パーツが draw_order:20.0 で同点だが、基準 draw_order 昇順で part_z(10) -> part_a(20) -> part_b(30) に並ぶこと
grep -q '"draw_order":20.0,[^}]*"part_id":"part_z".*"draw_order":20.0,[^}]*"part_id":"part_a".*"draw_order":20.0,[^}]*"part_id":"part_b"' "$tmp/ref_tie.json"
echo "ok: reference tiebreak order (effective_draw_order -> base draw_order)"

# 9c. effective_draw_order・基準 draw_order が同点時のタイブレーク整列（③ part_id UTF-8 バイト辞書順昇順）
"$reference" "$tmp/draw_order_dup.json" > "$tmp/ref_tie_id.json"
# part_face より先に定義上は後ろの part_dup_order が UTF-8 辞書順（'d' < 'f'）で先に来ること
grep -q '"part_id":"part_dup_order".*"part_id":"part_face"' "$tmp/ref_tie_id.json"
echo "ok: reference tiebreak order (part_id UTF-8 byte order)"

# 9d. 評価結果が非有限値になった場合に描画指示を出さず失敗すること
printf '{"head_yaw":30.0}' > "$tmp/params_overflow.json"
set +e
ref_ov=$("$reference" "$tmp/deform_overflow.json" --params "$tmp/params_overflow.json")
code_ref_ov=$?
set -e
if [ "$code_ref_ov" -eq 0 ]; then
  echo "NG: 非有限出力時に参照実装が終了コード 0 を返した"
  echo "$ref_ov"
  exit 1
fi
echo "$ref_ov" | grep -q '"ok":false'
echo "$ref_ov" | grep -q '"error":"NonFiniteOutput"'
echo "$ref_ov" | grep -q '"part_id":"part_overflow"'
if echo "$ref_ov" | grep -q '"commands"'; then
  echo "NG: 非有限出力時に commands が出力されている"
  echo "$ref_ov"
  exit 1
fi
echo "ok: reference fails closed on non-finite output without commands"

# 9e. 参照実装も v1 仕様とダイジェスト不一致を拒否すること
set +e
ref_v1=$("$reference" "$tmp/v1_spec.json")
code_ref_v1=$?
set -e
if [ "$code_ref_v1" -ne 2 ]; then
  echo "NG: 参照実装は v1 仕様を終了コード 2 で拒否するはずが $code_ref_v1"
  exit 1
fi
echo "$ref_v1" | grep -q '"error":"UnsupportedVersion"'
echo "$ref_v1" | grep -q '版不一致'
if echo "$ref_v1" | grep -q '"commands"'; then
  echo "NG: v1 拒否時に commands が出力されている"
  exit 1
fi
echo "ok: reference rejects v1 spec"

# 9f. 構造不正の仕様（ダイジェスト再署名済み）を参照実装が commands なしで拒否すること
expect_ref_invalid() {
  label=$1
  reason_pat=$2
  shift 2
  sed "$@" "$tmp/sample1.json" > "$tmp/ref_${label}_raw.json"
  if cmp -s "$tmp/sample1.json" "$tmp/ref_${label}_raw.json"; then
    echo "NG: $label の sed が仕様を変更していない"
    exit 1
  fi
  resign_spec "$tmp/ref_${label}_raw.json" "$tmp/ref_${label}.json"
  set +e
  out_ri=$("$reference" "$tmp/ref_${label}.json")
  code_ri=$?
  set -e
  if [ "$code_ri" -eq 0 ]; then
    echo "NG: $label を参照実装が終了コード 0 で受理した"
    echo "$out_ri"
    exit 1
  fi
  echo "$out_ri" | grep -q '"ok":false'
  echo "$out_ri" | grep -q '"error":"InvalidSpec"'
  echo "$out_ri" | grep -q "$reason_pat"
  if echo "$out_ri" | grep -q '"commands"'; then
    echo "NG: $label で commands が出力されている"
    echo "$out_ri"
    exit 1
  fi
  echo "ok: reference rejects invalid spec ($label)"
}

expect_ref_invalid unknown_kind "未対応のデフォーマ種別" 's/"kind":"transform"/"kind":"rotate"/'
expect_ref_invalid warp_grid_null "ワープデフォーマの格子範囲が不正" 's/"warp_grid":{"keys":.*"y_min":-40.0}/"warp_grid":null/'
expect_ref_invalid warp_grid_range "ワープデフォーマの格子範囲が不正" 's/"x_min":-80.0/"x_min":80.0/'
expect_ref_invalid tri_out_of_range "三角形の頂点インデックスが範囲外" 's/"triangles":\[\[0,1,2\]/"triangles":[[0,1,99]/'
expect_ref_invalid tri_dup_index "三角形の頂点インデックスが重複" 's/"triangles":\[\[0,1,2\]/"triangles":[[0,1,1]/'
expect_ref_invalid tri_degenerate "辺長0の退化三角形" 's/"vertices":\[\[-100.0,-100.0\],\[100.0,-100.0\],\[-100.0,100.0\]/"vertices":[[-100.0,-100.0],[100.0,-100.0],[-100.0,-100.0]/'
expect_ref_invalid asset_id_dup "素材 ID が空または重複" 's/"id":"hair_front"/"id":"face_base"/'
expect_ref_invalid param_id_dup "パラメータ ID が空または重複" 's/"id":"hair_sway"/"id":"head_yaw"/'
expect_ref_invalid mesh_id_dup "メッシュ ID が空または重複" 's/"id":"mesh_hair"/"id":"mesh_face"/'
expect_ref_invalid deformer_id_dup "デフォーマ ID が空または重複" 's/"id":"def_hair_warp"/"id":"def_head"/'
expect_ref_invalid part_id_dup "パーツ ID が空または重複" 's/"id":"part_hair"/"id":"part_face"/'
expect_ref_invalid part_id_empty "パーツ ID が空または重複" 's/"id":"part_hair"/"id":""/'
expect_ref_invalid transform_keys_zero "変換デフォーマは2点以上のキーが必要" 's/"transform_keys":\[{"dz":0.0,"param":-30.0[^]]*\]/"transform_keys":[]/'
expect_ref_invalid transform_keys_one "変換デフォーマは2点以上のキーが必要" -e 's/{"dz":0.0,"param":0.0,"rot_deg":0.0,"sx":1.0,"sy":1.0,"tx":0.0,"ty":0.0},//' -e 's/,{"dz":0.0,"param":30.0,"rot_deg":8.0[^}]*}//'
expect_ref_invalid transform_keys_desc "変換デフォーマのキー点が昇順でない" 's/"param":-30.0,"rot_deg":-8.0/"param":5.0,"rot_deg":-8.0/'
expect_ref_invalid warp_keys_one "ワープデフォーマは2点以上のキーが必要" -e 's/,{"offsets":\[\[0.0,0.0\],\[0.0,0.0\],\[0.0,0.0\],\[0.0,0.0\]\],"param":0.0}//' -e 's/,{"offsets":\[\[12.0,0.0\],\[12.0,0.0\],\[0.0,0.0\],\[0.0,0.0\]\],"param":1.0}//'
expect_ref_invalid warp_keys_desc "ワープデフォーマのキー点が昇順でない" 's/\],"param":-1.0}/],"param":2.0}/'

# 段3-1 Sigil 参照実装の積分記録（--steps / --sequence）。決定的で、不正な指定・仕様は閉じて拒否する
"$exporter" --variant physics_chain > "$tmp/physics_chain.json"
"$exporter" --variant physics_saturating > "$tmp/physics_saturating.json"
"$reference" "$tmp/sample1.json" --steps 60 > "$tmp/ref_phys1.json"
"$reference" "$tmp/sample1.json" --steps 60 > "$tmp/ref_phys2.json"
cmp -s "$tmp/ref_phys1.json" "$tmp/ref_phys2.json" || { echo "NG: 積分記録が決定的でない"; exit 1; }
grep -q '"format":"karakuri-physics-trace"' "$tmp/ref_phys1.json"
grep -q '"sequence":"step_max"' "$tmp/ref_phys1.json"
grep -q '"step_count":60' "$tmp/ref_phys1.json"
"$reference" "$tmp/sample1.json" --steps 20 --sequence ramp | grep -q '"sequence":"ramp"'
"$reference" "$tmp/physics_saturating.json" --steps 20 | grep -q '"limit":"max_acceleration"'
for bad in "--steps 0" "--steps x" "--steps 3 --sequence nope" "--sequence ramp" "--steps 3 --step-count 1" "--steps 3 --step-count 0" "--steps 3 --steps 4" "--steps 3 --sequence ramp --sequence step_min"; do
  set +e
  # shellcheck disable=SC2086
  out=$("$reference" "$tmp/sample1.json" $bad)
  code=$?
  set -e
  if [ "$code" -ne 2 ]; then echo "NG: 参照実装 $bad は終了コード 2 のはずが $code"; exit 1; fi
  echo "$out" | grep -q '"error":"UsageError"'
done
for v in physics_target_duplicate physics_target_is_input physics_displacement_range; do
  set +e
  out=$("$reference" "$tmp/$v.json" --steps 3)
  code=$?
  set -e
  if [ "$code" -ne 2 ]; then echo "NG: 参照実装 $v の --steps は終了コード 2 のはずが $code"; exit 1; fi
  echo "$out" | grep -q '"error":"InvalidSpec"'
done
echo "ok: reference physics trace (--steps / --sequence)"

# 段3-2 Sigil 参照実装の表情・モーションの値（--expression / --motion --motion-steps）。決定的で、不正な指定・仕様は閉じて拒否する
"$reference" "$tmp/sample1.json" --expression sleepy > "$tmp/ref_expr1.json"
"$reference" "$tmp/sample1.json" --expression sleepy > "$tmp/ref_expr2.json"
cmp -s "$tmp/ref_expr1.json" "$tmp/ref_expr2.json" || { echo "NG: 表情の値が決定的でない"; exit 1; }
grep -q '"format":"karakuri-expression"' "$tmp/ref_expr1.json"
grep -q '"expression_id":"sleepy"' "$tmp/ref_expr1.json"
grep -q '{"param_id":"eye_open","value":0.2000000000' "$tmp/ref_expr1.json"
grep -q '{"param_id":"head_yaw","value":-5.0}' "$tmp/ref_expr1.json"
"$reference" "$tmp/sample1.json" --motion nod --motion-steps 125 > "$tmp/ref_mot1.json"
"$reference" "$tmp/sample1.json" --motion nod --motion-steps 125 > "$tmp/ref_mot2.json"
cmp -s "$tmp/ref_mot1.json" "$tmp/ref_mot2.json" || { echo "NG: モーションの値が決定的でない"; exit 1; }
grep -q '"format":"karakuri-motion-trace"' "$tmp/ref_mot1.json"
grep -q '"motion_id":"nod"' "$tmp/ref_mot1.json"
grep -q '"step_count":125' "$tmp/ref_mot1.json"
# ループ: nod は duration_steps 40 の周期で head_yaw が 0 に戻る（n = 40・80・120）。ループなしの sweep は最後の値を保つ
"$reference" "$tmp/sample1.json" --motion sweep --motion-steps 40 | grep -q '"head_yaw"'
for bad in "--expression nope" "--motion nope --motion-steps 3" "--motion nod" "--motion-steps 3" "--motion nod --motion-steps 0" "--motion nod --motion-steps x" "--expression sleepy --motion nod --motion-steps 3" "--expression sleepy --steps 3" "--motion nod --motion-steps 3 --step-count 1" "--expression sleepy --expression calm" "--expression sleepy --params x.json"; do
  set +e
  # shellcheck disable=SC2086
  out=$("$reference" "$tmp/sample1.json" $bad)
  code=$?
  set -e
  if [ "$code" -ne 2 ]; then echo "NG: 参照実装 $bad は終了コード 2 のはずが $code"; exit 1; fi
  echo "$out" | grep -q '"error":"UsageError"'
done
for v in expression_param_unknown expression_value_range motion_key_step_order motion_duration motion_track_driven; do
  set +e
  out=$("$reference" "$tmp/$v.json" --motion nod --motion-steps 3)
  code=$?
  set -e
  if [ "$code" -ne 2 ]; then echo "NG: 参照実装 $v の --motion は終了コード 2 のはずが $code"; exit 1; fi
  echo "$out" | grep -q '"error":"InvalidSpec"'
done
echo "ok: reference expression / motion values (--expression / --motion)"

# 段3-3 入力適用（--input-trace）。入力名ごとの数値列を入力写像で駆動先の値へ写す。決定的で、不正な入力は部分適用せず閉じて拒否する
cat > "$tmp/in_ok.json" <<'JSON'
{"mouth_open_level":[0,0.25,0.5,1],"pointer_x":[-1,0,0.5,1]}
JSON
"$reference" "$tmp/sample1.json" --input-trace "$tmp/in_ok.json" > "$tmp/ref_in1.json"
"$reference" "$tmp/sample1.json" --input-trace "$tmp/in_ok.json" > "$tmp/ref_in2.json"
cmp -s "$tmp/ref_in1.json" "$tmp/ref_in2.json"
grep -q '"format":"karakuri-input-trace"' "$tmp/ref_in1.json"
grep -q '"step_count":4' "$tmp/ref_in1.json"
grep -q '"mapping_id":"lip_mouth_open"' "$tmp/ref_in1.json"
grep -q '"mapping_id":"pointer_head_yaw"' "$tmp/ref_in1.json"
grep -q '"param_id":"mouth_open"' "$tmp/ref_in1.json"
echo '{"pointer_x":[0.5]}' > "$tmp/in_one.json"
"$reference" "$tmp/sample1.json" --input-trace "$tmp/in_one.json" | grep -q '"values":\[15'
# 拒否（終了コード 1、InputRejected）: 未知の入力名・範囲外・NaN 相当・長さ不一致・同じ駆動先の重複・空
i=0
for body in '{"nope":[0]}' '{"pointer_x":[1.5]}' '{"mouth_open_level":[-0.1]}' '{"pointer_x":[0.1,0.2],"mouth_open_level":[0.1]}' '{"pointer_x":[0.1],"camera_head_x":[0.1]}' '{"pointer_x":[]}' '{}' '{"pointer_x":"a"}'; do
  i=$((i + 1))
  echo "$body" > "$tmp/in_bad$i.json"
  set +e
  out=$("$reference" "$tmp/sample1.json" --input-trace "$tmp/in_bad$i.json")
  code=$?
  set -e
  if [ "$code" -ne 1 ]; then echo "NG: 参照実装 --input-trace $body は終了コード 1 のはずが $code"; exit 1; fi
  echo "$out" | grep -q '"error":"InputRejected"'
  if echo "$out" | grep -q '"values"'; then echo "NG: 拒否したのに値が出ている: $body"; exit 1; fi
done
# 使い方の誤り（終了コード 2）: 他の再生モードとの併用・ファイルなし・二重指定
for bad in "--input-trace $tmp/in_ok.json --steps 3" "--input-trace $tmp/in_ok.json --expression sleepy" "--input-trace $tmp/in_ok.json --params x.json" "--input-trace $tmp/in_ok.json --motion nod --motion-steps 3" "--input-trace $tmp/in_ok.json --step-count 2" "--input-trace" "--input-trace $tmp/in_ok.json --input-trace $tmp/in_ok.json"; do
  set +e
  # shellcheck disable=SC2086
  out=$("$reference" "$tmp/sample1.json" $bad)
  code=$?
  set -e
  if [ "$code" -ne 2 ]; then echo "NG: 参照実装 $bad は終了コード 2 のはずが $code"; exit 1; fi
  echo "$out" | grep -q '"error":"UsageError"'
done
set +e
out=$("$reference" "$tmp/sample1.json" --input-trace "$tmp/nofile.json")
code=$?
set -e
if [ "$code" -ne 2 ]; then echo "NG: 入力ファイルなしは終了コード 2 のはずが $code"; exit 1; fi
echo "$out" | grep -q '"error":"IoError"'
echo '{bad' > "$tmp/in_json.json"
set +e
"$reference" "$tmp/sample1.json" --input-trace "$tmp/in_json.json" > /dev/null
code=$?
set -e
if [ "$code" -ne 2 ]; then echo "NG: 壊れた入力 JSON は終了コード 2 のはずが $code"; exit 1; fi
echo "ok: reference input application (--input-trace)"

# 段2-2 PSD 取り込みツール（Python 3 標準ライブラリのみ）
python3 tools/test_psd_import.py

# 段2-3 ブラウザバックエンド境界（外部依存なしの ES module。Node.js で単体試験する）
node browser/test_backend.mjs "$tmp/sample1.json" "$reference" "$tmp/tiebreak.json"
echo "ok: browser backend (load / set_params / step / frame)"

# 段2-4 適合試験（参照実装とブラウザバックエンド frame() の自動比較。許容誤差は仕様の conformance 節だけから読む）
# 前段ゲート用に、チェッカが verified 以外を返す仕様（反例 = stretch_violation、未検証 = digest 改ざん）も渡す
node browser/test_conformance.mjs "$tmp/sample1.json" "$checker" "$reference" "$tmp/tiebreak.json" "$tmp/stretch_violation.json" "$tmp/bad_digest.json" "$tmp/physics_chain.json" "$tmp/physics_saturating.json"
node browser/run_conformance.mjs "$tmp/sample1.json" --checker "$checker" --reference "$reference" --params '{"head_yaw":15}' > /dev/null
node browser/test_input.mjs "$tmp/sample1.json" "$checker" "$reference" "$tmp/input_mapping_physics_driven.json"
echo "ok: input application (mouth / face tracking, rejection, priority, privacy)"
echo "ok: conformance (reference vs browser backend)"

# 段2-5 WebGL2 最小レンダラとシジ（合成素材）プレビュー（偽 GL。実ブラウザでの表示は docs/preview.md の手順で別に確認する）
node browser/test_renderer.mjs
node browser/test_preview.mjs "$tmp/sample1.json" "$checker"
node browser/test_preview_drive.mjs "$tmp/sample1.json" "$checker"
echo "ok: webgl2 renderer and preview"

# 段4-1 検査結果 karakuri-check-result v1 の契約（docs/spec-format.md §4.1）と連携束 karakuri-bundle v1 の文書固定（§6）への形式適合
node browser/test_check_result_contract.mjs "$checker" "$tmp/sample1.json" "$tmp/stretch_violation.json" "$tmp/bad_digest.json" "$tmp/physics_chain.json" "$tmp/physics_saturating.json" "$tmp/tiebreak.json"
echo "ok: check-result contract (karakuri-check-result v1) and bundle format"

# 段4-2 連携束の書き出し CLI（Sigil）と束の検証（拒否試験: 理由の語との対応つき。docs/spec-format.md §6）
node browser/test_bundle.mjs "$tmp/bundle" "$exporter" "$checker" "$tmp/sample1.json" "$tmp/stretch_violation.json" "$tmp/bad_digest.json"
echo "ok: bundle writer and verifier (karakuri-bundle v1)"

# 段4-3 検証結果の扱い（ADR 0004 決定 5 の表。模擬の結果）と、PR ジョブに署名鍵が渡らないことの静的確認
node browser/test_attest_policy.mjs "$tmp/bundle" "$exporter" "$checker" "$tmp/sample1.json"
echo "ok: attest result handling (mock) and signing-key isolation"

# 段4-3関連 消費側ペイロード一致確認（ADR 0100 決定 2・4）
node browser/test_attest_payload.mjs
echo "ok: attest payload matches bundle (consumer check)"

echo "全テスト合格"
