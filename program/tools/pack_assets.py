# -*- coding: utf-8 -*-
"""便携包的角色数据拷贝：排除存档/缓存，以及**本地私有素材**（不进公开包）。

被 `build_portable.py` 调用；单独拆出来是为了能自测（`test_pack_assets.py`）。
用户 2026-11-26 要求：本地私有立绘单独放项目外，打包也不能带上。

排除规则（三重保险）：
  1. 不跟 junction / 符号链接（私有素材可能是挂回数据结构里的）；
  2. 目录/文件名以下划线开头的一律跳过（`_clothes`、`layers`、`_base_rgb.*` 等）；
  3. `pack_exclude.txt`（数据根里的本地文件，不入库）里列的角色立绘套装名 —— 即使被复制进来也不打包。
"""
import os
import shutil

# 存档 / 缓存 / 图层目录不进包
SKIP_DIRS = {"sessions", "cache", "logs", "text_cache", "__pycache__",
             "_clothes", "layers"}
# 测试时新建的占位角色
SKIP_CHARS = {"新角色"}
EXCLUDE_FILE = "pack_exclude.txt"


def _is_under_score(name):
    return name.startswith("_")


def _is_link(path):
    try:
        return os.path.islink(path) or os.path.isjunction(path)
    except Exception:
        return False


def load_skip(program_dir):
    """读本地排除清单：<数据根>/pack_exclude.txt（每行一个套装名，# 开头是注释）。"""
    out = set()
    for p in (os.path.join(program_dir, EXCLUDE_FILE),
              os.path.join(program_dir, "build_env", EXCLUDE_FILE)):
        if not os.path.isfile(p):
            continue
        try:
            with open(p, encoding="utf-8-sig") as f:
                for line in f:
                    s = line.strip()
                    if s and not s.startswith("#"):
                        out.add(s)
        except Exception:
            pass
    return out


def copy_characters(src, dst, extra_skip=None):
    """把角色文件夹拷进包里；跳过存档/缓存/私有素材，不跟 junction/符号链接。

    extra_skip：额外的套装目录名集合（默认从 pack_exclude.txt 读，并加上下划线规则）。
    """
    skip_names = set(extra_skip or ())
    drop = set(SKIP_DIRS) | set(SKIP_CHARS)

    def skip_this(name, path=""):
        if name in drop or _is_under_score(name):
            return True
        if skip_names and (name in skip_names or any(name.startswith(s) for s in skip_names)):
            return True
        return bool(path) and _is_link(path)

    for dp, dns, fns in os.walk(src):
        dns[:] = [d for d in dns if not skip_this(d, os.path.join(dp, d))]
        rel = os.path.relpath(dp, src)
        target = dst if rel == "." else os.path.join(dst, rel)
        os.makedirs(target, exist_ok=True)
        for f in fns:
            if f.endswith((".log", ".tmp")) or skip_this(f):
                continue
            shutil.copy2(os.path.join(dp, f), os.path.join(target, f))
