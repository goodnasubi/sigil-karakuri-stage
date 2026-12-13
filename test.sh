#!/bin/sh
# Karakuri 段1 仕様チェッカのテスト。sigil が PATH にある前提（CI では版固定で build する）。
set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# 1. Sigil モジュールの型検査・効果検査
sigil check --root sigil sigil/karakuri/types.sigil
sigil check --root sigil sigil/karakuri/sample_spec.sigil
sigil check --root sigil sigil/karakuri/export.sigil
sigil check --root sigil sigil/karakuri/checker.sigil

# 2. 書き出し器とチェッカをネイティブビルド
sigil build --root sigil --raw-argv sigil/karakuri/export.sigil main -o "$tmp/export"
sigil build --root sigil --raw-argv sigil/karakuri/checker.sigil main -o "$tmp/checker"
exporter="$tmp/export"
checker="$tmp/checker"

# 3. 書き出しの決定性: 2回書き出して完全一致（同じ JSON とダイジェスト）
"$exporter" > "$tmp/sample1.json"
"$exporter" > "$tmp/sample2.json"
cmp -s "$tmp/sample1.json" "$tmp/sample2.json"
grep -q '"format":"karakuri-spec"' "$tmp/sample1.json"
grep -q '"version":1' "$tmp/sample1.json"
grep -q '"digest":"[0-9a-f]\{64\}"' "$tmp/sample1.json"
echo "ok: deterministic export"

# 4. 正常系: 終了コード0、verdict=verified（検証済み）、未検証の範囲あり明示、カバレッジ記録
out=$("$checker" "$tmp/sample1.json")
echo "$out" | grep -q '"format":"karakuri-check-result"'
echo "$out" | grep -q '"verdict":"verified"'
echo "$out" | grep -q '"verdict_ja":"検証済み"'
echo "$out" | grep -q '"has_unverified_scope":true'
echo "$out" | grep -q '未検証の範囲あり'
echo "$out" | grep -q '"parameter_points_checked":45'
echo "$out" | grep -q '"random_seed":42'
echo "$out" | grep -q '"counterexamples":\[\]'
echo "ok: valid sample spec (exit 0)"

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

# 7. 未検証系（終了コード2）: ダイジェスト改ざん・本体改ざん・壊れたJSON・未知の版・存在しないファイル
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

# 7d. 非対応の版番号
sed 's/"version":1/"version":99/' "$tmp/sample1.json" > "$tmp/bad_version.json"
expect_unverified bad_version "$tmp/bad_version.json" "非対応の karakuri-spec 版番号"

# 7e. 存在しないファイル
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

echo "全テスト合格"
