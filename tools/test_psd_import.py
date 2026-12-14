#!/usr/bin/env python3
"""tools/psd_import.py のテスト。テスト用 PSD は生成コードで合成する（バイナリ fixture なし）。"""

import hashlib
import json
import os
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import psd_import as P  # noqa: E402

TOOL = os.path.join(HERE, "psd_import.py")


# ------------------------------------------------------------ PSD 合成

def pad4(b):
    return b + b"\x00" * ((-len(b)) % 4)


def block(key, data):
    data = pad4(data)
    return b"8BIM" + key + struct.pack(">I", len(data)) + data


def pixels(w, h, base):
    """決定的なピクセル。戻り値は R,G,B,A の平面（各 w*h バイト）。"""
    r = bytearray(); g = bytearray(); b = bytearray(); a = bytearray()
    for y in range(h):
        for x in range(w):
            r.append((base + x) & 255)
            g.append((base * 2 + y) & 255)
            b.append((base * 3 + x + y) & 255)
            a.append(255 - ((x + y) & 3))
    return [bytes(r), bytes(g), bytes(b), bytes(a)]


def rle(plane, w, h):
    rows, counts = [], []
    for y in range(h):
        row = plane[y * w:(y + 1) * w]
        enc = bytearray()
        for i in range(0, len(row), 128):
            chunk = row[i:i + 128]
            enc.append(len(chunk) - 1)
            enc += chunk
        rows.append(bytes(enc))
        counts.append(len(enc))
    return struct.pack(">H", 1) + struct.pack(">%dH" % h, *counts) + b"".join(rows)


def encode_plane(plane, w, h, comp):
    if comp == "raw":
        return struct.pack(">H", 0) + plane
    if comp == "rle":
        return rle(plane, w, h)
    if comp == "zip":
        return struct.pack(">H", 2) + zlib.compress(plane)
    if comp == "zipp":
        buf = bytearray(plane)
        for y in range(h):
            for x in range(w - 1, 0, -1):
                buf[y * w + x] = (buf[y * w + x] - buf[y * w + x - 1]) & 255
        return struct.pack(">H", 3) + zlib.compress(bytes(buf))
    raise ValueError(comp)


def record(name, rect, channels, blend=b"norm", opacity=255, clip=0, flags=0,
           mask=b"", blocks=(), ranges=b""):
    left, top, right, bottom = rect
    out = struct.pack(">iiii", top, left, bottom, right)
    out += struct.pack(">H", len(channels))
    for cid, data in channels:
        out += struct.pack(">hI", cid, len(data))
    out += b"8BIM" + blend + bytes([opacity, clip, flags, 0])
    pascal = name.encode("ascii", "replace")[:255]
    extra = struct.pack(">I", len(mask)) + mask
    extra += struct.pack(">I", len(ranges)) + ranges
    extra += pad4(bytes([len(pascal)]) + pascal)
    uni = name.encode("utf-16-be")
    extra += block(b"luni", struct.pack(">I", len(name)) + uni)
    for key, data in blocks:
        extra += block(key, data)
    out += struct.pack(">I", len(extra)) + extra
    return out


def empty_channels():
    return [(0, struct.pack(">H", 0)), (1, struct.pack(">H", 0)),
            (2, struct.pack(">H", 0)), (-1, struct.pack(">H", 0))]


def raster(name, x, y, w, h, base=10, comp="raw", **kw):
    """ラスターレイヤー。kw: opacity, fill, flags, clip, blend, mask, blocks, alpha"""
    kw = dict(kw)
    fill = kw.pop("fill", None)
    alpha = kw.pop("alpha", True)
    blocks = list(kw.pop("blocks", ()))
    if fill is not None:
        blocks.append((b"iOpa", bytes([fill])))
    pl = pixels(w, h, base)
    chans = [(0, encode_plane(pl[0], w, h, comp)), (1, encode_plane(pl[1], w, h, comp)),
             (2, encode_plane(pl[2], w, h, comp))]
    if alpha:
        chans.append((-1, encode_plane(pl[3], w, h, comp)))
    return {"kind": "raster", "rec": [name, (x, y, x + w, y + h), chans, blocks, kw]}


