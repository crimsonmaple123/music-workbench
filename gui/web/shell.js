(function () {
  "use strict";
  const ORDER = ["decrypt", "alac", "cover"];
  let config = null;
  let configPromise = null;
  const loaded = new Set();

  function q(sel, root) { return (root || document).querySelector(sel); }
  function qa(sel, root) { return Array.from((root || document).querySelectorAll(sel)); }

  // ------------------------------------------------------------ 自动隐藏侧栏
  // 默认完全收起，舞台占满整窗；10px 透明边缘感应条覆盖在 iframe 之上，
  // 因此鼠标进入屏幕左缘时即使页面本身在跨源 iframe 里也能弹出侧栏。
  let railHideTimer = null;
  let railPointerInside = false;
  function openRail() {
    clearTimeout(railHideTimer);
    railPointerInside = false;
    document.body.classList.add("rail-open");
    const rail = q(".rail");
    if (rail) rail.setAttribute("aria-hidden", "false");
    // 鼠标只在边缘轻扫而过、没有真正进入抽屉时，不让它一直停留在页面上。
    railHideTimer = setTimeout(function () {
      if (!railPointerInside) closeRail();
    }, 1650);
  }
  function closeRail() {
    clearTimeout(railHideTimer);
    railPointerInside = false;
    document.body.classList.remove("rail-open");
    qa(".nav-item.is-flowing").forEach(function (item) { item.classList.remove("is-flowing"); });
    const rail = q(".rail");
    if (rail) rail.setAttribute("aria-hidden", "true");
  }
  function scheduleRailHide(delay) {
    clearTimeout(railHideTimer);
    railHideTimer = setTimeout(closeRail, delay == null ? 260 : delay);
  }
  const railEdge = q("#railEdge");
  const railEl = q(".rail");
  if (railEdge) railEdge.addEventListener("mouseenter", openRail);
  if (railEl) {
    railEl.addEventListener("mouseenter", function () { railPointerInside = true; clearTimeout(railHideTimer); });
    railEl.addEventListener("mouseleave", function () { railPointerInside = false; scheduleRailHide(260); });
  }
  document.addEventListener("mouseleave", function () { scheduleRailHide(160); });
  window.addEventListener("blur", function () { scheduleRailHide(320); });

  function showError(pageEl, title, detail) {
    const old = q(".load-error", pageEl);
    if (old) old.remove();
    const box = document.createElement("div");
    box.className = "load-error";
    const strong = document.createElement("strong");
    strong.textContent = title;
    box.appendChild(strong);
    box.appendChild(document.createTextNode(detail || ""));
    pageEl.appendChild(box);
  }

  function loadConfig() {
    if (!configPromise) {
      configPromise = fetch("/api/config", { cache: "no-store" })
        .then(function (r) { return r.json(); })
        .then(function (value) { config = value; return value; })
        .catch(function (error) { config = { ok: false, error: String(error), node_base: null }; return config; });
    }
    return configPromise;
  }

  function ensurePage(page) {
    if (loaded.has(page)) return Promise.resolve();
    loaded.add(page);
    if (page === "cover") {
      const frame = q("#page-cover iframe");
      frame.addEventListener("load", function () { q("#page-cover").classList.remove("loading"); });
      frame.src = frame.dataset.src;
      return Promise.resolve();
    }
    return loadConfig().then(function (cfg) {
      if (!cfg.node_base) {
        q("#page-" + page).classList.remove("loading");
        showError(q("#page-" + page), "旧工作台服务尚未就绪", cfg.alac_error || cfg.error || "请确认 Node.js 与本机 ALAC 服务正常，然后重新启动。");
        return;
      }
      const section = q("#page-" + page);
      const waiting = q(".page-waiting", section);
      if (waiting) waiting.remove();
      const frame = document.createElement("iframe");
      frame.className = "page-frame";
      frame.title = page === "decrypt" ? "音乐解密 · 原 HTML 页面" : "ALAC 转换 · 原 HTML 页面";
      frame.dataset.module = page;
      // 由旧 Node 服务直接托管派生视图，仍使用它原来的 /api/status 与 /api/convert。
      frame.src = cfg.node_base + (cfg.legacy_base || "/gui/legacy_views") + "/" + (page === "decrypt" ? "decrypt_embed.html" : "alac_embed.html");
      section.appendChild(frame);
      return new Promise(function (resolve) {
        let settled = false;
        function finish(ok) {
          if (settled) return;
          settled = true;
          if (!ok) showError(section, "页面加载失败", "旧工作台页面未能加载：" + frame.src);
          resolve();
        }
        frame.addEventListener("load", function () { finish(true); });
        frame.addEventListener("error", function () { finish(false); });
        setTimeout(function () { finish(section.contains(frame) && frame.src); }, 6000);
      });
    });
  }

  function activate(page) {
    if (!ORDER.includes(page)) page = "cover";
    document.body.dataset.page = page;
    qa(".nav-item").forEach(function (item) {
      const active = item.dataset.page === page;
      item.classList.toggle("active", active);
      item.setAttribute("aria-selected", active ? "true" : "false");
    });
    qa(".page").forEach(function (section) {
      section.classList.toggle("active", section.dataset.page === page);
    });
    try { localStorage.setItem("music-workbench-page", page); } catch (_) {}
    ensurePage(page).then(function () {
      bridgeNative();
      const frame = q('#page-' + page + ' iframe');
      if (frame && frame.contentWindow) {
        try { frame.contentWindow.postMessage({ type: "mwq-page-activated", page: page }, "*"); } catch (_) {}
      }
    });
  }

  // pywebview 的原生 API 只注入顶层窗口，且 COM 代理对象不能跨 frame 传递。
  // 这里只把三个白名单方法包装成纯 JS Promise，通过 postMessage 请求顶层调用。
  const nativePending = new Map();
  let nativeSeq = 0;
  window.addEventListener("message", async function (event) {
    if (event.source === window && event.origin === location.origin && event.data && event.data.type === "mwq-native-call") {
      const data = event.data;
      const allowed = ["native_ping", "pick_cover_files", "pick_cover_folder", "choose_cover_output"];
      try {
        if (!allowed.includes(data.method)) throw new Error("不允许的原生方法");
        const api = window.pywebview && window.pywebview.api;
        if (!api) throw new Error("原生接口尚未就绪");
        const result = await api[data.method].apply(api, Array.isArray(data.args) ? data.args : []);
        window.postMessage({ type: "mwq-native-result", id: data.id, ok: true, result: result }, location.origin);
      } catch (error) {
        window.postMessage({ type: "mwq-native-result", id: data.id, ok: false, error: String(error && error.message || error) }, location.origin);
      }
      return;
    }
    if (event.origin !== location.origin || !event.data || event.data.type !== "mwq-native-result") return;
    const pending = nativePending.get(event.data.id);
    if (!pending) return;
    nativePending.delete(event.data.id);
    if (event.data.ok) pending.resolve(event.data.result);
    else pending.reject(new Error(event.data.error || "native call failed"));
  });
  function bridgeNative() {
    const top = window.pywebview;
    if (!top || !top.api) return false;
    const frame = q("#page-cover iframe");
    if (!frame || !frame.contentWindow) return false;
    try {
      if (!frame.contentWindow.__mwqNativeBridge) {
        const invokeNative = function (method, args) {
          return new Promise(function (resolve, reject) {
            const id = ++nativeSeq;
            nativePending.set(id, { resolve: resolve, reject: reject });
            window.postMessage({ type: "mwq-native-call", id: id, method: method, args: args }, location.origin);
          });
        };
        const call = function (method) {
          return function () {
            return invokeNative(method, Array.from(arguments));
          };
        };
        const shim = { api: {
          native_ping: call("native_ping"),
          pick_cover_files: call("pick_cover_files"),
          pick_cover_folder: call("pick_cover_folder"),
          choose_cover_output: call("choose_cover_output")
        } };
        frame.contentWindow.pywebview = shim;
        frame.contentWindow.__mwqNativeBridge = true;
        frame.contentWindow.dispatchEvent(new Event("pywebviewready"));
      }
      return true;
    } catch (_) { return false; }
  }
  window.addEventListener("pywebviewready", bridgeNative);
  window.addEventListener("load", bridgeNative);
  const bridgeTimer = setInterval(function () {
    if (bridgeNative()) clearInterval(bridgeTimer);
  }, 120);

  qa(".nav-item").forEach(function (item) {
    item.addEventListener("click", function () { activate(item.dataset.page); });
    // 鼠标在文字区域悬停期间，光雾与光丝持续、无缝循环向右流动；移开即停。
    // 文字本身完全静止、不参与动画。
    item.addEventListener("mouseenter", function () {
      if (document.body.classList.contains("rail-open")) item.classList.add("is-flowing");
    });
    item.addEventListener("mouseleave", function () { item.classList.remove("is-flowing"); });
  });
  document.addEventListener("visibilitychange", function () {
    document.body.classList.toggle("is-minimized", document.hidden);
  });

  window.MWQShell = {
    activate: activate,
    getConfig: loadConfig,
    bridgeNative: bridgeNative,
    openRail: openRail,
    closeRail: closeRail,
    current: function () { return document.body.dataset.page; },
    loaded: function () { return Array.from(loaded); }
  };

  // 每次启动默认展示新增的浅蓝封面获取页；以后可记住上次页面。
  let initial = "cover";
  try {
    const remembered = localStorage.getItem("music-workbench-page");
    if (remembered && ORDER.includes(remembered)) initial = remembered;
  } catch (_) {}
  // 在自动化/回归测试中可用 ?page=decrypt 锁定起始页。
  const queryPage = new URLSearchParams(location.search).get("page");
  if (queryPage && ORDER.includes(queryPage)) initial = queryPage;
  activate(initial);
})();
