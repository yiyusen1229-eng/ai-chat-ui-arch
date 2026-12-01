# -*- coding: utf-8 -*-
"""便携包的角色数据拷贝：排除存档/缓存，以及**本地私有素材**（不进公开包）。

被 `build_portable.py` 调用；单独拆出来是为了能自测（`test_pack_assets.py`）。
用户 2026-11-26 要求：本地私有立绘单独放项目外，打包也不能带上。
用户 2026-12-01 反馈：**群友提醒 API key 被打包进去了** —— 见下方「脱敏」。

排除规则（四重保险）：
  1. 不跟 junction / 符号链接（私有素材可能是挂回数据结构里的）；
  2. 目录/文件名以下划线开头的一律跳过（`_clothes`、`layers`、`_base_rgb.*` 等）；
  3. `pack_exclude.txt`（数据根里的本地文件，不入库）里列的角色立绘套装名；
  4. **备份文件**（`*.bak`、`*.bak-*`、`*.damaged-*` 等）不进包 —— 里面常带旧 key。

脱敏（2026-12-01）：
  `sanitize_tree(root)` 把包里的密钥字段清空、记忆书的关系摘要抹掉；
  `scan_tree(root)` / `scan_zip(zip)` 扫「像密钥」的字符串，打包脚本发现就中止。
"""
import json
import os
import re
import shutil
import zipfile

# 存档 / 缓存 / 图层目录不进包
SKIP_DIRS = {"sessions", "cache", "logs", "text_cache", "__pycache__",
             "_clothes", "layers"}
# 测试时新建的占位角色
SKIP_CHARS = {"新角色"}
EXCLUDE_FILE = "pack_exclude.txt"

# 密钥字段名（不区分大小写、逐层递归）
SECRET_KEYS = {"api_key", "apikey", "key", "token", "access_token",
               "secret", "secret_key", "password"}

# 「像密钥」的字符串：OpenCode 的 oc_sk_…、DeepSeek 的 sk-…、Bearer token
SECRET_PATTERNS = (
    ("opencode", re.compile(r"oc_sk_[A-Za-z0-9_\-]{10,}")),
    ("deepseek", re.compile(r"\bsk-[A-Za-z0-9_\-]{16,}")),
    ("bearer", re.compile(r"Bearer\s+[A-Za-z0-9_\-\.=]{16,}")),
)


def _is_under_score(name):
    return name.startswith("_")


def _is_link(path):
    try:
        return os.path.islink(path) or os.path.isjunction(path)
    except Exception:
        return False


def _is_backup(name):
    """备份/损坏文件：.bak / .bak-20261105 / .cloud.bak / .damaged-日期 等。"""
    n = str(name or "").lower()
    return (".bak" in n or ".damaged" in n or ".old" in n or ".orig" in n
            or n.endswith((".tmp", ".log")))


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
    """把角色文件夹拷进包里；跳过存档/缓存/私有素材/备份，不跟 junction。"""
    skip_names = set(extra_skip or ())
    drop = set(SKIP_DIRS) | set(SKIP_CHARS)

    def skip_this(name, path=""):
        if name in drop or _is_under_score(name) or _is_backup(name):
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
            if skip_this(f):
                continue
            shutil.copy2(os.path.join(dp, f), os.path.join(target, f))


# ------------------------------------------------------------------ 脱敏
def _blank_secrets(obj):
    """递归把密钥字段清空（返回是否有改动）。"""
    changed = False
    if isinstance(obj, dict):
        for k, v in list(obj.items()):
            if isinstance(k, str) and k.lower() in SECRET_KEYS and isinstance(v, str) and v:
                obj[k] = ""
                changed = True
            elif isinstance(v, (dict, list)):
                changed = _blank_secrets(v) or changed
    elif isinstance(obj, list):
        for v in obj:
            changed = _blank_secrets(v) or changed
    return changed


def _sanitize_json_file(path):
    """清空一个 JSON 里的密钥字段；返回是否改动。坏文件不动。"""
    try:
        with open(path, encoding="utf-8-sig") as f:
            d = json.load(f)
    except Exception:
        return False
    if not _blank_secrets(d):
        return False
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=1)
        os.replace(tmp, path)
    except Exception:
        return False
    return True


def _sanitize_standing(path):
    """记忆书 standing.json：只抹**关系摘要**（私人进度），保留 fixed 固定设定。"""
    try:
        with open(path, encoding="utf-8-sig") as f:
            d = json.load(f)
    except Exception:
        return False
    if not isinstance(d, dict):
        return False
    if not (d.get("relation_summary") or d.get("source_msgs") or d.get("stage")):
        return False
    d["relation_summary"] = ""
    d["source_msgs"] = 0
    d["stage"] = 1
    try:
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(d, f, ensure_ascii=False, indent=1)
        os.replace(tmp, path)
    except Exception:
        return False
    return True


def sanitize_tree(root):
    """打包产物脱敏：清掉所有密钥字段 + 记忆书关系摘要。返回改动文件列表。"""
    touched = []
    for dp, _dns, fns in os.walk(root):
        for f in fns:
            p = os.path.join(dp, f)
            low = f.lower()
            if low in ("model.json", "director.json", "config.json"):
                if _sanitize_json_file(p):
                    touched.append(os.path.relpath(p, root))
            elif low == "standing.json" and os.path.basename(dp) == "memory":
                if _sanitize_standing(p):
                    touched.append(os.path.relpath(p, root))
    return touched


# ------------------------------------------------------------------ 扫描
def scan_text(text):
    """在一段文本里找「像密钥」的字符串；返回命中的类型列表。"""
    hits = []
    for kind, pat in SECRET_PATTERNS:
        if pat.search(text or ""):
            hits.append(kind)
    return hits


def scan_tree(root, max_bytes=8 * 1024 * 1024):
    """扫描目录里的文件；返回 [(相对路径, 类型…)]。跳过二进制/超大文件。"""
    bad = []
    for dp, _dns, fns in os.walk(root):
        for f in fns:
            p = os.path.join(dp, f)
            try:
                if os.path.getsize(p) > max_bytes:
                    continue
                with open(p, "rb") as fh:
                    head = fh.read(4096)
                if b"\x00" in head:          # 二进制
                    continue
                text = open(p, encoding="utf-8", errors="ignore").read()
            except Exception:
                continue
            hits = scan_text(text)
            if hits:
                bad.append((os.path.relpath(p, root), ",".join(sorted(set(hits)))))
    return bad


def scan_zip(path, max_bytes=8 * 1024 * 1024):
    """扫描 zip 内文本条目；返回 [(条目名, 类型…)]。"""
    bad = []
    try:
        z = zipfile.ZipFile(path)
    except Exception:
        return bad
    with z:
        for info in z.infolist():
            if info.file_size > max_bytes:
                continue
            try:
                data = z.read(info)
                if b"\x00" in data[:4096]:
                    continue
                text = data.decode("utf-8", "ignore")
            except Exception:
                continue
            hits = scan_text(text)
            if hits:
                bad.append((info.filename, ",".join(sorted(set(hits)))))
    return bad