def other(name, key, data=b"\x00" * 4, **kw):
    """ピクセルを持たないレイヤー（調整・テキスト等）。"""
    return {"kind": "raster", "rec": [name, (0, 0, 0, 0), empty_channels(),
                                       [(key, data)], dict(kw)]}


def group(name, children, **kw):
    kw = dict(kw)
    fill = kw.pop("fill", None)
    blocks = list(kw.pop("blocks", ()))
    if fill is not None:
        blocks.append((b"iOpa", bytes([fill])))
    return {"kind": "group", "name": name, "children": children, "blocks": blocks, "kw": kw}


def flatten(items):
    recs = []
    for it in items:
        if it["kind"] == "raster":
            name, rect, chans, blocks, kw = it["rec"]
            recs.append((name, rect, chans, blocks, kw))
        else:
            recs.append(("</Layer group>", (0, 0, 0, 0), empty_channels(),
                         [(b"lsct", struct.pack(">I", 3))], {}))
            recs.extend(flatten(it["children"]))
            kw = dict(it["kw"])
            kw.setdefault("blend", b"pass")
            recs.append((it["name"], (0, 0, 0, 0), empty_channels(),
                         [(b"lsct", struct.pack(">I", 1))] + it["blocks"], kw))
    return recs


def make_psd(items, w=64, h=64, depth=8, mode=3, version=1, channels=4):
    recs = flatten(items)
    body = b"".join(record(n, r, c, blocks=b, **k) for n, r, c, b, k in recs)
    cdata = b"".join(d for _, _, chs, _, _ in recs for _, d in chs)
    li = struct.pack(">h", len(recs)) + body + cdata
    li = pad4(li)
    layer_mask = struct.pack(">I", len(li)) + li + struct.pack(">I", 0)
    out = b"8BPS" + struct.pack(">H", version) + b"\x00" * 6
    out += struct.pack(">HIIHH", channels, h, w, depth, mode)
    out += struct.pack(">I", 0) + struct.pack(">I", 0)
    out += struct.pack(">I", len(layer_mask)) + layer_mask
    out += struct.pack(">H", 0) + b"\x00" * (w * h * channels)
    return out


def sample():
    return make_psd([
        raster("body", 4, 5, 6, 4, base=10, comp="rle"),
        group("head", [
            raster("face", -2, 3, 5, 5, base=40, comp="zip"),
            raster("eye", 9, 9, 3, 2, base=70, comp="zipp", opacity=128),
        ]),
        raster("ribbon", 0, 0, 4, 4, base=90, alpha=False),
    ])


# ------------------------------------------------------------ テスト

def codes(reasons):
    return sorted((r["layer"], r["code"]) for r in reasons)


class Base(unittest.TestCase):
    def assertRejected(self, data, expect):
        reasons, files = P.import_psd(data)
        self.assertEqual(files, {})
        got = [(r["layer"], r["code"]) for r in reasons]
        for e in expect:
            self.assertIn(e, got)
        for r in reasons:
            self.assertTrue(r["message"])
        return reasons


