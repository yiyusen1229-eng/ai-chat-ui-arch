# -*- coding: utf-8 -*-
"""P0：导入剧本（固定式隐藏存档）的接口。

    GET /api/story/list          已导入的剧本列表
    GET /api/story/load?id=…     取一部剧本的 messages（前端交给剧情重演引擎从头放）

剧本本身由 `tools/story_works.py` 从本机解包目录转成 `<data>/story/<id>.json`（本机数据，不入库）。
"""
import urllib.parse

import story_play


class StoryApi:
    def _story_list(self):
        try:
            return self._json({"ok": True, "items": story_play.list_stories()})
        except Exception as e:
            return self._json({"ok": False, "error": "%s: %s" % (type(e).__name__, e)})

    def _story_load(self):
        q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        sid = (q.get("id") or [""])[0]
        try:
            return self._json(story_play.load_story(sid))
        except Exception as e:
            return self._json({"ok": False, "error": "%s: %s" % (type(e).__name__, e)})
