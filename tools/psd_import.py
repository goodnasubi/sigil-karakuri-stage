#!/usr/bin/env python3
"""Karakuri 段 2-2: PSD 取り込みツール（厳格・最小・全体拒否）。

ADR 0002 決定 2 に従い、表示状態のラスターレイヤーとグループだけを取り込み、
決定的なパーツ表（parts.json）と可逆画像素材（PNG）を出力する。
対応外の構造を 1 つでも含む PSD は、部分出力を残さず全体を拒否し、
該当レイヤー名（グループパス含む）と理由を全件 JSON で列挙する。

Python 3 標準ライブラリのみを使う。出力形式は docs/psd-import.md を参照。

使い方: python3 tools/psd_import.py <入力.psd> --out <出力ディレクトリ>
終了コード: 0 = 取り込み成功 / 1 = 取り込み拒否 / 2 = 使用法・入出力エラー
"""

import argparse
import hashlib
import json
import os
import shutil
import struct
import sys
import tempfile
import zlib

EXIT_OK = 0
EXIT_REJECTED = 1
EXIT_USAGE = 2

# 拒否理由コード（docs/psd-import.md と一致させる）
HIDDEN = "hidden"
FILL_OPACITY = "fill_opacity"
GROUP_OPACITY = "group_opacity"
MASK = "mask"
VECTOR_MASK = "vector_mask"
CLIPPING = "clipping"
ADJUSTMENT = "adjustment_layer"
EFFECT = "layer_effect"
BLEND_MODE = "blend_mode"
SMART_OBJECT = "smart_object"
TEXT = "text_layer"
SHAPE = "shape_layer"
FILL_LAYER = "fill_layer"
COLOR_MODE = "unsupported_color_mode"
BIT_DEPTH = "unsupported_bit_depth"
VERSION = "unsupported_version"
DUPLICATE = "duplicate_name"
EMPTY_LAYER = "empty_layer"
EMPTY_GROUP = "empty_group"
INVALID_NAME = "invalid_name"
NO_LAYERS = "no_layers"
CORRUPT = "corrupt"
BLEND_RANGE = "blend_range"
CHANNEL_RESTRICT = "channel_blend_restriction"

ADJUSTMENT_KEYS = {
    b"brit", b"levl", b"curv", b"expA", b"vibA", b"hue ", b"hue2", b"blnc",
    b"blwh", b"phfl", b"mixr", b"clrL", b"nvrt", b"post", b"thrs", b"grdm",
    b"selc",
}
EFFECT_KEYS = {b"lfx2", b"lrFX", b"lmfx", b"lfxs"}
SMART_KEYS = {b"SoLd", b"PlLd", b"plLd", b"SoLE"}
TEXT_KEYS = {b"TySh", b"tySh"}
VECTOR_MASK_KEYS = {b"vmsk", b"vsms", b"vscg", b"vogk"}
FILL_KEYS = {b"SoCo", b"GdFl", b"PtFl"}

BLEND_NORMAL = b"norm"
BLEND_PASS = b"pass"


class PsdError(Exception):
    """入力破損（レイヤーを特定できない構造エラー）。"""


class Reader:
    def __init__(self, data, pos=0, end=None):
        self.data = data
        self.pos = pos
        self.end = len(data) if end is None else end

    def take(self, n):
        if n < 0 or self.pos + n > self.end:
            raise PsdError("データが途中で終わっている")
        b = self.data[self.pos:self.pos + n]
        self.pos += n
        return b

    def u8(self):
        return self.take(1)[0]

    def u16(self):
        return struct.unpack(">H", self.take(2))[0]

    def i16(self):
        return struct.unpack(">h", self.take(2))[0]

    def u32(self):
        return struct.unpack(">I", self.take(4))[0]

    def i32(self):
        return struct.unpack(">i", self.take(4))[0]

    def left(self):
        return self.end - self.pos


def reason(layer, code, message):
    return {"layer": layer, "code": code, "message": message}


