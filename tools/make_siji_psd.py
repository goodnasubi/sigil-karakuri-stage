#!/usr/bin/env python3
"""合成素材の PSD「シジ（仮）」を決定的に作る（段 2-5 のプレビュー用）。

実在のシジの素材（PSD）はリポジトリ内外のどこにも見つからなかったため、見本仕様（`sigil/karakuri/sample_spec.sigil`）の
素材 ID・メッシュの大きさに合わせた**合成素材**を作る。絵は幾何学図形だけの仮のもので、キャラクターの最終的な見た目を表さない。
Python 3 標準ライブラリのみ。テスト用の PSD 合成関数（`tools/test_psd_import.py`）を再利用する。

使い方: python3 tools/make_siji_psd.py <出力.psd>

レイヤー（下から上、`tools/psd_import.py` の取り込み対象だけ: 表示・通常ブレンド・不透明度 100%・マスクなし）:
  face_base  200x200 at (0, 0)      見本仕様 mesh_face（頂点 -100..100）
  hair_front 160x120 at (20, 20)    見本仕様 mesh_hair（x -80..80, y -40..80。キャンバスの上が +y）
  ribbon_top  60x40  at (70, 0)     見本仕様 mesh_ribbon（x -30..30, y 60..100）
キャンバスは 200x200。
"""
import math
import os
import struct
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_psd_import import encode_plane, make_psd  # noqa: E402


def paint(w, h, shapes, ss=3):
    """図形（被覆関数, 色, 不透明度）を順に重ね、ss×ss の標準サンプルで縁を滑らかにした RGBA 平面を返す。"""
    planes = [bytearray(), bytearray(), bytearray(), bytearray()]
    for y in range(h):
        for x in range(w):
            pr = pg = pb = pa = 0.0
            for sy in range(ss):
                for sx in range(ss):
                    px = x + (sx + 0.5) / ss
                    py = y + (sy + 0.5) / ss
                    r = g = b = a = 0.0
                    for cover, color, alpha in shapes:
                        if cover(px, py):
                            na = alpha + a * (1 - alpha)
                            r = (color[0] * alpha + r * a * (1 - alpha)) / na
                            g = (color[1] * alpha + g * a * (1 - alpha)) / na
                            b = (color[2] * alpha + b * a * (1 - alpha)) / na
                            a = na
                    pr += r * a
                    pg += g * a
                    pb += b * a
                    pa += a
            n = ss * ss
            if pa > 0:
                planes[0].append(min(255, round(pr / pa)))
                planes[1].append(min(255, round(pg / pa)))
                planes[2].append(min(255, round(pb / pa)))
            else:
                for p in planes[:3]:
                    p.append(0)
            planes[3].append(min(255, round(255 * pa / n)))
    return [bytes(p) for p in planes]


def ellipse(cx, cy, rx, ry):
    return lambda x, y: ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1.0


def triangle(p0, p1, p2):
    def cover(x, y):
        def side(a, b):
            return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0])
        s = (side(p0, p1), side(p1, p2), side(p2, p0))
        return all(v >= 0 for v in s) or all(v <= 0 for v in s)
    return cover


def face_planes():
    skin = (250, 226, 208)
    shapes = [
        (ellipse(100, 106, 85, 90), (214, 160, 140), 1.0),   # 輪郭
        (ellipse(100, 106, 81.5, 86.5), skin, 1.0),          # 顔
        (ellipse(58, 128, 13, 9), (255, 160, 170), 0.65),    # 頬（左）
        (ellipse(142, 128, 13, 9), (255, 160, 170), 0.65),   # 頬（右）
        (ellipse(70, 112, 9, 14), (58, 42, 72), 1.0),        # 目（左）
        (ellipse(130, 112, 9, 14), (58, 42, 72), 1.0),       # 目（右）
        (ellipse(73, 107, 3.2, 3.6), (255, 255, 255), 1.0),  # ハイライト（左）
        (ellipse(133, 107, 3.2, 3.6), (255, 255, 255), 1.0), # ハイライト（右）
        (ellipse(100, 150, 10, 4), (196, 84, 98), 1.0),      # 口
    ]
    return paint(200, 200, shapes)


def hair_planes():
    base = (72, 46, 112)
    light = (112, 84, 156)

    def dome(x, y):
        return ((x - 80) / 80) ** 2 + ((y - 76) / 76) ** 2 <= 1.0

    def fringe_edge(x):  # 前髪の下端。波形のぎざぎざ（左右対称ではない）
        return 64 + 20 * abs(math.sin((x + 6) * math.pi / 34)) + 6 * math.sin(x / 11.0)

    shapes = [
        (lambda x, y: dome(x, y) and y < fringe_edge(x), base, 1.0),
        (lambda x, y: dome(x, y) and y < fringe_edge(x) and 18 < y < 30 and 28 < x < 132 and
         (y - 24) > -0.18 * (x - 80) ** 2 / 20.0 - 6, light, 0.55),
    ]
    return paint(160, 120, shapes)


def ribbon_planes():
    red = (214, 48, 72)
    shapes = [
        (triangle((30, 20), (2, 3), (2, 37)), red, 1.0),
        (triangle((30, 20), (58, 3), (58, 37)), red, 1.0),
        (ellipse(30, 20, 7, 7), (150, 26, 48), 1.0),
    ]
    return paint(60, 40, shapes)


def layer(name, x, y, w, h, planes):
    chans = [(0, encode_plane(planes[0], w, h, "rle")), (1, encode_plane(planes[1], w, h, "rle")),
             (2, encode_plane(planes[2], w, h, "rle")), (-1, encode_plane(planes[3], w, h, "rle"))]
    return {"kind": "raster", "rec": [name, (x, y, x + w, y + h), chans, [], {}]}


def build():
    return make_psd([
        layer("face_base", 0, 0, 200, 200, face_planes()),
        layer("hair_front", 20, 20, 160, 120, hair_planes()),
        layer("ribbon_top", 70, 0, 60, 40, ribbon_planes()),
    ], w=200, h=200)


def main(argv):
    if len(argv) != 2:
        sys.stderr.write("使い方: make_siji_psd.py <出力.psd>\n")
        return 2
    with open(argv[1], "wb") as f:
        f.write(build())
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
