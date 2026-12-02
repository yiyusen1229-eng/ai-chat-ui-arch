/* wt-replay.js —— 存档内剧情重演（galgame 式回放）
 *
 * 用户需求（2026-12-02）：
 *   · 在一个存档内回到之前的一个点，从那里开始**重演已经发生过的剧情**；
 *   · 点一下放一句（不是实时调模型），自动播放 = 自动往下翻，快进 = 快速翻；
 *   · 每一句都按存档里记的 CG / 服装 / 表情 / BGM 还原；
 *   · 语音模型一直工作，直到把「当前点 → 存档末尾」的语音都合成完。
 *
 * 语义（用户选定）：**纯回看**。只显示，不写 history、不自动存档；
 * 退出（Esc / 右键 / 再点 ▶ 重演入口）就回到原来的最新进度。
 * 入口：回想面板每行的「▶ 重演」（wt-backlog.js 生成）。
 *
 * 依赖：WA2.chat.renderLine（wt-chat 的 applyServerReply，带 replay 选项）、
 *       全局 setBg / setBgm / setSpriteByScene / showReply / stopReveal。
 * 挂载：WA2.replay
 */
(function () {
  var WA2 = window.WA2 = window.WA2 || {};
  var $ = (WA2.util && WA2.util.$) || function (id) { return document.getElementById(id); };

  /* 节奏参数：测试里可以改小（不要写死在调用处） */
  var C = {
    gapMs: 1000,       /* 自动播放：一句播完（语音+字+翻页都结束）后停 1 秒再切下一句 */
    ffMs: 70,          /* 快进：每句停留 */
    readCharMs: 500,   /* 没语音的句子：每个字的阅读时间（和 wt-play 同一口径） */
    readMinMs: 2000,
    readMaxMs: 30000,
    prefetch: true     /* 语音预热：按顺序把后面的句子合成进服务端缓存 */
  };

  var state = {
    active: false,
    idx: -1,            /* 当前显示到 history 的第几条 */
    auto: false,
    ff: false,
    timer: null,        /* 自动 / 快进的下一拍 */
    pending: null,      /* 当前这句「演完」的 Promise */
    pendingDone: true,
    voiceBusy: false,   /* 当前这句正在等语音：预热先让路，别抢 TTS 合成锁 */
    prefetching: false,
    buildId: 0,
    prefetched: {}
  };
  var snap = null;

  function lines() {
    var l = window.__history;
    if (l && l.length !== undefined) return l;
    try { if (typeof history !== "undefined" && history) return history; } catch (e) {}
    return [];
  }

  function toast(msg, ms) {
    try { if (window.__toast) window.__toast(msg, ms || 2200); } catch (e) {}
  }

  function isTyping() {
    try { return (typeof typing !== "undefined") ? !!typing : false; } catch (e) { return false; }
  }

  function cleanText(s) {
    return String(s || "").replace(/^[「『]|[」』]$/g, "").trim();
  }

  function hasKana(s) {
    try { return !!(WA2.util && WA2.util.hasKana && WA2.util.hasKana(s)); } catch (e) { return false; }
  }

  /* 这一句的日语原文（能配音才返回）：旧存档里 content 可能是中文，不能当日语念 */
  function jaOf(m) {
    var ja = cleanText(m && m.ja);
    if (!ja && hasKana(cleanText(m && m.content))) ja = cleanText(m.content);
    return (ja && hasKana(ja)) ? ja : "";
  }

  /* ---------- 快照 / 还原（只碰画面，不碰 history） ---------- */
  function snapshot() {
    var box = $("msgText"), plate = $("namePlate");
    snap = {
      msgHTML: box ? box.innerHTML : "",
      msgClass: box ? box.className : "",
      plateHTML: plate ? plate.innerHTML : "",
      plateVis: plate ? plate.style.visibility : "",
      bg: (document.body.dataset && document.body.dataset.bg) || "",
      hscene: (document.body.dataset && document.body.dataset.hscene) || "0",
      outfit: (WA2.state && WA2.state.outfit) || "",
      items: ((WA2.state && WA2.state.items) || []).slice(),
      collar: !!(WA2.state && WA2.state.collar),
      bgm: (WA2.audio && WA2.audio.current) || "",
      emo: window.__lastEmo || "",
      speakJa: window.__speakJa || "",
      nextScene: window.__nextScene || "",
      nextOutfit: window.__nextOutfit || "",
      lastAction: window.__lastAction || "",
      lastThinking: window.__lastThinking || ""
    };
  }

  function restore() {
    var s = snap;
    snap = null;
    if (!s) return;
    try { if (WA2.text && WA2.text.stopReveal) WA2.text.stopReveal(); else if (window.stopReveal) window.stopReveal(); } catch (e) {}
    try {
      var box = $("msgText");
      if (box) { box.innerHTML = s.msgHTML; box.className = s.msgClass; }
      var plate = $("namePlate");
      if (plate) { plate.innerHTML = s.plateHTML; plate.style.visibility = s.plateVis; }
    } catch (e) {}
    try { document.body.dataset.bg = s.bg; } catch (e) {}
    try { if (s.bg && window.setBg) window.setBg(s.bg); } catch (e) {}
    try { document.body.dataset.hscene = s.hscene; } catch (e) {}
    try {
      if (WA2.state) {
        WA2.state.outfit = s.outfit;
        WA2.state.items = (s.items || []).slice();
        WA2.state.collar = s.collar;
      }
    } catch (e) {}
    try {
      if (window.setSpriteByScene) {
        window.setSpriteByScene(s.bg || "classroom", (s.hscene === "1") ? "H" : (s.emo || "calm"), true, s.outfit);
      }
    } catch (e) {}
    try { if (s.bgm && window.setBgm) window.setBgm(s.bgm, 600); } catch (e) {}
    /* 全局量也回到「最新一句」的状态，否则退出后第一次存档 / 下一轮请求会带着回放的残留。
       写归 wt-chat（这些 window.__xxx 的归属在那边），这里只传快照。 */
    try {
      if (WA2.chat && WA2.chat.restorePendingState) WA2.chat.restorePendingState(s);
      /* 动作区按还原后的 __lastAction/__lastThinking 重画一次（不然还停在回放的最后一幕） */
      if (window.renderThinking) window.renderThinking();
    } catch (e) {}
  }

  /* ---------- 把一条历史消息变成「像后端回复」的数据 ---------- */
  function toD(m) {
    var ja = jaOf(m);
    return {
      reply: ja,
      reply_zh: String(m.zh || m.content || "").trim(),
      ja: ja,
      emotion: String(m.emo || "").trim(),
      speaker: m.narr ? "" : String(m.speaker || ""),
      cid: m.narr ? "" : String(m.cid || ""),
      line_type: m.narr ? "narr" : "her",
      /* 这一句当时的动作描写（存档里记了 act 才有；旧档没有就空着） */
      action_zh: String(m.act || m.action_zh || ""),
      bg: String(m.bg || ""),
      outfit: String(m.outfit || ""),
      bgm: String(m.bgm || "")
    };
  }

  /* 这一句该不该按「特殊场面」念：新存档逐句存了 hs(0/1)，旧存档只有 hscene=true 的标记 */
  function applyHsceneFlag(m) {
    try {
      if (m && m.hs === 0) document.body.dataset.hscene = "0";
      else if (m && (m.hs === 1 || m.hscene)) document.body.dataset.hscene = "1";
      /* 都没有：沿用上一句的状态（旧存档无法知道场面何时结束，只能这样） */
    } catch (e) {}
  }

  /* 玩家消息里用（）/() 包起来的动作句子：重演时显示到动作文本区，显示时去掉括号 */
  function playerActions(text) {
    var out = [];
    var s = String(text || "");
    var re = /[（(]([^）)]*)[）)]/g;
    var m;
    while ((m = re.exec(s))) {
      var inner = String(m[1] || "").trim();
      if (inner) out.push(inner);
    }
    return out;
  }

  /* 整条消息只有（动作描写）时（如「（我推开门）」）：当旁白式动作句**只显示在对话框**，
     去掉括号、不包「」、不显示名字牌，也不写进左上角动作区（用户 2026-12-02 要求）。 */
  function playerOnlyAction(text) {
    var s = String(text || "").trim();
    if (!/[（(【\[]/.test(s)) return false;
    var rest = s.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, "")
                .replace(/[\s，。！？…、；：,.!?;:～~—\-]/g, "");
    return rest === "";
  }

  /* 纯动作消息显示用：去掉成对括号，只留里面的动作文字 */
  function stripActionParens(text) {
    var s = String(text || "").replace(/[（(【\[]([^）)】\]]*)[）)】\]]/g, "$1");
    return s.replace(/\s+/g, " ").trim();
  }

  function showPlayerLine(m, instant) {
    var text = String(m.content || "").trim();
    try {
      var onlyAct = playerOnlyAction(text);
      /* 玩家的（动作描写）放到左上角动作文本区；显示时不带括号。
         纯动作消息例外：它只显示在对话框，动作区清空（不然同一句会出现两遍）。
         写演出量归 wt-chat（别在别处写 window.__xxx，会多出同名全局告警） */
      var acts = onlyAct ? [] : playerActions(text);
      try {
        if (WA2.chat && WA2.chat.setPendingAction) WA2.chat.setPendingAction(acts.join("　"), "");
      } catch (e) {}
      try { if (window.renderThinking) window.renderThinking({ noParen: true }); } catch (e) {}
      /* 纯动作消息：去括号后当旁白显示在对话框里，不显示「你」这个名字 */
      if (onlyAct) {
        var plate0 = $("namePlate");
        if (plate0) { plate0.textContent = ""; plate0.style.visibility = "hidden"; }
        var plain = stripActionParens(text);
        if (window.showReply) window.showReply(plain);
        else if ($("msgText")) $("msgText").textContent = plain;
        if (instant) {
          var stop0 = (WA2.text && WA2.text.stopReveal) || window.stopReveal;
          if (stop0) stop0();
          while (WA2.text && WA2.text.nextPage && WA2.text.nextPage()) { if (stop0) stop0(); }
        }
        return Promise.resolve(true);
      }
      /* 玩家的话也用和角色台词同一套格式：名字牌在左上角写「你」，台词用「」括起来 */
      var plate = $("namePlate");
      if (plate) {
        plate.style.visibility = "";
        if (window.gdiRenderName) window.gdiRenderName("你", plate);
        else plate.textContent = "你";
      }
      var shown = "「" + text.replace(/^[「『]+/, "").replace(/[」』]+$/, "") + "」";
      if (window.showReply) window.showReply(shown);
      else if ($("msgText")) $("msgText").textContent = shown;
      if (instant) {
        var stop = (WA2.text && WA2.text.stopReveal) || window.stopReveal;
        if (stop) stop();
        while (WA2.text && WA2.text.nextPage && WA2.text.nextPage()) { if (stop) stop(); }
      }
    } catch (e) {}
    return Promise.resolve(true);
  }

  function renderHistoryLine(m, opt) {
    var chat = WA2.chat || {};
    if (!chat.renderLine) return Promise.resolve(false);
    applyHsceneFlag(m);
    var p = chat.renderLine(toD(m), {
      replay: true,
      mute: !!(opt && opt.mute),
      instant: !!(opt && opt.instant)
    });
    return Promise.resolve(p);
  }

  /* ---------- 阅读时间 / 打字完成 ---------- */
  function waitRead(text) {
    var n = String(text || "").length;
    var ms = Math.min(C.readMaxMs, Math.max(C.readMinMs, Math.round(n * C.readCharMs)));
    return new Promise(function (res) {
      clearTimer();
      state.timer = setTimeout(function () { state.timer = null; res(true); }, ms);
    });
  }

  function waitTyping() {
    return new Promise(function (res) {
      var tries = 0;
      var t = setInterval(function () {
        if (!isTyping() || ++tries > 120) { clearInterval(t); res(true); }
      }, 50);
    });
  }

  /* 自动播放时把这一句剩下的页也翻完 */
  function turnPages() {
    return new Promise(function (res) {
      var guard = 0;
      (function loop() {
        var more = false;
        try { more = !!(WA2.text && WA2.text.nextPage && WA2.text.nextPage()); } catch (e) { more = false; }
        if (!more || ++guard > 20) return res(true);
        waitTyping().then(loop);
      })();
    });
  }

  function clearTimer() {
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  }

  /* ---------- 一跳 / 一句 ---------- */
  function finish() {
    if (!state.active) return;
    toast("重演结束", 1600);
    stop();
  }

  function schedule(ms) {
    clearTimer();
    if (!state.active) return;
    state.timer = setTimeout(function () {
      state.timer = null;
      if (!state.active) return;
      step(state.ff ? { instant: true, mute: true } : { instant: false, mute: false });
    }, (ms === undefined) ? C.gapMs : ms);
  }

  /* 自动播放：等这一句「真正播完」（语音结束→字打完→页翻完），再停 C.gapMs 才切下一句。
     以前是 pending 一 resolve 就转页/排下一拍，语音还没落字就跳，显得太快。 */
  function autoNext(i) {
    waitTyping().then(function () {
      if (!state.active || !state.auto || state.ff || state.idx !== i) return;
      turnPages().then(function () {
        if (state.active && state.auto && !state.ff && state.idx === i) schedule(C.gapMs);
      });
    });
  }

  function step(opt) {
    if (!state.active) return false;
    var list = lines();
    var i = state.idx + 1;
    if (i >= list.length) { finish(); return false; }
    state.idx = i;
    var m = list[i] || {};
    var p;
    if (m.role === "user") p = showPlayerLine(m, opt && opt.instant);
    else if (m.role === "assistant") p = renderHistoryLine(m, opt);
    else p = Promise.resolve(false);
    /* 这一句要出语音：预热先停手，免得它占着 TTS 合成锁、当前句反而卡在队列里等 */
    state.voiceBusy = !!(m && m.role === "assistant" && !(opt && opt.mute) && jaOf(m));
    state.pending = p;
    state.pendingDone = false;
    Promise.resolve(p).then(function () {
      state.voiceBusy = false;
      state.pendingDone = true;
      if (!state.active || state.idx !== i) return;
      if (state.ff) { schedule(C.ffMs); return; }
      if (state.auto) autoNext(i);
    });
    return true;
  }

  /* 点画面 / 空格：先结束打字，再翻页，最后才下一句（galgame 手感） */
  function advance() {
    if (!state.active) return false;
    if (state.ff) { setFF(false); return true; }
    if (state.auto) { setAuto(false); return true; }
    if (isTyping()) {
      try { (WA2.text && WA2.text.stopReveal) ? WA2.text.stopReveal() : window.stopReveal(); } catch (e) {}
      return true;
    }
    var paged = false;
    try { paged = !!(WA2.text && WA2.text.nextPage && WA2.text.nextPage()); } catch (e) {}
    if (paged) return true;
    try { if (WA2.voice && WA2.voice.stopSpeak) WA2.voice.stopSpeak(); } catch (e) {}
    return step({ instant: false, mute: false });
  }

  /* ---------- 自动 / 快进 ---------- */
  function paint() {
    try {
      var play = document.querySelector('#toolbar .tb[data-act="play"]');
      var ff = document.querySelector('#toolbar .tb[data-act="ff"]');
      if (play) play.classList.toggle("is-on", !!state.auto);
      if (ff) ff.classList.toggle("is-on", !!state.ff);
      document.body.classList.toggle("autoOn", !!state.auto);
      document.body.classList.toggle("ffOn", !!state.ff);
    } catch (e) {}
  }

  function setAuto(on) {
    if (!state.active) return false;
    if (on && state.ff) setFF(false);
    state.auto = !!on;
    clearTimer();
    paint();
    if (state.auto) {
      if (state.pendingDone) autoNext(state.idx);
      else Promise.resolve(state.pending).then(function () {
        if (state.active && state.auto && !state.ff) autoNext(state.idx);
      });
    }
    return state.auto;
  }

  function setFF(on) {
    if (!state.active) return false;
    if (on && state.auto) { state.auto = false; }
    state.ff = !!on;
    clearTimer();
    paint();
    if (state.ff) {
      /* 快进：当前这句的语音先掐掉，然后立即连翻 */
      try { if (WA2.voice && WA2.voice.stopSpeak) WA2.voice.stopSpeak(); } catch (e) {}
      try { if (WA2.text && WA2.text.stopReveal) WA2.text.stopReveal(); } catch (e) {}
      schedule(C.ffMs);
    }
    return state.ff;
  }

  /* ---------- 语音预热：按顺序把后面的句子合成进服务端缓存 ---------- */
  function voiceUrl(m, ja, hs) {
    var emo = String(m.emo || "").trim();
    if (!emo) { try { emo = window.emoOf ? String(window.emoOf(ja) || "") : ""; } catch (e) { emo = ""; } }
    var q = "text=" + encodeURIComponent(ja) + "&lang=ja" +
            "&emotion=" + encodeURIComponent(emo || "calm") +
            "&hscene=" + (hs ? "1" : "0") +
            "&speak_ja=" + encodeURIComponent(ja);
    var who = String(m.cid || m.speaker || "");
    if (who) q += "&char=" + encodeURIComponent(who);
    return "/api/tts?" + q;
  }

  /* 从第 from 句开始往后预热；**当前句与其之前的句子不预热**（那些由播放自己请求）。
     优先级：当前句正在等语音（voiceBusy）时先别发预热请求 ——
     否则预热占着服务端的合成锁，播到的那句要排在它后面，用户看到的就是「点了没声音」。 */
  function prefetchStart(from) {
    if (!C.prefetch) return;
    state.prefetched = {};
    state.prefetching = true;
    state.buildId++;
    var bid = state.buildId;
    var list0 = lines();
    /* 从开头顺序推出「第 from 句之前的场面标记」，后续按句推进 */
    var hs = (document.body.dataset && document.body.dataset.hscene === "1") ? 1 : 0;
    for (var _k = 0; _k <= from && _k < list0.length; _k++) {
      var _m = list0[_k] || {};
      if (_m.hs === 0) hs = 0;
      else if (_m.hs === 1 || _m.hscene) hs = 1;
    }
    (function walk(i, hsNow) {
      if (!state.prefetching || !state.active || bid !== state.buildId) return;
      var list = lines();
      if (i >= list.length) { state.prefetching = false; return; }
      /* 已经播过的不用预热 */
      if (i <= state.idx) { setTimeout(function () { walk(i + 1, hsNow); }, 0); return; }
      /* 当前句还在等语音：让路，过一会儿再看 */
      if (state.voiceBusy) { setTimeout(function () { walk(i, hsNow); }, 150); return; }
      var m = list[i] || {};
      if (m.hs === 0) hsNow = 0;
      else if (m.hs === 1 || m.hscene) hsNow = 1;
      var ja = (m.role === "assistant") ? jaOf(m) : "";
      if (!ja || state.prefetched[i]) { setTimeout(function () { walk(i + 1, hsNow); }, 0); return; }
      state.prefetched[i] = 1;
      var f = window.fetch || (typeof fetch !== "undefined" ? fetch : null);
      if (!f) { state.prefetching = false; return; }
      var url;
      try { url = voiceUrl(m, ja, hsNow); } catch (e) { url = ""; }
      var done = function () { setTimeout(function () { walk(i + 1, hsNow); }, 0); };
      try {
        var r = f(url);
        if (r && r.then) r.then(done, done);
        else done();
      } catch (e) { done(); }
    })(from + 1, hs);
  }

  /* ---------- 开始 / 结束 ---------- */
  function start(fromIdx) {
    if (state.active) return false;
    var list = lines();
    if (!list.length) { toast("还没有可以重演的剧情", 2200); return false; }
    var busy = false;
    try { busy = !!(WA2.chat && WA2.chat.isBusy && WA2.chat.isBusy()); } catch (e) {}
    if (busy) { toast("正在输出，等这一句出来再重演", 2400); return false; }
    var i = parseInt(fromIdx, 10);
    if (isNaN(i)) i = 0;
    i = Math.max(0, Math.min(i, list.length - 1));

    snapshot();
    state.active = true;
    state.idx = i - 1;
    state.auto = false;
    state.ff = false;
    state.pending = null;
    state.pendingDone = true;
    try { if (WA2.auto && WA2.auto.isOn && WA2.auto.isOn()) WA2.auto.stop(); } catch (e) {}
    try { WA2.perf && WA2.perf.begin("REPLAYING"); } catch (e) {}
    try { document.body.classList.add("replayOn"); } catch (e) {}
    try { if (window.toggleBacklog) window.toggleBacklog(false); } catch (e) {}
    paint();
    prefetchStart(i);
    /* 不再加额外提示条：自动/快进就是工具栏那两个既有按钮，画面点击本身就是「下一句」 */
    step({ instant: false, mute: false });
    return true;
  }

  function stop() {
    if (!state.active) return false;
    state.active = false;
    state.auto = false;
    state.ff = false;
    state.prefetching = false;
    state.voiceBusy = false;
    state.buildId++;
    clearTimer();
    state.pending = null;
    state.pendingDone = true;
    try { if (WA2.voice && WA2.voice.stopSpeak) WA2.voice.stopSpeak(); } catch (e) {}
    try { document.body.classList.remove("replayOn"); document.body.classList.remove("ffOn"); } catch (e) {}
    paint();
    try { WA2.perf && WA2.perf.end("REPLAYING"); } catch (e) {}
    restore();
    return true;
  }

  /* ---------- 事件：只在重演中接管（capture，早于 wt-nav / wt-auto） ---------- */
  function onDocClick(e) {
    if (!state.active) return;
    var t = e.target;
    var tb = (t && t.closest) ? t.closest("#toolbar .tb") : null;
    if (tb) {
      var a = tb.dataset ? tb.dataset.act : "";
      if (a === "play") { e.preventDefault(); e.stopImmediatePropagation(); setAuto(!state.auto); return; }
      if (a === "ff") { e.preventDefault(); e.stopImmediatePropagation(); setFF(!state.ff); return; }
      if (a === "rew") {
        e.preventDefault(); e.stopImmediatePropagation();
        stop();
        try { if (window.toggleBacklog) window.toggleBacklog(true); } catch (err) {}
        return;
      }
      if (a === "close") { e.preventDefault(); e.stopImmediatePropagation(); stop(); return; }
      return;   /* 其它工具栏按钮照常 */
    }
    if (t && t.closest && (t.closest("#inputBar") || t.closest("#menuBar") || t.closest(".choiceWrap"))) return;
    var gs = document.getElementById("gameScreen");
    if (gs && t && gs.contains(t)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      advance();
    }
  }

  function onDocKey(e) {
    if (!state.active) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); stop(); return; }
    if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.stopImmediatePropagation(); advance(); }
  }

  function onDocCtx(e) {
    if (!state.active) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    stop();
  }

  try {
    document.addEventListener("click", onDocClick, true);
    document.addEventListener("keydown", onDocKey, true);
    document.addEventListener("contextmenu", onDocCtx, true);
  } catch (e) {}

  var api = {
    start: start,
    stop: stop,
    advance: advance,
    next: advance,
    setAuto: setAuto,
    toggleAuto: function () { return setAuto(!state.auto); },
    setFF: setFF,
    toggleFF: function () { return setFF(!state.ff); },
    isActive: function () { return state.active; },
    index: function () { return state.idx; },
    count: function () { return lines().length; },
    state: function () {
      return { active: state.active, index: state.idx, count: lines().length,
               auto: state.auto, ff: state.ff };
    },
    config: C
  };
  WA2.replay = api;
  if (WA2.register) WA2.register("replay", api);
  window.__replay = api;
})();
