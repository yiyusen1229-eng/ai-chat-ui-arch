# -*- coding: utf-8 -*-
"TtsApi 的 mixin：从 main.py 拆出，方法体未改动。"

import re
import time

import applog
import audio_gain
import tts_client


class TtsApi:
    """见 main.Handler；从 main 注入运行时全局。"""

    def _voice_state(self):
        """GET /api/voice/state：当前实际加载的权重与角色（排查串音用）"""
        try:
            import tts_client
            st = tts_client.state()
            try:
                import tts_prefetch
                st["prefetch"] = tts_prefetch.stats()   # 预合成最近做了什么
            except Exception:
                pass
            return self._json({"ok": True, **st})
        except Exception as e:
            return self._json({"ok": False, "error": str(e)}, 500)

    def _send_wav(self, data, key=""):
        """发一段 wav（统一响度归一化 + 缓存 key 头）。"""
        gain = {}
        try:
            data, gain = audio_gain.apply(data)
        except Exception as e:
            applog.log("响度归一化失败（照原样播）：%s" % e, "WARN")
        self.send_response(200)
        self.send_header("Content-Type", "audio/wav")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if key:
            self.send_header("X-TTS-Cache-Key", key)
        self.send_header("X-Voice-Gain-DB", "%.2f" % (gain.get("gain_db") or 0.0))
        if gain.get("lufs") is not None:
            self.send_header("X-Voice-Lufs", "%.1f" % gain["lufs"])
        self.end_headers()
        self.wfile.write(data)

    def _tts(self):
        from main import (NO_MODELS, log, qs, translate_ja)
        """合成语音，返回 wav

        参数（正式名 / 兼容旧名）：
            text      / t       要念的文字
            lang                 zh | ja
            emotion   / emo      情绪标签，影响语气
            speak_ja  / sp       日文原文；给了就直接念它（不再过翻译）
        """
        from urllib.parse import urlparse, parse_qs
        try:
            q = parse_qs(urlparse(self.path).query)
            text = qs(q, ("text", "t")).strip()
            lang = qs(q, ("lang",), "zh").strip() or "zh"
            emotion = qs(q, ("emotion", "emo"), "neutral").strip() or "neutral"
            # 只按缓存 key 取：前端把「这句当初合成用的 key」存进存档，重放到
            # 重开程序后也能一次命中（不用再靠 emotion/参数猜；旧音频不会被误念）
            _key = qs(q, ("key", "k")).strip()
            if _key:
                _kp = tts_client.cache_path_for_key(_key)
                if not _kp:
                    return self._json({"error": "cache miss"}, 404)
                try:
                    with open(_kp, "rb") as _f:
                        _data = _f.read()
                except Exception as e:
                    return self._json({"error": str(e)}, 500)
                return self._send_wav(_data, _key)
            # 成人场面：标签不是 H 就按 H 念。
            # 前端传了 hscene 就以它为准（重放旧句时带 1）；没传就用后端记住的当前场面
            # —— 多角色台词不会自带 H 标签，以前只有重放会强制，导致
            # 「实时平常语气、回想才是 H 语气」。
            _hs_raw = (qs(q, ("hscene", "hs")) or "").strip().lower()
            try:
                import hscene as _hsc
            except Exception:
                _hsc = None
            if _hs_raw:
                _hs_on = _hs_raw in ("1", "true", "yes", "on")
                if _hs_on and emotion != "H":
                    applog.log("按请求的场面标记用 H 参考（原标签 %r）" % (emotion,), "TTS")
                    emotion = "H"
                elif not _hs_on and emotion == "H":
                    # 2026-11-24：这一行自己的记录是"非 H"，就算标签是 H 也不能用 H 参考
                    # （模型偶尔把普通台词标成 H；重放老句也会带旧标签）。
                    applog.log("按请求的场面标记（0）把 H 改成 calm", "TTS")
                    emotion = "calm"
            elif _hsc is not None:
                # effective_emotion 已经双向纠偏：
                #   场面=是 且标签不是 H → H；
                #   场面≠是 且标签是 H → calm；
                #   场面=是 且标签=H → 保持 H。
                # 2026-11-24 修：以前这里多写了一个 `elif emotion == "H": 降 calm`，
                # 而它在"场面=是、标签=H"时也会命中（此时 _eff == emotion），
                # 导致实时播放的 H 台词全被降成 calm —— 用户报「该 H 的时候不 H」。
                _eff = _hsc.effective_emotion(emotion)
                if _eff != emotion:
                    applog.log("按当前场面纠正情绪：%r → %r" % (emotion, _eff), "TTS")
                    emotion = _eff
                elif emotion == "H":
                    applog.log("在行为场面，H 参考保持不变", "TTS")
            speak_ja = qs(q, ("speak_ja", "sp")).strip()
            # 防御：speak_ja 里一个假名都没有，说明调用方把**中文字幕**当成日语原文传了
            # （多角色刚上线时历史里存的就是中文字幕）。当成"没给"，按中文念，
            # 否则下面会因为 speak_ja 强制 lang=ja，中文被日语模型念成呓语。
            if speak_ja and not re.search(r"[\u3040-\u30ff]", speak_ja):
                applog.log("TTS：speak_ja 里没有假名（多半是字幕当日语传了），按中文念", "WARN")
                speak_ja = ""
            # 多角色：这句是谁说的就用谁的权重/参考音频（不传 = 当前激活角色）
            speak_char = qs(q, ("char", "speaker", "who")).strip()
            if not text:
                return self._json({"error": "empty"}, 400)
            speak_text = text
            t_t0 = time.time()
            if speak_ja:
                speak_text = speak_ja
                lang = "ja"
                # 「〜」(U+301C) 会让 GPT-SoVITS 返回空音频：先换成同形的全角「～」，
                # 否则这句直接 500、回放里就是「这句没声音」（2026-12-04 排查）。
                speak_text = tts_client.sanitize_ja(speak_text)
                # 不等模型加载、不等合成锁：先查缓存（重放/重开程序最常见的就是命中）。
                # 以前缓存检查在合成锁里面 —— 只要有一句在合成（动辄 10 秒），
                # 其它已经缓存好的句子也只能排队等，表现就是“点哪句都要等”。
                try:
                    _probe = tts_client.probe_cache(speak_text, lang, emotion)
                except Exception:
                    _probe = b""
                if _probe:
                    return self._send_wav(_probe, tts_client.last_cache_key())
            if NO_MODELS:
                return self._json({"error": "安全模式: 未加载语音模型"}, 503)
            if not tts_client.ready_for(speak_char):
                # 共享进程和这个角色的常驻进程都还没就绪
                if speak_ja:
                    # 剧本回放路径：常驻进程（池）可能正在后台加载。别在这一句上等
                    # 30~60 秒，否则前端超时、整段没声音 —— 先只显示文字，下一句通常就好了。
                    applog.log("语音进程加载中：%s 这句先只显示文字"
                               % (speak_char or "当前角色"), "TTS")
                    return self._json({"error": "语音加载中"}, 503)
                if not tts_client.start():
                    # 聊天路径：还是等共享进程加载（第一句慢，但能出声）
                    applog.log("语音未就绪: %s" % tts_client.status(), "WARN")
                    return self._json({"error": "语音未就绪"}, 503)
            if not speak_ja and lang == "ja":
                ja = translate_ja(text)
                if ja:
                    speak_text = ja
                    log("日文配音: %s" % ja)
                else:
                    lang = "zh"          # 翻译失败就退回中文
            if lang == "ja":
                speak_text = tts_client.normalize_ja_names(speak_text)
                speak_text = tts_client.sanitize_ja(speak_text)
            applog.log("TTS 准备: lang=%s emo=%s 角色=%s 文本=%s (翻译耗时 %.1fs)"
                       % (lang, emotion, speak_char or "(当前)", speak_text[:24], time.time() - t_t0), "TTS")
            t_s0 = time.time()
            data = tts_client.synthesize(speak_text, lang, emo=emotion, char=speak_char)
            applog.log("TTS 合成: %s 字节, 耗时 %.1fs"
                       % (len(data or b""), time.time() - t_s0), "TTS")
            if not data:
                return self._json({"error": tts_client.status()}, 500)
            # 响度归一化 + 缓存 key 头都在 _send_wav 里；缓存里的 wav 一个字节不改，
            # 增益另外记在 .gain.json 侧车里。
            try:
                _ck = tts_client.last_cache_key()
            except Exception:
                _ck = ""
            return self._send_wav(data, _ck)
        except Exception as e:
            return self._json({"error": str(e)}, 500)