class ImportOk(Base):
    def test_structure(self):
        reasons, files = P.import_psd(sample())
        self.assertEqual(reasons, [])
        table = json.loads(files["parts.json"])
        self.assertEqual(table["format"], "karakuri-psd-parts")
        self.assertEqual(table["canvas"], {"width": 64, "height": 64})
        parts = table["parts"]
        # 描画順はファイル順（下→上）の DFS、ラスターのみに 0 から連番
        self.assertEqual([p["name"] for p in parts],
                         ["body", "head/face", "head/eye", "ribbon"])
        self.assertEqual([p["draw_order"] for p in parts], [0, 1, 2, 3])
        self.assertEqual([(p["x"], p["y"], p["width"], p["height"]) for p in parts],
                         [(4, 5, 6, 4), (-2, 3, 5, 5), (9, 9, 3, 2), (0, 0, 4, 4)])
        self.assertEqual([p["opacity"] for p in parts], [1.0, 1.0, round(128 / 255, 6), 1.0])
        self.assertEqual(table["groups"],
                         [{"path": "head", "draw_order_first": 1, "draw_order_last": 2}])
        for p in parts:
            png = files["assets/%s.png" % p["asset_sha256"]]
            self.assertEqual(hashlib.sha256(png).hexdigest(), p["asset_sha256"])
        ids = {a["id"]: a["sha256"] for a in table["assets"]}
        for p in parts:
            self.assertEqual(ids[p["asset_id"]], p["asset_sha256"])

    def test_png_pixels_all_compressions(self):
        _, files = P.import_psd(sample())
        table = json.loads(files["parts.json"])
        for p, base, comp in [(table["parts"][0], 10, "rle"), (table["parts"][1], 40, "zip"),
                              (table["parts"][2], 70, "zipp")]:
            png = files["assets/%s.png" % p["asset_sha256"]]
            w, h, rgba = decode_png(png)
            pl = pixels(w, h, base)
            self.assertEqual(rgba[0::4], pl[0])
            self.assertEqual(rgba[1::4], pl[1])
            self.assertEqual(rgba[2::4], pl[2])
            self.assertEqual(rgba[3::4], pl[3])
        # アルファなしは不透明 255
        p = table["parts"][3]
        _, _, rgba = decode_png(files["assets/%s.png" % p["asset_sha256"]])
        self.assertEqual(set(rgba[3::4]), {255})

    def test_deterministic(self):
        a = P.import_psd(sample())[1]
        b = P.import_psd(sample())[1]
        self.assertEqual(a, b)

    def test_pinned_hashes(self):
        _, files = P.import_psd(sample())
        self.assertEqual(hashlib.sha256(files["parts.json"]).hexdigest(), PINNED_PARTS)
        table = json.loads(files["parts.json"])
        self.assertEqual([p["asset_sha256"] for p in table["parts"]], PINNED_ASSETS)

    def test_cli_success_and_files(self):
        with tempfile.TemporaryDirectory() as td:
            src = os.path.join(td, "in.psd")
            with open(src, "wb") as f:
                f.write(sample())
            out = os.path.join(td, "out")
            r = subprocess.run([sys.executable, TOOL, src, "--out", out],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 0, r.stderr)
            res = json.loads(r.stdout)
            self.assertEqual(res["status"], "ok")
            with open(os.path.join(out, "parts.json"), "rb") as f:
                self.assertEqual(hashlib.sha256(f.read()).hexdigest(), res["parts_sha256"])
            self.assertEqual(res["parts_sha256"], PINNED_PARTS)
            self.assertEqual(len(os.listdir(os.path.join(out, "assets"))), 4)
            self.assertEqual([n for n in os.listdir(td) if n.startswith(".psd_import_")], [])


def decode_png(png):
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    pos, idat, w, h = 8, b"", 0, 0
    tags = []
    while pos < len(png):
        n = struct.unpack(">I", png[pos:pos + 4])[0]
        tag = png[pos + 4:pos + 8]
        body = png[pos + 8:pos + 8 + n]
        crc = struct.unpack(">I", png[pos + 8 + n:pos + 12 + n])[0]
        assert crc == zlib.crc32(tag + body) & 0xFFFFFFFF
        tags.append(tag)
        if tag == b"IHDR":
            w, h = struct.unpack(">II", body[:8])
            assert body[8:] == bytes([8, 6, 0, 0, 0])
        if tag == b"IDAT":
            idat += body
        pos += 12 + n
    assert tags == [b"IHDR", b"IDAT", b"IEND"]
    raw = zlib.decompress(idat)
    out = bytearray()
    for y in range(h):
        row = raw[y * (w * 4 + 1):(y + 1) * (w * 4 + 1)]
        assert row[0] == 0
        out += row[1:]
    return w, h, bytes(out)