# ---------------------------------------------------------------- 解析

def parse_header(data):
    """ヘッダーを読み、(reasons, reader) を返す。reasons が非空なら中断。"""
    r = Reader(data)
    try:
        if r.take(4) != b"8BPS":
            raise PsdError("PSD シグネチャ 8BPS がない")
        version = r.u16()
        r.take(6)
        _channels = r.u16()
        height = r.u32()
        width = r.u32()
        depth = r.u16()
        mode = r.u16()
    except PsdError as e:
        return [reason(None, CORRUPT, "入力破損: %s" % e)], None, None
    if version == 2:
        return [reason(None, VERSION, "PSB（大容量形式 version 2）は非対応")], None, None
    if version != 1:
        return [reason(None, VERSION, "非対応の PSD バージョン %d" % version)], None, None
    reasons = []
    if mode != 3:
        reasons.append(reason(None, COLOR_MODE, "カラーモード %d は非対応（RGB のみ）" % mode))
    if depth != 8:
        reasons.append(reason(None, BIT_DEPTH, "ビット深度 %d は非対応（8-bit のみ）" % depth))
    if reasons:
        return reasons, None, None
    if width == 0 or height == 0:
        return [reason(None, CORRUPT, "キャンバスの幅または高さが 0")], None, None
    return [], r, {"width": width, "height": height}


# 合成元・合成先とも黒 0〜0、白 255〜255（チャンネルごと 8 バイト）
DEFAULT_BLEND_RANGE = bytes([0, 0, 255, 255, 0, 0, 255, 255])


def read_layer_records(r):
    """レイヤー記録（下から上の順）を読む。チャンネルデータは別に読む。"""
    r.take(r.u32())  # カラーモードデータ
    r.take(r.u32())  # 画像リソース
    lm_len = r.u32()
    if lm_len == 0:
        return []
    lm = Reader(r.data, r.pos, r.pos + lm_len)
    if lm.end > r.end:
        raise PsdError("レイヤー情報の長さが範囲外")
    li_len = lm.u32()
    if li_len == 0:
        return []
    li = Reader(lm.data, lm.pos, lm.pos + li_len)
    if li.end > lm.end:
        raise PsdError("レイヤー情報の長さが範囲外")
    count = abs(li.i16())
    recs = []
    for _ in range(count):
        recs.append(read_one_record(li))
    for rec in recs:
        rec["channel_data"] = []
        for cid, clen in rec["channels"]:
            rec["channel_data"].append((cid, li.take(clen)))
    return recs


def read_one_record(li):
    top, left, bottom, right = li.i32(), li.i32(), li.i32(), li.i32()
    nch = li.u16()
    channels = []
    for _ in range(nch):
        cid = li.i16()
        clen = li.u32()
        channels.append((cid, clen))
    if li.take(4) != b"8BIM":
        raise PsdError("レイヤーのブレンドシグネチャが不正")
    blend = li.take(4)
    opacity = li.u8()
    clipping = li.u8()
    flags = li.u8()
    li.u8()
    extra_len = li.u32()
    ex = Reader(li.data, li.pos, li.pos + extra_len)
    if ex.end > li.end:
        raise PsdError("レイヤー追加データの長さが範囲外")
    li.pos = ex.end
    mask_len = ex.u32()
    ex.take(mask_len)
    blend_ranges = ex.take(ex.u32())  # ブレンド範囲（Blend If）
    if len(blend_ranges) % 8 != 0:
        raise PsdError("ブレンド範囲の長さが 8 の倍数でない")
    nlen = ex.u8()
    pascal = ex.take(nlen)
    ex.take((-(1 + nlen)) % 4)
    blocks = {}
    while ex.left() >= 12:
        sig = ex.take(4)
        if sig not in (b"8BIM", b"8B64"):
            raise PsdError("追加情報ブロックのシグネチャが不正")
        key = ex.take(4)
        blen = ex.u32()
        blocks.setdefault(key, ex.take(blen))
    name = None
    if b"luni" in blocks:
        b = blocks[b"luni"]
        if len(b) >= 4:
            n = struct.unpack(">I", b[:4])[0]
            raw = b[4:4 + n * 2]
            try:
                name = raw.decode("utf-16-be")
            except UnicodeDecodeError:
                raise PsdError("レイヤー名の Unicode が不正")
    if name is None:
        try:
            name = pascal.decode("utf-8")
        except UnicodeDecodeError:
            name = pascal.decode("latin-1")
    section = None
    section_blend = None
    if b"lsct" in blocks:
        b = blocks[b"lsct"]
        if len(b) < 4:
            raise PsdError("lsct が短い")
        section = struct.unpack(">I", b[:4])[0]
        if len(b) >= 12:
            section_blend = b[8:12]
    return {
        "rect": (left, top, right, bottom),
        "channels": channels,
        "blend": blend,
        "opacity": opacity,
        "clipping": clipping,
        "flags": flags,
        "mask_len": mask_len,
        "blend_ranges": blend_ranges,
        "name": name,
        "blocks": blocks,
        "section": section,
        "section_blend": section_blend,
    }


