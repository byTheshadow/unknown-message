# -*- coding: utf-8 -*-
"""生成「未读信号」PWA 图标：纸面 + 听筒轮廓 + 未读圆点。

母题取自 assets/phone.svg 的听筒路径（同一个 48×48 坐标系、同一段 d），
去掉原来的两条信号弧，把右上角让给一颗实心「未读圆点」。

运行：python tools/gen-icons.py
依赖：Pillow。只写 icons/ 下四个 PNG，不碰任何业务代码。
"""
import math
import os
import re

from PIL import Image, ImageDraw

PAPER = (242, 242, 239)   # --paper #f2f2ef
INK = (17, 17, 17)        # --ink   #111111

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'icons')

# 与 assets/phone.svg 第一条 path 完全一致的听筒轮廓（48×48）。
HANDSET = (
    'M14.6 9.2L20.4 15.8L17.2 19.4C18.8 23.6 21.7 26.5 25.8 28.2'
    'L29.5 25L36.1 30.8C37.2 31.8 37.4 33.4 36.6 34.7L34.6 37.6'
    'C33.9 38.7 32.5 39.2 31.3 38.8C19.3 35.1 12.9 28.7 9.2 16.7'
    'C8.8 15.5 9.3 14.1 10.4 13.4L13.3 11.4C14.6 10.6 16.2 10.8 17.2 11.9'
)

STROKE = 1.8            # 48 坐标系下的描边宽度；比 svg 的 1.5 稍重，48px 下才不糊
DOT_CENTER = (35.4, 12.0)
DOT_RADIUS = 4.2

CUBIC_STEPS = 24
SUPERSAMPLE = 4
# 主体占画布比例。maskable 的 80% 安全圆内接正方形约 0.566，留一点余量取 0.55。
ART_ANY = 0.70
ART_MASKABLE = 0.55


def cubic(p0, p1, p2, p3, t):
    u = 1.0 - t
    return (
        u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0],
        u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1],
    )


def flatten(d):
    """把只含 M / L / C 的绝对坐标路径拍平成折线点列。"""
    pts = []
    cur = (0.0, 0.0)
    for cmd, args in re.findall(r'([MLC])([^MLC]*)', d):
        n = [float(v) for v in re.findall(r'-?\d+(?:\.\d+)?', args)]
        if cmd in 'ML':
            for i in range(0, len(n), 2):
                cur = (n[i], n[i + 1])
                pts.append(cur)
        else:
            for i in range(0, len(n), 6):
                p1 = (n[i], n[i + 1])
                p2 = (n[i + 2], n[i + 3])
                p3 = (n[i + 4], n[i + 5])
                for k in range(1, CUBIC_STEPS + 1):
                    pts.append(cubic(cur, p1, p2, p3, k / CUBIC_STEPS))
                cur = p3
    return pts


def stamp(mask, pts, radius, value):
    """沿折线盖圆点：圆形笔头，天然带圆角接头。"""
    draw = ImageDraw.Draw(mask)
    for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
        dist = math.hypot(x1 - x0, y1 - y0)
        steps = max(1, int(dist / max(0.35, radius * 0.35)))
        for i in range(steps + 1):
            t = i / steps
            x = x0 + (x1 - x0) * t
            y = y0 + (y1 - y0) * t
            draw.ellipse([x - radius, y - radius, x + radius, y + radius], fill=value)


def art_bbox(pts, stroke, dot_c, dot_r):
    half = stroke / 2.0
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    return (
        min(min(xs) - half, dot_c[0] - dot_r),
        min(min(ys) - half, dot_c[1] - dot_r),
        max(max(xs) + half, dot_c[0] + dot_r),
        max(max(ys) + half, dot_c[1] + dot_r),
    )


def render(size, art_scale):
    big = size * SUPERSAMPLE
    pts = flatten(HANDSET)
    x0, y0, x1, y1 = art_bbox(pts, STROKE, DOT_CENTER, DOT_RADIUS)
    box = max(x1 - x0, y1 - y0)
    scale = (art_scale * big) / box
    # 主体几何中心对齐画布中心
    ox = big / 2.0 - (x0 + x1) / 2.0 * scale
    oy = big / 2.0 - (y0 + y1) / 2.0 * scale
    mapped = [(p[0] * scale + ox, p[1] * scale + oy) for p in pts]

    mask = Image.new('L', (big, big), 0)
    stamp(mask, mapped, STROKE * scale / 2.0, 255)

    dot = (
        DOT_CENTER[0] * scale + ox,
        DOT_CENTER[1] * scale + oy,
        DOT_RADIUS * scale,
    )
    ImageDraw.Draw(mask).ellipse(
        [dot[0] - dot[2], dot[1] - dot[2], dot[0] + dot[2], dot[1] + dot[2]], fill=255
    )

    im = Image.new('RGB', (big, big), PAPER)
    im.paste(Image.new('RGB', (big, big), INK), (0, 0), mask)
    return im.resize((size, size), Image.LANCZOS)


def main():
    os.makedirs(OUT, exist_ok=True)
    targets = [
        ('icon-192.png', 192, ART_ANY),
        ('icon-512.png', 512, ART_ANY),
        ('icon-maskable-512.png', 512, ART_MASKABLE),
        ('apple-touch-icon-180.png', 180, ART_ANY),
    ]
    for name, size, art in targets:
        path = os.path.join(OUT, name)
        # 一律 RGB：苹果那条不允许 alpha，安卓也省得判底色
        render(size, art).save(path, optimize=True)
        print('wrote', name, size, os.path.getsize(path), 'bytes')


if __name__ == '__main__':
    main()
