# -*- coding: utf-8 -*-
"""特别模式子菜单用图：生成「电子小说 / Voice Drama / 返回」三个按钮的文字贴图。

标题菜单的按钮文字是**贴图**（assets/menu/*.png：白字 + 深色描边，悬停金色），
新加的三个按钮要和原有四项完全同款，所以也走同一套：白/金两张、透明底、
高度统一 30px（CSS 里按 21.5px 显示）。

字从哪来：**优先从解包素材里裁**（推荐）
    特别模式（WA2 Special Contents）的菜单字在 `T0100.tga`（800x1040）：
    两列 = 常态（左，白字）/ 悬停（右，金字），每行一条菜单项；
    汉化补丁把这张图整体换成了中文，行号（按 alpha 切的行带）对应：
        1 = 电子小说   2 = Voice Drama   22 = 返回
    （0 Mini AfterStory / 3 追加剧情 / 21 系统设置 / 23 结束游戏）
    解包位置是本机的 `other/dev/game_pak/gh/gcn_unpack/T0100.tga`（gcn.pak 解出来的）；
    别的机器上用环境变量 `WA2_T0100` 指过去，找不到就退回下面的烘字方案。

烘字兜底（找不到 T0100 时）：
    中文 —— 补丁字模 subfont.tga（和游戏里中文同一个字体），缺字回退微软雅黑；
    Voice Drama —— Times New Roman Bold Italic（原版菜单就是这套衬线拉丁）。

用法：
    python tools/make_menu_assets.py            # 生成全部（自动选源）
    python tools/make_menu_assets.py --check    # 只报告会用哪个源，不写文件
"""
import argparse
import os
import sys

from PIL import Image, ImageDraw, ImageFont

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO = os.path.dirname(BASE)
SRC = os.path.join(BASE, "src")
OUT = os.path.join(BASE, "res", "assets", "menu")

TARGET_H = 30            # 和现有 assets/menu/*.png 同高（CSS 再缩到 21.5px 显示）
INK_H = 23               # 字身墨迹高度：现有 start.png 就是 23（量过），新标签按它对齐
GOLD = (254, 238, 144)   # 悬停金色（烘字兜底用；从 T0100 裁时直接用右列原色）
LATIN_FONT = r"C:/Windows/Fonts/timesbi.ttf"   # Times New Roman Bold Italic
LATIN_SIZE = 30
STROKE = 2

# 名字 -> T0100 行号 / 烘字兜底的文字
# 行号是「按 alpha 切出来的行带」下标（那条两行的条目会合并成一个带，所以别按目测数）
ITEMS = {
    "novel": {"row": 1,  "kind": "cn",    "text": "电子小说"},
    "voice": {"row": 2,  "kind": "latin", "text": "Voice Drama"},
    "back":  {"row": 22, "kind": "cn",    "text": "返回"},
}

T0100_CANDIDATES = [
    os.environ.get("WA2_T0100", ""),
    os.path.join(REPO, "other", "dev", "game_pak", "gh", "gcn_unpack", "T0100.tga"),
]


# ---------------------------------------------------------------- 从 T0100 裁
def find_t0100():
    for p in T0100_CANDIDATES:
        if p and os.path.isfile(p):
            return p
    return None


def t0100_rows(im):
    """按 alpha 找每一条菜单文字的行带（行距约 40px，共 25 条）。"""
    a = im.split()[3]
    rows = []
    inrow = False
    for y in range(im.height):
        has = any(a.getpixel((x, y)) > 8 for x in range(0, im.width, 2))
        if has and not inrow:
            start = y
            inrow = True
        elif not has and inrow:
            rows.append((start, y - 1))
            inrow = False
    if inrow:
        rows.append((start, im.height - 1))
    return rows


def t0100_crop(im, rows, row, hover):
    """取第 row 条：常态取左半（白字），悬停取右半（金字）。"""
    y0, y1 = rows[row]
    x0, x1 = (im.width // 2, im.width) if hover else (0, im.width // 2)
    band = im.crop((x0, y0, x1, y1 + 1))
    bb = band.split()[3].getbbox()
    return band.crop(bb) if bb else band


def align_ink(im, target=INK_H):
    """把字身（亮度 >128 的白/金色核心）缩到 target 高，再上下留白到 TARGET_H。"""
    lum = im.convert("L").point(lambda v: 255 if v > 128 else 0)
    bb = lum.getbbox()
    if not bb:
        return im
    k = float(target) / (bb[3] - bb[1])
    im = im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)
    out = Image.new("RGBA", (im.width, TARGET_H), (0, 0, 0, 0))
    out.alpha_composite(im, (0, max(0, (TARGET_H - im.height) // 2)))
    return out


# ---------------------------------------------------------------- 烘字兜底
def runtime_assets():
    """补丁字模所在的运行时素材目录（dev 是 build_env/assets；打包版在 _internal/assets）。"""
    for p in (os.path.join(BASE, "build_env", "assets"), os.path.join(SRC, "assets")):
        if os.path.isfile(os.path.join(p, "subfont.tga")):
            return p
    return None


def bbox(im):
    bb = im.split()[3].getbbox()
    return im.crop(bb) if bb else im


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


def same_size(off, on):
    """常态/悬停两张对齐到同一尺寸（悬停时按钮宽度不变，底框不会左右跳）。"""
    w = max(off.width, on.width)
    h = max(off.height, on.height)
    def pad(im):
        out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
        out.alpha_composite(im, ((w - im.width) // 2, (h - im.height) // 2))
        return out
    return pad(off), pad(on)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--check", action="store_true", help="只检查依赖/选源，不写文件")
    ap.add_argument("--bake", action="store_true", help="强制用字模烘，不读 T0100")
    args = ap.parse_args()

    t0100 = None if args.bake else find_t0100()
    if t0100:
        print("字来源：解包图集", t0100)
        im = Image.open(t0100).convert("RGBA")
        rows = t0100_rows(im)
        print("  尺寸", im.size, "找到", len(rows), "条菜单行")
        for name, cfg in ITEMS.items():
            print("  %-6s row %-2d %-12s" % (name, cfg["row"], cfg["text"]))
        if args.check:
            return 0
        os.makedirs(OUT, exist_ok=True)
        for name, cfg in ITEMS.items():
            off = align_ink(t0100_crop(im, rows, cfg["row"], False))
            on = align_ink(t0100_crop(im, rows, cfg["row"], True))
            off, on = same_size(off, on)
            off.save(os.path.join(OUT, name + ".png"))
            on.save(os.path.join(OUT, name + "_on.png"))
            print("  %-6s %s / %s" % (name, off.size, on.size))
        print("已写入", OUT)
        return 0

    # ---- 兜底：用补丁字模烘 ----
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
    print("字来源：字模烘字（没找到 T0100；%d 字，%s）" % (sub_render.atlas_coverage(), assets))
    if args.check:
        return 0

    os.makedirs(OUT, exist_ok=True)
    for name, cfg in ITEMS.items():
        img = render_cn(cfg["text"], sub_render) if cfg["kind"] == "cn" else render_latin(cfg["text"])
        img.save(os.path.join(OUT, name + ".png"))
        tint(img, GOLD).save(os.path.join(OUT, name + "_on.png"))
        print("  %-6s %-14s %s" % (name, cfg["text"], img.size))
    print("已写入", OUT)
    return 0


if __name__ == "__main__":
    sys.exit(main())