def build_tree(recs):
    """ファイル順（下→上）のレコードからグループ木を作る。"""
    root = {"kind": "root", "children": []}
    stack = [root]
    for rec in recs:
        sec = rec["section"]
        if sec == 3:  # 境界（グループ開始、ファイル順で子の前）
            stack.append({"kind": "open", "children": []})
        elif sec in (1, 2):  # グループ見出し（ファイル順で子の後）
            if len(stack) < 2:
                raise PsdError("グループ見出しに対応する境界がない")
            frame = stack.pop()
            stack[-1]["children"].append(
                {"kind": "group", "rec": rec, "children": frame["children"]})
        elif sec in (0, None):
            stack[-1]["children"].append({"kind": "layer", "rec": rec})
        else:
            raise PsdError("未知のセクション種別 %d" % sec)
    if len(stack) != 1:
        raise PsdError("グループの境界が閉じていない")
    return root["children"]


def assign_paths(children, prefix, out):
    """DFS（ファイル順）で path を付け、フラットな出現順リストへ入れる。"""
    for node in children:
        name = node["rec"]["name"]
        node["path"] = name if prefix is None else prefix + "/" + name
        out.append(node)
        if node["kind"] == "group":
            assign_paths(node["children"], node["path"], out)


def check_common(rec, path, is_group):
    """レイヤー・グループ共通の対応外構造を検出する。"""
    rs = []
    blocks = rec["blocks"]
    if rec["flags"] & 0x02:
        rs.append(reason(path, HIDDEN, "非表示（visible == false）"))
    br = rec["blend_ranges"]
    if any(br[i:i + 8] != DEFAULT_BLEND_RANGE for i in range(0, len(br), 8)):
        rs.append(reason(path, BLEND_RANGE, "非デフォルトのブレンド範囲（Blend If）"))
    if blocks.get(b"brst"):
        rs.append(reason(path, CHANNEL_RESTRICT,
                         "チャンネル別の合成制限（Advanced Blending の brst）"))
    if rec["clipping"] != 0:
        rs.append(reason(path, CLIPPING, "クリッピングマスク"))
    if rec["mask_len"] > 0 or any(cid in (-2, -3) for cid, _ in rec["channels"]):
        rs.append(reason(path, MASK, "レイヤーマスク"))
    if blocks.keys() & VECTOR_MASK_KEYS:
        rs.append(reason(path, VECTOR_MASK, "ベクトルマスク"))
    if blocks.keys() & EFFECT_KEYS:
        rs.append(reason(path, EFFECT, "レイヤー効果"))
    if blocks.keys() & ADJUSTMENT_KEYS:
        rs.append(reason(path, ADJUSTMENT, "調整レイヤー"))
    if blocks.keys() & SMART_KEYS:
        rs.append(reason(path, SMART_OBJECT, "スマートオブジェクト"))
    if blocks.keys() & TEXT_KEYS:
        rs.append(reason(path, TEXT, "テキストレイヤー"))
    if blocks.keys() & FILL_KEYS:
        rs.append(reason(path, FILL_LAYER, "塗りつぶしレイヤー"))
    if (blocks.keys() & VECTOR_MASK_KEYS) and not is_group:
        rs.append(reason(path, SHAPE, "シェイプレイヤー"))
    fill = blocks.get(b"iOpa")
    fill_val = fill[0] if fill else 255
    if is_group:
        if rec["opacity"] < 255:
            rs.append(reason(path, GROUP_OPACITY, "グループの不透明度が 1.0 未満"))
        if fill_val < 255:
            rs.append(reason(path, GROUP_OPACITY, "グループの塗り不透明度が 1.0 未満"))
        keys = [rec["blend"]]
        if rec["section_blend"] is not None:
            keys.append(rec["section_blend"])
        for k in keys:
            if k not in (BLEND_PASS, BLEND_NORMAL):
                rs.append(reason(path, BLEND_MODE,
                                 "グループのブレンドモード %r は Pass Through / Normal 以外"
                                 % k.decode("latin-1")))
                break
    else:
        if fill_val < 255:
            rs.append(reason(path, FILL_OPACITY, "ラスターの塗り不透明度が 1.0 未満"))
        if rec["blend"] != BLEND_NORMAL:
            rs.append(reason(path, BLEND_MODE,
                             "ブレンドモード %r は Normal 以外" % rec["blend"].decode("latin-1")))
    return rs