class Reject(Base):
    def one(self, layer, expect_code, **kw):
        data = make_psd([raster("a", 0, 0, 2, 2), layer])
        return self.assertRejected(data, [(layer_name(layer), expect_code)])

    def test_hidden_layer(self):
        self.one(raster("h", 0, 0, 2, 2, flags=2), P.HIDDEN)

    def test_hidden_group(self):
        data = make_psd([group("g", [raster("c", 0, 0, 2, 2)], flags=2)])
        self.assertRejected(data, [("g", P.HIDDEN)])

    def test_raster_fill_opacity(self):
        self.one(raster("f", 0, 0, 2, 2, fill=128), P.FILL_OPACITY)

    def test_group_opacity(self):
        data = make_psd([group("g", [raster("c", 0, 0, 2, 2)], opacity=200)])
        self.assertRejected(data, [("g", P.GROUP_OPACITY)])

    def test_group_fill_opacity(self):
        data = make_psd([group("g", [raster("c", 0, 0, 2, 2)], fill=10)])
        self.assertRejected(data, [("g", P.GROUP_OPACITY)])

    def test_layer_mask(self):
        mask = struct.pack(">iiiiBB", 0, 0, 2, 2, 255, 0) + b"\x00\x00"
        self.one(raster("m", 0, 0, 2, 2, mask=mask), P.MASK)

    def test_vector_mask(self):
        self.one(raster("v", 0, 0, 2, 2, blocks=[(b"vmsk", b"\x00" * 8)]), P.VECTOR_MASK)

    def test_clipping(self):
        self.one(raster("c", 0, 0, 2, 2, clip=1), P.CLIPPING)

    def test_adjustment(self):
        for key in (b"curv", b"hue2", b"levl"):
            self.one(other("adj", key), P.ADJUSTMENT)

    def test_effects(self):
        self.one(raster("e", 0, 0, 2, 2, blocks=[(b"lfx2", b"\x00" * 8)]), P.EFFECT)

    def test_blend_mode(self):
        for mode in (b"mul ", b"scrn", b"over"):
            self.one(raster("b", 0, 0, 2, 2, blend=mode), P.BLEND_MODE)

    def test_group_blend_mode(self):
        data = make_psd([group("g", [raster("c", 0, 0, 2, 2)], blend=b"mul ")])
        self.assertRejected(data, [("g", P.BLEND_MODE)])

    def test_group_normal_blend_ok(self):
        data = make_psd([group("g", [raster("c", 0, 0, 2, 2)], blend=b"norm")])
        self.assertEqual(P.import_psd(data)[0], [])

    def test_smart_object(self):
        self.one(other("so", b"SoLd"), P.SMART_OBJECT)

    def test_text_shape_fill(self):
        self.one(other("t", b"TySh"), P.TEXT)
        self.one(other("s", b"vsms"), P.VECTOR_MASK)
        self.one(other("s2", b"vsms"), P.SHAPE)
        self.one(other("f", b"SoCo"), P.FILL_LAYER)

    def test_non_rgb_and_depth(self):
        self.assertRejected(make_psd([raster("a", 0, 0, 2, 2)], mode=4),
                            [(None, P.COLOR_MODE)])
        self.assertRejected(make_psd([raster("a", 0, 0, 2, 2)], mode=1),
                            [(None, P.COLOR_MODE)])
        self.assertRejected(make_psd([raster("a", 0, 0, 2, 2)], depth=16),
                            [(None, P.BIT_DEPTH)])
        rs = self.assertRejected(make_psd([raster("a", 0, 0, 2, 2)], mode=9, depth=32),
                                 [(None, P.COLOR_MODE), (None, P.BIT_DEPTH)])
        self.assertEqual(len(rs), 2)

    def test_psb_version(self):
        self.assertRejected(make_psd([raster("a", 0, 0, 2, 2)], version=2),
                            [(None, P.VERSION)])

    def test_duplicate_name(self):
        data = make_psd([raster("a", 0, 0, 2, 2), raster("a", 1, 1, 2, 2)])
        self.assertRejected(data, [("a", P.DUPLICATE)])
        # 別グループなら同名でも一意パス
        ok = make_psd([group("g1", [raster("a", 0, 0, 2, 2)]),
                       group("g2", [raster("a", 0, 0, 2, 2)])])
        self.assertEqual(P.import_psd(ok)[0], [])
        # グループとレイヤーが同じパス
        data = make_psd([raster("g", 0, 0, 2, 2), group("g", [raster("c", 0, 0, 2, 2)])])
        self.assertRejected(data, [("g", P.DUPLICATE)])

    def test_empty_layer(self):
        data = make_psd([raster("a", 0, 0, 2, 2), raster("z", 0, 0, 0, 3)])
        self.assertRejected(data, [("z", P.EMPTY_LAYER)])

    def test_empty_group(self):
        self.assertRejected(make_psd([raster("a", 0, 0, 2, 2), group("g", [])]),
                            [("g", P.EMPTY_GROUP)])

    def test_invalid_names(self):
        self.assertRejected(make_psd([raster("", 0, 0, 2, 2)]), [("", P.INVALID_NAME)])
        self.assertRejected(make_psd([raster("a/b", 0, 0, 2, 2)]), [("a/b", P.INVALID_NAME)])
        self.assertRejected(make_psd([group("g/h", [raster("c", 0, 0, 2, 2)])]),
                            [("g/h", P.INVALID_NAME)])

    def test_no_layers(self):
        self.assertRejected(make_psd([]), [(None, P.NO_LAYERS)])

    def test_corrupt(self):
        good = sample()
        self.assertRejected(b"", [(None, P.CORRUPT)])
        self.assertRejected(b"XXXX" + good[4:], [(None, P.CORRUPT)])
        self.assertRejected(good[:200], [(None, P.CORRUPT)])
        self.assertRejected(good[:60], [(None, P.CORRUPT)])

    def test_corrupt_unbalanced_group(self):
        recs = [("</Layer group>", (0, 0, 0, 0), empty_channels(),
                 [(b"lsct", struct.pack(">I", 3))], {})]
        items = [{"kind": "raster", "rec": list(r)} for r in recs]
        self.assertRejected(make_psd(items), [(None, P.CORRUPT)])

    def test_blend_range_non_default(self):
        dflt = bytes([0, 0, 255, 255, 0, 0, 255, 255])
        bad = bytes([0, 0, 128, 255, 0, 0, 255, 255]) + dflt * 3
        self.one(raster("br", 0, 0, 2, 2, ranges=bad), P.BLEND_RANGE)

    def test_channel_blend_restriction(self):
        # 赤を合成から除外する非空の brst は全体拒否（レイヤー・グループとも）
        brst = struct.pack(">I", 0)
        self.one(raster("br", 0, 0, 2, 2, blocks=[(b"brst", brst)]), P.CHANNEL_RESTRICT)
        self.assertRejected(
            make_psd([group("g", [raster("c", 0, 0, 2, 2)], blocks=[(b"brst", brst)])]),
            [("g", P.CHANNEL_RESTRICT)])

    def test_empty_brst_accepted(self):
        # 空の brst は従来どおり受理
        data = make_psd([raster("a", 0, 0, 2, 2, blocks=[(b"brst", b"")])])
        reasons, files = P.import_psd(data)
        self.assertEqual(reasons, [])
        self.assertTrue(files)

    def test_blend_range_default_ok(self):
        dflt = bytes([0, 0, 255, 255, 0, 0, 255, 255]) * 4
        reasons, files = P.import_psd(make_psd([raster("a", 0, 0, 2, 2, ranges=dflt)]))
        self.assertEqual(reasons, [])

    def test_corrupt_listed_with_structural(self):
        bad = raster("c", 0, 0, 3, 3)
        bad["rec"][2][0] = (0, struct.pack(">H", 0) + b"\x00\x00")
        self.assertRejected(make_psd([raster("h", 0, 0, 2, 2, flags=2), bad]),
                            [("h", P.HIDDEN), ("c", P.CORRUPT)])

    def test_corrupt_pixel_data(self):
        bad = raster("a", 0, 0, 3, 3)
        bad["rec"][2][0] = (0, struct.pack(">H", 0) + b"\x00\x00")  # 長さ不一致
        self.assertRejected(make_psd([bad]), [("a", P.CORRUPT)])

    def test_all_reasons_listed_and_children_checked(self):
        data = make_psd([
            raster("a", 0, 0, 2, 2, flags=2, fill=5, clip=1),
            group("g", [raster("x", 0, 0, 2, 2, blend=b"mul "), group("e", [])],
                  opacity=10),
            other("adj", b"curv"),
            raster("a", 3, 3, 2, 2),
        ])
        reasons = self.assertRejected(data, [
            ("a", P.HIDDEN), ("a", P.FILL_OPACITY), ("a", P.CLIPPING), ("a", P.DUPLICATE),
            ("g", P.GROUP_OPACITY), ("g/x", P.BLEND_MODE), ("g/e", P.EMPTY_GROUP),
            ("adj", P.ADJUSTMENT), ("adj", P.EMPTY_LAYER),
        ])
        self.assertEqual(len(reasons), 9)

    def test_cli_rejection_no_partial_output(self):
        with tempfile.TemporaryDirectory() as td:
            src = os.path.join(td, "in.psd")
            with open(src, "wb") as f:
                f.write(make_psd([raster("a", 0, 0, 2, 2, flags=2),
                                  raster("b", 0, 0, 2, 2, fill=1)]))
            out = os.path.join(td, "out")
            r = subprocess.run([sys.executable, TOOL, src, "--out", out],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 1)
            res = json.loads(r.stdout)
            self.assertEqual(res["status"], "rejected")
            self.assertEqual([(x["layer"], x["code"]) for x in res["reasons"]],
                             [("a", P.HIDDEN), ("b", P.FILL_OPACITY)])
            self.assertEqual(os.listdir(td), ["in.psd"])

    def test_cli_usage_errors(self):
        with tempfile.TemporaryDirectory() as td:
            r = subprocess.run([sys.executable, TOOL, os.path.join(td, "none.psd"),
                                "--out", os.path.join(td, "o")],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
            src = os.path.join(td, "in.psd")
            with open(src, "wb") as f:
                f.write(sample())
            out = os.path.join(td, "o")
            os.mkdir(out)
            open(os.path.join(out, "x"), "w").close()
            r = subprocess.run([sys.executable, TOOL, src, "--out", out],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)
            self.assertEqual(os.listdir(out), ["x"])
            r = subprocess.run([sys.executable, TOOL], capture_output=True, text=True)
            self.assertEqual(r.returncode, 2)


def layer_name(item):
    return item["rec"][0]


PINNED_PARTS = "35cdbcf2277dbe4cceafbd482b19d75324a9d3cf9afb7640726c8c82812201fd"
PINNED_ASSETS = [
    "dfa1e15728cc632ef494f394be6cfeb3cc957181e832b0185a2a375bf728aae0",
    "f62be4528552b16feb38ee98d0423c5da1ce88779a706421a423238a501b3a19",
    "a63a0d9b42a1964cfbf1bcf4f0e600beac0a97b54f3ad55a0392e2d21950c768",
    "356d7166d54c62f9b2ee5613a7cb06fe084201d290f138f440f77925c3dea83f",
]

if __name__ == "__main__":
    unittest.main()
