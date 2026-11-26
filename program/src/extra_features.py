# -*- coding: utf-8 -*-
"""可选「本地扩展包」加载器。

公开仓库里不含某些本地扩展模块（本地生图/图层合成等），这些模块放在项目**外面**的
一个本地目录里（可用环境变量 `WA2_EXTRA_DIR` 指定；开发者本机默认同级 `WA2-H-私密`）。调用方：

    import extra_features
    ext = extra_features.load("portrait_ext")    # 没有扩展包时返回 None
    if ext is not None:
        r = ext.apply_portrait(ctx)

为什么这样拆：
  · 只有本机才会加载到扩展，公开仓库 clone 下来也能正常跑（对应功能自动降级）；
  · 扩展目录在仓库外 → 不会被 git 跟踪、不会被推远端、也不会进便携包。
"""
import os
import sys

_HERE = os.path.dirname(os.path.abspath(__file__))
# 本文件可能在 `src/` 或同步后的 `build_env/`（都在 <仓库>/program/ 下一层），
# 扩展包默认放在**仓库同级**目录：`WA2-Kazusa-Bot` 与 `WA2-H-私密` 并排。
_ROOT = os.path.dirname(os.path.dirname(_HERE))          # 仓库根
_DEFAULT_DIR = os.path.join(os.path.dirname(_ROOT), "WA2-H-私密")


def dir_():
    """扩展包根目录；没有返回 ""。"""
    env = (os.environ.get("WA2_EXTRA_DIR") or "").strip()
    if env:
        return env if os.path.isdir(env) else ""
    if os.path.isdir(_DEFAULT_DIR):
        return _DEFAULT_DIR
    return ""


def available():
    return bool(dir_())


def load(name):
    """从扩展包的 src/ 导入模块；没有扩展包 / 导入失败都返回 None（调用方走降级路径）。"""
    d = dir_()
    if not d or not name:
        return None
    src = os.path.join(d, "src")
    if os.path.isdir(src) and src not in sys.path:
        sys.path.insert(0, src)
    try:
        return __import__(name)
    except Exception:
        return None