def validate(flat):
    """全ノードの拒否理由を列挙する。"""
    reasons = []
    counts = {}
    for n in flat:
        counts[n["path"]] = counts.get(n["path"], 0) + 1
    seen_dup = set()
    for n in flat:
        rec, path = n["rec"], n["path"]
        is_group = n["kind"] == "group"
        name = rec["name"]
        if name == "" or "/" in name:
            reasons.append(reason(path, INVALID_NAME,
                                  "名前が空、またはパス区切り '/' を含む"))
        if counts[path] > 1 and path not in seen_dup:
            seen_dup.add(path)
            reasons.append(reason(path, DUPLICATE,
                                  "グループパスを含む名前が %d 件重複" % counts[path]))
        reasons.extend(check_common(rec, path, is_group))
        if is_group:
            if not n["children"]:
                reasons.append(reason(path, EMPTY_GROUP, "子レイヤーを持たない空グループ"))
        else:
            left, top, right, bottom = rec["rect"]
            if right - left <= 0 or bottom - top <= 0:
                reasons.append(reason(path, EMPTY_LAYER, "幅または高さが 0 の空ラスターレイヤー"))
    return reasons


# ---------------------------------------------------------------- ピクセル

def unpackbits(data, expected):
    out = bytearray()
    i = 0
    n = len(data)
    while len(out) < expected:
        if i >= n:
            raise PsdError("RLE データが不足")
        c = data[i]
        i += 1
        if c < 128:
            cnt = c + 1
            if i + cnt > n:
                raise PsdError("RLE リテラルが範囲外")
            out += data[i:i + cnt]
            i += cnt
        elif c > 128:
            cnt = 257 - c
            if i >= n:
                raise PsdError("RLE 繰り返しが範囲外")
            out += bytes([data[i]]) * cnt
            i += 1
    if len(out) != expected:
        raise PsdError("RLE の展開長が一致しない")
    return bytes(out)


