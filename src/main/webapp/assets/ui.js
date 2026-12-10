// 轻量 UI 助手（Issue #16）：Lucide 图标渲染 / toast / 数字滚动 / 进度条动画 / 入场淡入。
// 全部原生 JS 实现，不引框架；动效时长克制在 150–400ms，服务于状态感知。
(function () {
  // 在 head 中读取偏好，首屏沿用上次选择。
  var root = document.documentElement;
  var themeKey = "dep.theme";
  var themeToggle;
  try {
    if (localStorage.getItem(themeKey) === "dark") root.dataset.theme = "dark";
  } catch (e) { /* 存储不可用时仍可在当前页切换 */ }

  function setDarkTheme(dark) {
    if (dark === (root.dataset.theme === "dark")) return;
    if (dark) root.dataset.theme = "dark";
    else delete root.dataset.theme;
    if (themeToggle) themeToggle.setAttribute("aria-pressed", String(dark));
    document.querySelectorAll("[data-theme-chart]").forEach(function (el) {
      safeChart(el, themedCharts.get(el).option);
    });
  }

  function placeThemeToggle() {
    var settings = document.querySelector("[data-workspace-settings]");
    if (settings) {
      if (themeToggle.parentNode !== settings) settings.append(themeToggle);
      return;
    }
    // 任务详情与智能体控制台会在请求完成后替换顶栏。
    var bar = document.querySelector(".chat-head, .topbar");
    var target = bar || document.querySelector(".login-wrap, .main");
    if (!target || themeToggle.parentNode === target) return;
    if (bar) target.append(themeToggle);
    else target.prepend(themeToggle);
  }

  function setupThemeToggle() {
    themeToggle = document.createElement("button");
    themeToggle.type = "button";
    themeToggle.className = "mini theme-toggle";
    themeToggle.setAttribute("aria-label", "暗色模式");
    themeToggle.setAttribute("aria-pressed", String(root.dataset.theme === "dark"));
    themeToggle.title = "暗色模式";
    themeToggle.innerHTML = '<i data-lucide="moon" aria-hidden="true"></i><span>暗色模式</span>';
    themeToggle.addEventListener("click", function () {
      var dark = root.dataset.theme !== "dark";
      setDarkTheme(dark);
      try { localStorage.setItem(themeKey, dark ? "dark" : "light"); } catch (e) { /* 当前页已切换 */ }
    });
    window.addEventListener("storage", function (event) {
      if ((event.key === themeKey || event.key === null) && event.storageArea === localStorage) {
        setDarkTheme(event.newValue === "dark");
      }
    });
    placeThemeToggle();
  }

  // Lucide：首屏渲染 + 监听动态 DOM（fetch 渲染后自动补图标）；CDN 不可达时静默降级为纯文字
  function icons() { if (window.lucide) lucide.createIcons(); }
  window.icons = icons; // 页面裸调用 icons(...) 依赖此导出（缺失曾导致会话页中断）
  var iconPending = false;
  function scheduleIcons() {
    if (iconPending) return;
    iconPending = true;
    requestAnimationFrame(function () { iconPending = false; icons(); });
  }
  // 普通工作台共用收起偏好，窄屏默认使用图标栏。
  function setupWorkspaceNav() {
    var sidebar = document.querySelector(".sess-col, .sidebar");
    if (!sidebar || !sidebar.querySelector('nav a[href$="/chat"]')) return;
    var chat = sidebar.classList.contains("sess-col");
    var brand = sidebar.querySelector(".sess-brand, .logo");
    if (!brand) return;

    sidebar.classList.add("workspace-sidebar");
    sidebar.id = "workspaceSidebar";
    if (!chat) document.body.classList.add("with-workspace-sidebar");

    var links = sidebar.querySelectorAll("nav a");
    links.forEach(function (link) {
      var name = link.textContent.trim();
      link.setAttribute("aria-label", name);
      link.title = name;
      if (link.classList.contains("active")) link.setAttribute("aria-current", "page");
    });

    var toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "panel-toggle workspace-toggle";
    toggle.setAttribute("aria-controls", sidebar.id);
    toggle.innerHTML = '<i data-lucide="panel-left"></i>';
    brand.prepend(toggle);

    var desktop = matchMedia("(min-width: 901px)");
    var preference;
    try { preference = localStorage.getItem("dep.navCollapsed"); } catch (e) { /* 会话内仍可切换 */ }

    function setCollapsed(collapsed) {
      sidebar.classList.toggle("is-collapsed", collapsed);
      toggle.setAttribute("aria-expanded", String(!collapsed));
      var label = collapsed ? "展开左侧栏" : "收起左侧栏";
      toggle.setAttribute("aria-label", label);
      toggle.title = label;
    }

    function setUserCollapsed(collapsed) {
      setCollapsed(collapsed);
      if (desktop.matches) {
        preference = String(collapsed);
        try { localStorage.setItem("dep.navCollapsed", preference); } catch (e) { /* 当前页面已生效 */ }
      }
    }

    setCollapsed(!desktop.matches || preference === "true");
    toggle.addEventListener("click", function () {
      setUserCollapsed(!sidebar.classList.contains("is-collapsed"));
    });
    desktop.addEventListener("change", function () { setCollapsed(!desktop.matches || preference === "true"); });
    sidebar.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && !sidebar.classList.contains("is-collapsed")) {
        setUserCollapsed(true);
        toggle.focus();
      }
    });
    if (chat) {
      sidebar.addEventListener("click", function (event) {
        if (!desktop.matches && event.target.closest(".sess-new")) setCollapsed(true);
      });
    }
  }

  document.addEventListener("DOMContentLoaded", function () {
    setupWorkspaceNav();
    setupThemeToggle();
    icons();
    if (document.body) {
      new MutationObserver(function () {
        placeThemeToggle();
        scheduleIcons();
      }).observe(document.body, { childList: true, subtree: true });
    }
  });

