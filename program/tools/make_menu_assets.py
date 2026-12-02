# -*- coding: utf-8 -*-
"""特别模式子菜单用图：把「电子小说 / Voice Drama / 返回」三个按钮文字烘成 PNG。

为什么单独烘图：标题菜单的按钮文字是**贴图**（assets/menu/*.png，白字 + 深色描边，
悬停版染成金色），不是 DOM 文字；新加的三个按钮要和原有四项完全同款，
所以也走同一套：白字/金字两张、透明底、高度统一 30px（CSS 里按 21.5px 显示）。

字从哪来（都不进仓库，换机器要重跑）：
    中文 —— 补丁字模 subfont.tga（解包素材），和游戏里中文同一个字体；
            字模里没有的字（如「返」）由 sub_render 回退到微软雅黑 27px。
    Voice Drama —— 原版没有中文字体里的拉丁字形，用 Windows 自带的
            Times New Roman Bold Italic 现画（原版菜单就是这套衬线拉丁）。

用法：
    python tools/make_menu_assets.py            # 生成全部
    python tools/make_menu_assets.py --check    # 只报告缺什么，不写文件
"""
import argparse
import os
import sys

from PIL import Image, ImageDraw, ImageFont

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(BASE, "src")
OUT = os.path.join(BASE, "res", "assets", "menu")

TARGET_H = 30            # 和现有 assets/menu/*.png 同高（CSS 再缩到 21.5px 显示）
INK_H = 23               # 字身墨迹高度：现有 start.png 就是 23（量过），新标签按它对齐
GOLD = (254, 238, 144)   # 悬停金色，取自现有 start_on.png 的字身主色
LATIN_FONT = r"C:/Windows/Fonts/timesbi.ttf"   # Times New Roman Bold Italic
LATIN_SIZE = 30
STROKE = 2

# 名字 -> ("cn", 文字) | ("latin", 文字)
ITEMS = {
    "novel": ("cn", "电子小说"),
    "voice": ("latin", "Voice Drama"),
    "back": ("cn", "返回"),
}


def runtime_assets():
    """补丁字模所在的运行时素材目录（dev 是 build_env/assets；打包版在 _internal/assets）。"""
    for p in (os.path.join(BASE, "build_env", "assets"), os.path.join(SRC, "assets")):
        if os.path.isfile(os.path.join(p, "subfont.tga")):
            return p
    return None


def fit_h(im, h=TARGET_H):
    return im.resize((max(1, round(im.width * h / im.height)), h), Image.LANCZOS)


def bbox(im):
    bb = im.split()[3].getbbox()
    return im.crop(bb) if bb else im


def align_ink(im, target=INK_H):
    """把字身（亮度 >128 的白字核心）缩到 target 高，再上下留白到 TARGET_H。

    现有菜单标签（start.png 等）就是白字墨迹 23px + 描边，30px 画布；
    新标签对齐到这个墨迹高度，显示出来才会和主菜单四项同字号。
    """
    lum = im.convert("L").point(lambda v: 255 if v > 128 else 0)
    bb = lum.getbbox()
    if not bb:
        return im
    k = float(target) / (bb[3] - bb[1])
    im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
    out = Image.new("RGBA", (im.width, TARGET_H), (0, 0, 0, 0))
    out.alpha_composite(im, (0, max(0, (TARGET_H - im.height) // 2)))
    return out


def render_cn(text, sub_render):
    return align_ink(bbox(sub_render.render_line(text)))


def render_latin(text):
    font = ImageFont.truetype(LATIN_FONT, LATIN_SIZE)
    canvas = Image.new("RGBA", (len(text) * 40 + 40, LATIN_SIZE * 2), (0, 0, 0, 0))
    ImageDraw.Draw(canvas).text((10, 10), text, (255, 255, 255, 255), font,
                                stroke_width=STROKE, stroke_fill=(0, 0, 0, 255))
    return align_ink(bbox(canvas))


def tint(im, color):
    r, g, b = color
    out = im.copy()
    src = im.load()
    dst = out.load()
    for y in range(im.height):
        for x in range(im.width):
            pr, pg, pb, pa = src[x, y]
            dst[x, y] = (pr * r // 255, pg * g // 255, pb * b // 255, pa)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="只检查依赖，不写文件")
    args = ap.parse_args()

    assets = runtime_assets()
    if not assets:
        print("找不到补丁字模：program/build_env/assets/subfont.tga 不存在，先跑一次程序或 run_dev.py")
        return 1
    sys.path.insert(0, SRC)
    import sub_render  # noqa: E402

    sub_render.ASSETS = assets
    sub_render._ATLASES = None
    sub_render._CHARMAP = None
    if sub_render.atlas_coverage() < 100:
        print("补丁字模没加载起来（覆盖率 %d）" % sub_render.atlas_coverage())
        return 1
    if not os.path.isfile(LATIN_FONT):
        print("缺字体：", LATIN_FONT)
        return 1
    print("字模 %d 字，来源 %s" % (sub_render.atlas_coverage(), assets))
    if args.check:
        return 0

    os.makedirs(OUT, exist_ok=True)
    for name, (kind, text) in ITEMS.items():
        img = render_cn(text, sub_render) if kind == "cn" else render_latin(text)
        img.save(os.path.join(OUT, name + ".png"))
        tint(img, GOLD).save(os.path.join(OUT, name + "_on.png"))
        print("  %-6s %-14s %s" % (name, text, img.size))
    print("已写入", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