def decode_channel(raw, width, height):
    if len(raw) < 2:
        raise PsdError("チャンネルデータが短い")
    comp = struct.unpack(">H", raw[:2])[0]
    body = raw[2:]
    size = width * height
    if comp == 0:
        if len(body) != size:
            raise PsdError("RAW チャンネル長が一致しない")
        return body
    if comp == 1:
        if len(body) < height * 2:
            raise PsdError("RLE 行長表が短い")
        counts = struct.unpack(">%dH" % height, body[:height * 2])
        pos = height * 2
        rows = []
        for c in counts:
            if pos + c > len(body):
                raise PsdError("RLE 行が範囲外")
            rows.append(unpackbits(body[pos:pos + c], width))
            pos += c
        if pos != len(body):
            raise PsdError("RLE 末尾に余分なデータ")
        return b"".join(rows)
    if comp in (2, 3):
        try:
            out = zlib.decompress(body)
        except zlib.error:
            raise PsdError("ZIP データが不正")
        if len(out) != size:
            raise PsdError("ZIP の展開長が一致しない")
        if comp == 3:
            buf = bytearray(out)
            for y in range(height):
                base = y * width
                for x in range(1, width):
                    buf[base + x] = (buf[base + x] + buf[base + x - 1]) & 0xFF
            out = bytes(buf)
        return out
    raise PsdError("未知の圧縮方式 %d" % comp)


def decode_rgba(rec):
    left, top, right, bottom = rec["rect"]
    w, h = right - left, bottom - top
    chans = {}
    for cid, raw in rec["channel_data"]:
        if cid in (0, 1, 2, -1):
            if cid in chans:
                raise PsdError("チャンネル %d が重複" % cid)
            chans[cid] = decode_channel(raw, w, h)
    for need in (0, 1, 2):
        if need not in chans:
            raise PsdError("RGB チャンネルが不足")
    out = bytearray(w * h * 4)
    out[0::4] = chans[0]
    out[1::4] = chans[1]
    out[2::4] = chans[2]
    out[3::4] = chans.get(-1, b"\xff" * (w * h))
    return bytes(out)


def _chunk(tag, body):
    return (struct.pack(">I", len(body)) + tag + body
            + struct.pack(">I", zlib.crc32(tag + body) & 0xFFFFFFFF))


def encode_png(w, h, rgba):
    """決定的な PNG（RGBA 8-bit、フィルタ 0、deflate stored ブロック、補助チャンクなし）。"""
    stride = w * 4
    raw = b"".join(b"\x00" + rgba[y * stride:(y + 1) * stride] for y in range(h))
    z = bytearray(b"\x78\x01")
    pos = 0
    while True:
        blk = raw[pos:pos + 65535]
        pos += len(blk)
        final = 1 if pos >= len(raw) else 0
        z += struct.pack("<BHH", final, len(blk), len(blk) ^ 0xFFFF) + blk
        if final:
            break
    z += struct.pack(">I", zlib.adler32(raw) & 0xFFFFFFFF)
    return (b"\x89PNG\r\n\x1a\n"
            + _chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
            + _chunk(b"IDAT", bytes(z))
            + _chunk(b"IEND", b""))


# ---------------------------------------------------------------- 取り込み

def canonical_json(obj):
    return (json.dumps(obj, sort_keys=True, separators=(",", ":"),
                       ensure_ascii=False) + "\n").encode("utf-8")


