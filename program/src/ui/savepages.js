/* 存档槽分页：10 页 × 10 槽 = 100 个槽位
 *
 * 布局只有一套：10 个 .saveSlot 元素位置固定，翻页只改每个槽绑定的
 * 编号（data-slot）和状态（empty / filled），不新建不移动任何元素。
 *
 * 编号沿用原版：第 N 页 = (N-1)*10+1 .. N*10
 *   第 1 页 1~10，第 7 页 61~70（和游戏截图一致）
 */
(function () {
  var PER = 10;      // 每页槽数
  var PAGES = 10;    // 总页数

  var state = {};    // "61" -> {slot, saved_at, count}
  /* 列表有没有真正拉回来过。没拉回来时 state 是空的，
     这时候点槽位会把「已有存档」当成空槽直接写掉（不弹覆盖确认）——必须挡住。 */
  var listReady = false;

  function slotEls() {
    return Array.prototype.slice.call(
      document.querySelectorAll("#saveScreen .saveSlot"));
  }

  /* 编号字形：0~9 取自 sys_00019（见 tools/make_slot_digits.py）
     1~9 补零成 01~09；100 是三位 */
  function numHTML(idx) {
    var s = idx < 10 ? "0" + idx : String(idx);
    var h = "";
    for (var i = 0; i < s.length; i++) {
      h += '<img src="assets/ui/save/d' + s.charAt(i) + '.png" alt="">';
    }
    return h;
  }

  /* 三位数（100）右对齐：末两位留在两位数的位置，多出来的位往左排
     ——原版第 10 页 100 的 "00" 与 99 的两位数字同列，"1" 在前面一格 */
  var NUM_CELL = 7.786;    // 单格宽，和 save-screen.css 里 .num img 的宽度一致

  /* 时间戳："2026-11-01 03:12:16" → "2026 11/01 03:12"，数字取自 sys_01013 */
  function dateHTML(s) {
    if (!s) return "";
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
    var str = m ? (m[1] + " " + m[2] + "/" + m[3] + " " + m[4] + ":" + m[5])
                : String(s).slice(0, 16);
    var h = "";
    for (var i = 0; i < str.length; i++) {
      var c = str.charAt(i);
      if (c === " ") { h += '<i class="sp"></i>'; continue; }
      var f = c === "/" ? "dt_slash" : (c === ":" ? "dt_colon" : ("dt" + c));
      h += '<img src="assets/ui/save/' + f + '.png" alt="">';
    }
    return h;
  }

  /* 槽位里的缩略图 / 时间戳 / 首句（有数据才有） */
  function fillContent(el, d) {
    var parts = ["thumb", "date", "sent", "savetag"];
    if (!d) {
      parts.forEach(function (k) {
        var n = el.querySelector("." + k);
        if (n) n.remove();
      });
      return;
    }
    /* 缩略图：走 /api/session/thumb（列表里只带"有没有"，图本体由浏览器缓存）；
       老存档没有缩略图就用场景背景兜底 */
    var th = el.querySelector(".thumb");
    if (!th) { th = document.createElement("div"); th.className = "thumb"; el.appendChild(th); }
    var src = d.thumb
      ? ("/api/session/thumb?slot=" + encodeURIComponent(String(d.slot || "")) +
         "&v=" + encodeURIComponent(d.saved_at || ""))
      : (window.__bgThumb ? window.__bgThumb(d.bg || "") : "");
    if (src && th.getAttribute("data-src") !== src) {
      th.setAttribute("data-src", src);
      th.innerHTML = '<img src="' + src + '" alt="">';
    }
    /* 时间戳 */
    var dt = el.querySelector(".date");
    if (!dt) { dt = document.createElement("div"); dt.className = "date"; el.appendChild(dt); }
    var dh = dateHTML(d.saved_at);
    if (dt.getAttribute("data-k") !== dh) {
      dt.setAttribute("data-k", dh);
      dt.innerHTML = dh;
    }
    /* 首句（最后一条和纱的话，中文），太长截断；显示成游戏里的「…」样式 */
    var se = el.querySelector(".sent");
    if (!se) { se = document.createElement("div"); se.className = "sent"; el.appendChild(se); }
    var raw = (d.preview || "").replace(/\s+/g, " ").trim()
      .replace(/^[「『]/, "").replace(/[」』]$/, "");
    var txt = raw ? ("「" + (raw.length > 18 ? raw.slice(0, 18) + "…" : raw)) : "";
    if (se.getAttribute("data-t") !== txt) {
      se.setAttribute("data-t", txt);
      se.innerHTML = txt
        ? '<img src="/api/text?text=' + encodeURIComponent(txt) + '&plain=1" alt="">'
        : "";
    }
    /* 剧本回放存档：右上角挂内容类型标签（电子小说 / Voice Drama）。
       用**解包 UI 素材**（T0100 那两行烤出来的菜单字图，assets/menu/*.png），
       不要用 /api/text 的字模现画 —— 字模字体和原作 UI 不一致（用户 2026-12-03 要求）。 */
    var tag = el.querySelector(".savetag");
    var wantTag = !!(d.story && d.story.id);
    if (wantTag) {
      if (!tag) { tag = document.createElement("div"); tag.className = "savetag"; el.appendChild(tag); }
      var _kind = (d.story.kind === "vd") ? "vd" : "novel";
      if (tag.getAttribute("data-k") !== _kind) {
        tag.setAttribute("data-k", _kind);
        tag.innerHTML = '<img src="assets/menu/' +
          (_kind === "vd" ? "voice" : "novel") + '.png" alt="">';
      }
    } else if (tag) {
      tag.remove();
    }
  }

  function paint(page) {
    var els = slotEls();
    if (!els.length) return;
    els.forEach(function (el, k) {
      var idx = (page - 1) * PER + k + 1;
      el.dataset.slot = String(idx);
      var d = state[String(idx)];
      el.classList.toggle("filled", !!d);
      el.classList.toggle("empty", !d);
      /* 编号：每个槽里相对位置相同，只换数字 */
      var n = el.querySelector(".num");
      if (!n) {
        n = document.createElement("span");
        n.className = "num";
        el.appendChild(n);
      }
      var html = numHTML(idx);
      if (n.innerHTML !== html) n.innerHTML = html;
      var shift = (html.match(/<img/g) || []).length - 2;
      n.style.transform = shift > 0 ? "translateX(-" + (shift * NUM_CELL) + "px)" : "";
      /* 缩略图 / 时间戳 / 首句 */
      fillContent(el, d);
    });
  }

  function fetchList() {
    return fetch("/api/session/list", { cache: "no-store" })
      .then(function (r) {
        try { if (window.__dbg) window.__dbg("LIST", "HTTP " + r.status); } catch (e) {}
        return r.json();
      })
      .then(function (d) {
        state = {};
        ((d && d.slots) || []).forEach(function (x) {
          if (x && x.slot !== undefined) state[String(x.slot)] = x;
        });
        listReady = true;
      })
      .catch(function (err) {
        /* 拉失败不要清空 state，也不要标记 ready：
           清空会把「已经存在的存档」当成空槽，下一次点击就直接覆盖掉了。 */
        try { if (window.__dbg) window.__dbg("LIST!", String(err).slice(0, 46)); } catch (e) {}
      });
  }

  /* 翻页 / 打开存档界面时调用：先用旧数据占位，再按服务器结果重画一次 */
  window.__renderSaveSlots = function (page) {
    /* 只做重绘（换页动画已撤掉：WAAPI 在实际界面里会把整片槽位弄没） */
    window.__savePage = page;
    window.__renderSaveSlotsNow(page);
  };

  /* 真正重绘：先用已有 state 画一帧（打开界面不闪空），再拉服务器列表重画 */
  window.__renderSaveSlotsNow = function (page) {
    page = page || window.__savePage || 1;
    page = Math.max(1, Math.min(PAGES, page));
    window.__savePage = page;
    paint(page);
    return fetchList().then(function () { paint(page); });
  };


  /* ---------- 底栏翻页箭头 ----------
     左箭头上一页、右箭头下一页，10 页循环（第 1 页再往左 → 第 10 页） */
  function go(d) {
    var cur = window.__savePage || 1;
    if (window.__setSavePage) window.__setSavePage(cur + d);
    else window.__renderSaveSlots(((cur - 1 + d) % 10 + 10) % 10 + 1);
  }
  function wirePager() {
    var prev = document.getElementById("pagerPrev");
    var next = document.getElementById("pagerNext");
    if (prev) prev.addEventListener("click", function () { go(-1); });
    if (next) next.addEventListener("click", function () { go(1); });
  }

  /* ---------- 槽位点击 ----------
     存档模式：空槽、已有档都直接写（覆盖不二次确认），写完留在界面
     读档模式：空槽不可点（CSS 里 pointer-events:none），已有档载入后进游戏 —— 下一步做 */
  var busy = false;

  /* 「存档已保存」提示：sys_00110 的框 + /api/text 渲染的字，1.4 秒后自己消失 */
  var toastTimer = null;
  /* 固定提示文案 → 预先烤好的字模，避免弹一次渲染一次 */
  var BAKED_TOAST = {
    "存档已保存": "save_done",
    "这个槽位没有存档": "load_empty",
    "对话不足两条，不能存档": "save_short",
    "读档失败": "load_fail",
    "这个槽位读不出来": "slot_bad"
  };

  /* 把元素内容换成烤好的字模图片；key 为空则不动 */
  function bakeTxt(el, key) {
    if (!el || !key) return;
    if (el.dataset.baked === key) return;
    el.dataset.baked = key;
    el.innerHTML = '<img src="assets/ui/text/' + key + '.png" alt="">';
  }

  function showToast(msg) {
    var t = document.getElementById("dlgToast");
    if (!t) return;
    t.classList.add("on");
    var txt = document.getElementById("dlgToastTxt");
    if (txt) {
      var bk = BAKED_TOAST[msg];
      if (bk) {
        if (txt.dataset.baked !== bk) {
          txt.dataset.baked = bk;
          txt.innerHTML = '<img src="assets/ui/text/' + bk + '.png" alt="">';
        }
      } else {
        delete txt.dataset.baked;
        txt.textContent = msg;
        if (window.__uiTextScan) window.__uiTextScan(txt);
      }
    }
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove("on"); }, 1000);
  }

  var _lastSaveAt = 0;
  /* 现在是不是剧本回放中（电子小说 / 剧情重演）：是的话存档只写「剧本 + 句号」标记，
     读档就从那句重放（像 galgame），不碰聊天 history。 */
  function storyMark() {
    try {
      var sl = window.__storyLines;
      if (!sl || !sl.length) return null;
      if (!WA2.replay || !WA2.replay.isActive || !WA2.replay.isActive()) return null;
      var i = WA2.replay.index();
      var line = sl[Math.min(Math.max(0, i), sl.length - 1)] || {};
      var meta = window.__storyMeta || {};
      var sid = String(meta.story_id || "");
      return {
        id: sid,
        line: i,
        title: (window.__storyTitle ? window.__storyTitle(sid) : sid),
        preview: String(line.zh || line.content || "").replace(/\s+/g, " ").slice(0, 60),
        /* 存档列表右侧的类型标签：电子小说 / Voice Drama（老存档没有 kind，按电子小说算） */
        kind: String(meta.kind || "novel")
      };
    } catch (e) { return null; }
  }

  function saveTo(idx) {
    /* 防抖：一次点击只写一次（之前重复绑定导致同一秒写了 8 次，
       最后一次可能把前面的内容覆盖成空档） */
    var now = Date.now();
    if (now - _lastSaveAt < 300) return;
    _lastSaveAt = now;

    busy = true;
    var meta = (window.__saveMeta && window.__saveMeta()) || {};
    var story = storyMark();
    var body = {
      slot: String(idx),
      /* 完整保存：不截断（回想界面要能翻到每一条）。裁剪只发生在"发给模型"那一侧 */
      messages: (window.__history || []),
      meta: meta,
      story: story
    };
    if (story) body.messages = [];   /* 剧本存档不存对话，只存标记 */
    /* 缩略图：__grabThumb 现在是 Promise（剧本回放要等背景图加载完再画，
       以前同步画只能拿到空的 __curBg，槽位就是一片黑） */
    var _thumbP = Promise.resolve("");
    if (window.__grabThumb) {
      try {
        _thumbP = Promise.resolve(window.__grabThumb()).then(function (v) { return v || ""; },
                                                             function () { return ""; });
      } catch (e) { _thumbP = Promise.resolve(""); }
    }
    _thumbP.then(function (thumb) {
    meta.thumb = thumb || "";
    fetch("/api/session/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        busy = false;
        if (d && d.ok) {
          showToast("存档已保存");
          /* 重新拉一次列表再重画：preview / 缩略图都由服务器读档文件给出，
             不能只用返回值覆盖本地状态（那样会把 preview、thumb 丢掉） */
          window.__renderSaveSlots(window.__savePage || 1);
        } else {
          console.warn("[save] 失败", d);
        }
      })
      .catch(function (e) { busy = false; console.warn("[save] 失败", e); });
    });   /* _thumbP.then */
  }

  /* 覆盖确认：点「是」才写，点「否」/外面什么都不做 */
  var pendingIdx = 0;
  function askOverwrite(idx) {
    pendingIdx = idx;
    var d = document.getElementById("dlgConfirm");
    if (!d) return;
    d.classList.add("on");
    /* 两行文案都用预先烤好的字模（分别对应 index.html 里的两行） */
    bakeTxt(document.getElementById("dlgConfirmT1"), "confirm_t1");
    bakeTxt(document.getElementById("dlgConfirmT2"), "confirm_t2");
    /* 是/否 按钮本身是三态图，不改；文字由 uitext 渲染 */
    try { if (window.__uiTextScan) { window.__uiTextScan(document.getElementById("dlgYes")); window.__uiTextScan(document.getElementById("dlgNo")); } } catch (e) {}
  }

  function closeConfirm() {
    var d = document.getElementById("dlgConfirm");
    if (d) d.classList.remove("on");
    pendingIdx = 0;
  }
  function wireConfirm() {
    var yes = document.getElementById("dlgYes");
    var no = document.getElementById("dlgNo");
    if (yes) yes.addEventListener("click", function (e) {
      e.stopPropagation();
      var idx = pendingIdx;
      closeConfirm();
      if (idx) saveTo(idx);
    });
    if (no) no.addEventListener("click", function (e) {
      e.stopPropagation();
      closeConfirm();
    });
  }

  /* 读档：普通档 = 载入对话继续聊；剧本回放档 = 从存档那句重新回放（不读写聊天历史） */
  function loadFrom(idx) {
    busy = true;
    fetch("/api/session/load?slot=" + idx, { cache: "no-store" })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        busy = false;
        if (d && d.ok) {
          if (window.__closeScreens) window.__closeScreens();
          /* 剧本回放存档（后端标了 story 标签）：只从那一句重放 */
          if (d.story && d.story.id && window.__playStoryAt) {
            try { if (WA2.replay && WA2.replay.isActive && WA2.replay.isActive()) WA2.replay.stop(); } catch (e) {}
            if (window.__playStoryAt(d.story.id, d.story.line || 0)) return;
          }
          /* 普通档：如果当前正在剧本回放，先退出回放再载入聊天存档 */
          try { if (WA2.replay && WA2.replay.isActive && WA2.replay.isActive()) WA2.replay.stop(); } catch (e) {}
          if (window.__loadSession) window.__loadSession(d);
        } else {
          showToast("这个槽位读不出来");
        }
      })
      .catch(function () { busy = false; showToast("读档失败"); });
  }

  function onSlotClick(e) {
    var el = e.target && e.target.closest ? e.target.closest(".saveSlot") : null;
    if (!el || busy) return;
    if (!listReady) {
      /* 列表还没回来：先拉一次，再拿最新状态处理这次点击 */
      busy = true;
      fetchList().then(function () {
        busy = false;
        paint(window.__savePage || 1);
        if (listReady) handleSlot(el);
      });
      return;
    }
    handleSlot(el);
  }

  function handleSlot(el) {
    var idx = parseInt(el.dataset.slot, 10);
    if (!idx) return;
    /* 模式以界面上的类为准（比全局变量稳，避免状态过期） */
    var sc = document.getElementById("saveScreen");
    var isSaveMode = !!(sc && sc.classList.contains("mode-save"));

    if (isSaveMode) {
      /* 规则：当前历史至少两条对话才允许存档；剧本回放中不要求（存的是剧本标记） */
      var n = (window.__history || []).length;
      if (n < 2 && !storyMark()) {
        showToast("对话不足两条，不能存档");
        return;
      }
      /* 「是否确认」关掉时，覆盖存档不再二次确认，直接写 */
      var needAsk = true;
      try {
        var _P = (window.App && window.App.getPrefs) ? window.App.getPrefs() : {};
        if (_P.confirmAsk === false) needAsk = false;
      } catch (e) {}
      if (el.classList.contains("filled") && needAsk) askOverwrite(idx);
      else saveTo(idx);
    } else {
      if (!el.classList.contains("filled")) {
        showToast("这个槽位没有存档");
        return;
      }
      loadFrom(idx);
    }
  }

  function wireSlots() {
    var sc = document.getElementById("saveScreen");
    /* 只绑一次：__openScreen 每次打开都会调到这里，重复绑定会让一次点击
       触发 N 次存档请求（日志里能看到同一秒 8 条 POST /api/session/save）。 */
    if (sc && !sc.dataset.wired) {
      sc.dataset.wired = "1";
      sc.addEventListener("click", onSlotClick);
    }
    wireConfirm();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { wirePager(); wireSlots(); });
  } else { wirePager(); wireSlots(); }
})();
