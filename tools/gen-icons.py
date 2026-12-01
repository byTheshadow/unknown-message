# -*- coding: utf-8 -*-
"""从参考母图生成「未读信号」PWA 图标。

母图：icons/source/icon-master.png（黑底 + 光晕星球 + 轨道 + 字标，1254px 原图的 2× 副本）
产出：icons/ 下四个 PNG，全部 RGB（无 alpha），文件名与 manifest.webmanifest / index.html
      里的引用一一对应。

运行：python tools/gen-icons.py
依赖：只用 Pillow。

关于 maskable：安卓会把图标裁成圆形/圆角方形，安全区是「直径 80% 的圆」。
这里不是简单按方框缩放，而是按「非黑像素到内容中心的最大距离」缩放，
让最远的那个像素正好落在安全圆内（留一点余量）。
"""
import math
import os

from PIL import Image, ImageChops

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'icons', 'source', 'icon-master.png')
OUT = os.path.join(ROOT, 'icons')

# 亮度阈值：低于它的算「背景黑」，不参与内容尺寸计算
CONTENT_THRESHOLD = 18
# maskable 安全圆半径（相对边长）。规范是 0.40，实测母图内容最远半径 0.421，
# 取 0.38 让最远像素离边界还剩一点余量，圆角/圆形裁切都不会咬到。
MASKABLE_SAFE_RADIUS = 0.38


def content_geometry(image):
    """返回 (内容 bbox, 内容中心, 最远像素到中心的距离)，单位是母图像素。"""
    lum = image.convert('L')
    mask = lum.point(lambda v: 255 if v > CONTENT_THRESHOLD else 0)
    box = mask.getbbox()
    if not box:
        raise SystemExit('母图里找不到任何内容，检查 icons/source/icon-master.png')

    px = mask.load()
    cx = (box[0] + box[2] - 1) / 2.0
    cy = (box[1] + box[3] - 1) / 2.0
    far = 0.0
    for y in range(box[1], box[3]):
        for x in range(box[0], box[2]):
            if px[x, y] > 0:
                d = math.hypot(x - cx, y - cy)
                if d > far:
                    far = d
    return box, (cx, cy), far


def plain(image, size):
    """any / apple-touch：整幅缩放到目标尺寸，黑底保留。"""
    return image.resize((size, size), Image.LANCZOS)


def channel_spread(image):
    """母图 R/G/B 之间的最大偏差，用来判断它是不是「几乎是灰度图」。"""
    r, g, b = image.split()
    worst = 0
    for a, c in ((r, g), (g, b), (r, b)):
        worst = max(worst, ImageChops.difference(a, c).getextrema()[1])
    return worst


def maskable(image, size, geo):
    """maskable：把内容缩到安全圆内，再放到同尺寸的纯黑画布中央。"""
    (_, (cx, cy), far) = geo
    scale = (MASKABLE_SAFE_RADIUS * size) / far
    w, h = image.size
    scaled = image.resize(
        (max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.LANCZOS
    )
    canvas = Image.new('RGB', (size, size), (0, 0, 0))
    canvas.paste(
        scaled,
        (int(round(size / 2.0 - cx * scale)), int(round(size / 2.0 - cy * scale))),
    )
    return canvas


def main():
    if not os.path.exists(SRC):
        raise SystemExit('缺少母图：' + SRC)

    image = Image.open(SRC).convert('RGB')
    geo = content_geometry(image)
    box, center, far = geo
    print(
        '母图 %dx%d  内容 bbox=%s  中心=(%.1f, %.1f)  最远半径=%.1f (%.3f×边长)'
        % (image.size[0], image.size[1], box, center[0], center[1], far, far / image.size[0])
    )

    # 母图几乎是纯灰（通道偏差 <= 8）：存成灰度 PNG 能省掉约 2/3 体积，
    # 肉眼零差别；万一以后换成彩色母图，这里会自动留在 RGB。
    neutral = channel_spread(image) <= 8
    out_mode = 'L' if neutral else 'RGB'
    print('母图几乎无彩色（通道偏差 %d）：按 %s 输出' % (channel_spread(image), out_mode))

    targets = [
        ('icon-192.png', 192, 'plain'),
        ('icon-512.png', 512, 'plain'),
        ('icon-maskable-512.png', 512, 'maskable'),
        ('apple-touch-icon-180.png', 180, 'plain'),
    ]
    for name, size, kind in targets:
        im = maskable(image, size, geo) if kind == 'maskable' else plain(image, size)
        if out_mode == 'L':
            im = im.convert('L')
        path = os.path.join(OUT, name)
        # 一律不带 alpha：iOS 那条不允许透明，安卓也不需要透出底色
        im.save(path, optimize=True)
        print('wrote %-26s %d  %6d bytes' % (name, size, os.path.getsize(path)))


if __name__ == '__main__':
    main()