def import_psd(data):
    """PSD バイト列を取り込む。(reasons, files) を返す。

    files は {相対パス: バイト列}。reasons が非空なら files は空。
    """
    reasons, r, canvas = parse_header(data)
    if reasons:
        return reasons, {}
    try:
        recs = read_layer_records(r)
        if not recs:
            return [reason(None, NO_LAYERS, "取り込めるレイヤーがない")], {}
        top = build_tree(recs)
    except PsdError as e:
        return [reason(None, CORRUPT, "入力破損: %s" % e)], {}
    flat = []
    assign_paths(top, None, flat)
    reasons = validate(flat)
    if reasons:
        # 構造上の拒否後も、寸法が有効なラスターのピクセル破損を全件列挙する
        for n in flat:
            if n["kind"] != "layer":
                continue
            left, top_, right, bottom = n["rec"]["rect"]
            if right - left <= 0 or bottom - top_ <= 0:
                continue
            try:
                decode_rgba(n["rec"])
            except PsdError as e:
                reasons.append(reason(n["path"], CORRUPT, "ピクセルデータ破損: %s" % e))
        return reasons, {}

    files = {}
    assets = {}
    parts = []
    groups = []
    order = [0]

    def walk(children):
        for n in children:
            rec = n["rec"]
            if n["kind"] == "group":
                first = order[0]
                gi = len(groups)
                groups.append({"path": n["path"]})
                walk(n["children"])
                groups[gi]["draw_order_first"] = first
                groups[gi]["draw_order_last"] = order[0] - 1
                continue
            left, top_, right, bottom = rec["rect"]
            w, h = right - left, bottom - top_
            try:
                png = encode_png(w, h, decode_rgba(rec))
            except PsdError as e:
                reasons.append(reason(n["path"], CORRUPT, "ピクセルデータ破損: %s" % e))
                continue
            sha = hashlib.sha256(png).hexdigest()
            aid = "asset_" + sha[:16]
            assets[sha] = {"id": aid, "sha256": sha}
            files["assets/%s.png" % sha] = png
            parts.append({
                "name": n["path"], "x": left, "y": top_, "width": w, "height": h,
                "draw_order": order[0],
                "opacity": round(rec["opacity"] / 255.0, 6),
                "asset_id": aid, "asset_sha256": sha,
            })
            order[0] += 1

    walk(top)
    if reasons:
        return reasons, {}
    table = {
        "format": "karakuri-psd-parts",
        "version": 1,
        "canvas": canvas,
        "assets": sorted(assets.values(), key=lambda a: a["id"]),
        "groups": groups,
        "parts": parts,
    }
    files["parts.json"] = canonical_json(table)
    return [], files


def write_output(out_dir, files):
    """一時ディレクトリへ全書き出ししてから out_dir へ原子的に置く。"""
    out_dir = os.path.abspath(out_dir)
    if os.path.exists(out_dir):
        if not os.path.isdir(out_dir) or os.listdir(out_dir):
            raise OSError("出力先が既に存在し空ではない: %s" % out_dir)
        os.rmdir(out_dir)
    parent = os.path.dirname(out_dir)
    os.makedirs(parent, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix=".psd_import_", dir=parent)
    try:
        for rel, blob in files.items():
            p = os.path.join(tmp, rel)
            os.makedirs(os.path.dirname(p), exist_ok=True)
            with open(p, "wb") as f:
                f.write(blob)
        os.rename(tmp, out_dir)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise


def rejection_json(reasons):
    return {"format": "karakuri-psd-import-result", "version": 1,
            "status": "rejected", "reasons": reasons}


def main(argv=None):
    ap = argparse.ArgumentParser(description="Karakuri PSD 取り込み（厳格・全体拒否）")
    ap.add_argument("input")
    ap.add_argument("--out", required=True)
    try:
        args = ap.parse_args(argv)
    except SystemExit as e:
        return EXIT_USAGE if e.code else EXIT_OK
    try:
        with open(args.input, "rb") as f:
            data = f.read()
    except OSError as e:
        print(json.dumps({"status": "error", "message": "入力を読めない: %s" % e},
                         ensure_ascii=False), file=sys.stderr)
        return EXIT_USAGE
    reasons, files = import_psd(data)
    if reasons:
        sys.stdout.write(canonical_json(rejection_json(reasons)).decode("utf-8"))
        return EXIT_REJECTED
    try:
        write_output(args.out, files)
    except OSError as e:
        print(json.dumps({"status": "error", "message": str(e)}, ensure_ascii=False),
              file=sys.stderr)
        return EXIT_USAGE
    summary = {"format": "karakuri-psd-import-result", "version": 1, "status": "ok",
               "parts_sha256": hashlib.sha256(files["parts.json"]).hexdigest(),
               "part_count": len(json.loads(files["parts.json"])["parts"])}
    sys.stdout.write(canonical_json(summary).decode("utf-8"))
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
