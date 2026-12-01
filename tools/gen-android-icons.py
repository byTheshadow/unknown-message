# -*- coding: utf-8 -*-
"""从 PWA 母图生成 Android 启动图标（legacy + adaptive 前景层 + round）。

母图：icons/source/icon-master.png
产出：android/app/src/main/res/mipmap-*/ 下
    ic_launcher.png            legacy 方形（48/72/96/144/192）
    ic_launcher_round.png      legacy 圆形（同上，圆形裁切）
    ic_launcher_foreground.png adaptive 前景层（108dp 画布：108/162/216/324/432）

尺寸依据：adaptive icon 画布 108dp，系统裁成圆形/圆角方形，
可见安全区是中间直径 66dp 的圆 —— 半径 33/108 = 0.3056。
这里按 0.30 缩放内容，比安全区再收一点。

前景层用「亮度当 alpha」：黑底全透明、光晕与字标保留，
叠在 adaptive 的纯黑背景色上，和整幅方图视觉一致。

运行：python tools/gen-android-icons.py
依赖：只用 Pillow。
"""
import math
import os

from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'icons', 'source', 'icon-master.png')
RES = os.path.join(ROOT, 'android', 'app', 'src', 'main', 'res')

CONTENT_THRESHOLD = 18
LEGACY = [('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)]
ADAPTIVE = [('mdpi', 108), ('hdpi', 162), ('xhdpi', 216), ('xxhdpi', 324), ('xxxhdpi', 432)]

FOREGROUND_RADIUS = 0.30


def content_geometry(image):
    """(内容中心, 最远像素到中心的距离)，单位是母图像素。"""
    mask = image.convert('L').point(lambda v: 255 if v > CONTENT_THRESHOLD else 0)
    box = mask.getbbox()
    if not box:
        raise SystemExit('母图里找不到内容')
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
    return (cx, cy), far


def plain(image, size):
    """legacy：整幅缩放到目标尺寸，不透明。"""
    return image.resize((size, size), Image.LANCZOS).convert('RGBA')


def foreground(image, size, geo):
    """adaptive 前景层：内容缩到 radius_frac×size，黑底转透明。"""
    (cx, cy), far = geo
    scale = (FOREGROUND_RADIUS * size) / far
    w, h = image.size
    scaled = image.resize(
        (max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.LANCZOS
    )
    rgba = scaled.convert('RGBA')
    rgba.putalpha(scaled.convert('L'))  # 黑→透明，光晕→不透明
    canvas = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    canvas.alpha_composite(
        rgba,
        (int(round(size / 2.0 - cx * scale)), int(round(size / 2.0 - cy * scale))),
    )
    return canvas


def circular(image):
    """方形图裁成圆形，四角透明。"""
    size = image.size[0]
    big = size * 4
    mask = Image.new('L', (big, big), 0)
    ImageDraw.Draw(mask).ellipse([0, 0, big - 1, big - 1], fill=255)
    out = image.copy()
    out.putalpha(mask.resize((size, size), Image.LANCZOS))
    return out


def main():
    if not os.path.exists(SRC):
        raise SystemExit('缺少母图：' + SRC)
    image = Image.open(SRC).convert('RGB')
    (cx, cy), far = content_geometry(image)
    print('母图 %dx%d  内容中心=(%.1f, %.1f)  最远半径 %.1f' % (image.size[0], image.size[1], cx, cy, far))

    for bucket, size in LEGACY:
        out_dir = os.path.join(RES, 'mipmap-' + bucket)
        os.makedirs(out_dir, exist_ok=True)
        square = plain(image, size)
        square.save(os.path.join(out_dir, 'ic_launcher.png'), optimize=True)
        circular(square).save(os.path.join(out_dir, 'ic_launcher_round.png'), optimize=True)
        print('wrote mipmap-%-8s %3d  ic_launcher.png + ic_launcher_round.png' % (bucket, size))

    for bucket, size in ADAPTIVE:
        out_dir = os.path.join(RES, 'mipmap-' + bucket)
        os.makedirs(out_dir, exist_ok=True)
        fg = foreground(image, size, ((cx, cy), far))
        fg.save(os.path.join(out_dir, 'ic_launcher_foreground.png'), optimize=True)
        print('wrote mipmap-%-8s %3d  ic_launcher_foreground.png' % (bucket, size))


if __name__ == '__main__':
    main()