// esc：全局 HTML 转义（Issue #46）——所有页面渲染用户可控字段必须走此函数，
  // 处理 & < > " ' 五个字符，覆盖文本与属性两种上下文。各页不得再自带弱转义副本。
  window.esc = function (s) {
    return (s == null ? "" : String(s))
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  };

  // toast：轻量成功反馈，2.6s 后自动淡出（状态流转/派单成功用，不打断操作）
  window.toast = function (msg) {
    var wrap = document.querySelector(".toast-wrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "toast-wrap";
      document.body.appendChild(wrap);
    }
    var t = document.createElement("div");
    t.className = "toast";
    t.innerHTML = '<i data-lucide="check"></i><span></span>';
    t.querySelector("span").textContent = msg;
    wrap.appendChild(t);
    icons();
    setTimeout(function () {
      t.classList.add("hide");
      setTimeout(function () { t.remove(); }, 320);
    }, 2600);
  };

  // countUp：数字滚动（统计卡/分数），650ms 内以 ease-out 收敛到目标值，保留原小数位
  window.countUp = function (el, target, suffix) {
    if (!el) return;
    suffix = suffix || "";
    var end = parseFloat(target);
    if (isNaN(end)) { el.textContent = target; return; }
    var dec = (String(target).split(".")[1] || "").length;
    var t0 = null, dur = 650;
    function step(ts) {
      if (!t0) t0 = ts;
      var p = Math.min((ts - t0) / dur, 1);
      var e = 1 - Math.pow(1 - p, 3);
      el.textContent = (end * e).toFixed(dec) + suffix;
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  };

  // animateBars：把 [data-bar] 的进度条宽推到目标百分比（CSS transition 负责过渡），
  // 同时把 [data-count] 的数字滚动到目标值
  window.animateBars = function (scope) {
    (scope || document).querySelectorAll("[data-bar]").forEach(function (f) {
      requestAnimationFrame(function () { f.style.width = f.getAttribute("data-bar") + "%"; });
    });
    (scope || document).querySelectorAll("[data-count]").forEach(function (n) {
      countUp(n, n.getAttribute("data-count"));
    });
  };

  // reveal：数据到达后让 .rv 元素依次淡入（间隔递增但封顶，避免拖沓）
  window.reveal = function (scope) {
    (scope || document).querySelectorAll(".rv:not(.on)").forEach(function (el, i) {
      setTimeout(function () { el.classList.add("on"); }, Math.min(i * 60, 240));
    });
  };
})();

// 保存图表数据，切换时以对应的 ECharts 内置主题重绘。
const themedCharts = new WeakMap();
function safeChart(el, option) {
  if (!el) return null;
  if (!window.echarts) { el.innerHTML = '<div class="empty">图表不可用</div>'; return null; }
  try {
    const dark = document.documentElement.dataset.theme === "dark";
    let chart = echarts.getInstanceByDom(el);
    if (chart && themedCharts.get(el)?.dark !== dark) {
      chart.dispose();
      chart = null;
    }
    if (!chart) chart = echarts.init(el, dark ? "dark" : undefined);
    chart.setOption(dark ? { ...option, backgroundColor: "transparent" } : option);
    themedCharts.set(el, { dark, option });
    el.dataset.themeChart = "";
    return chart;
  }
  catch (e) { el.innerHTML = '<div class="empty">图表不可用</div>'; return null; }
}
