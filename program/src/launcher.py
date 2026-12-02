# -*- coding: utf-8 -*-
"""打包版启动器：**优先从磁盘上的 program/src 加载代码**，没有才用冻结在 exe 里的那份。

这是「给 exe 一个能打补丁的接口」的地基：
    PyInstaller 冻结后，程序模块都在 PYZ 里，磁盘上改 .py 一点用都没有 ——
    所以补丁（other/docs/patches/*.patch 那种 git diff）打不进 exe。
这里把入口换成 launcher：启动时如果 <exe 目录>/program/src 存在，就装一个
meta_path finder，让 `import api_update` 这种一律先找磁盘上的源码（补丁改的就是它），
再把 program/src/main.py 当 __main__ 跑起来；找不到外部源码时退回冻结版 main。

依赖（webview / PIL / bottle …）照样用 PyInstaller 打进 _internal，
所以启动器只负责「换代码来源」，不影响打包体积和运行方式。
"""
import os
import sys


def _app_dir():
    """exe 所在目录（onedir 包）/ 脚本所在目录（开发时直接跑）"""
    if getattr(sys, "frozen", False):
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))


def _install_src_finder(src):
    """让 program/src 下的 .py 优先于 PYZ 里的冻结副本被 import。

    只接管「src 里真的有的模块」，第三方依赖（webview、PIL…）照旧走冻结版。
    """
    import importlib.abc
    import importlib.machinery
    import importlib.util

    src = os.path.abspath(src)

    class _SrcFinder(importlib.abc.MetaPathFinder, importlib.abc.Loader):
        def find_spec(self, fullname, path=None, target=None):
            if "." in fullname:                 # 应用代码都是顶层模块
                return None
            p = os.path.join(src, fullname + ".py")
            if not os.path.isfile(p):
                return None
            return importlib.util.spec_from_file_location(
                fullname, p, loader=importlib.machinery.SourceFileLoader(fullname, p))

    # 插到冻结导入器前面
    sys.meta_path.insert(0, _SrcFinder())
    if src not in sys.path:
        sys.path.insert(0, src)


def main():
    app = _app_dir()
    src = os.path.join(app, "program", "src")
    entry = os.path.join(src, "main.py")
    if os.path.isfile(entry):
        _install_src_finder(src)
        import runpy
        runpy.run_path(entry, run_name="__main__")
        return
    # 没有外部源码：用冻结版（和以前完全一样）
    import main as frozen_main
    frozen_main.main()


if __name__ == "__main__":
    main()
