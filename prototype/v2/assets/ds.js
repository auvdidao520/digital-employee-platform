/* 设计系统 v2 共享助手（Issue #71 原型）
   安全渲染范围（不夸大）：h() 的安全承诺只限两点——数据文本一律以文本节点
   （textContent）写入，不进 innerHTML；属性只接受可信静态属性，事件属性与
   URL 属性按下述规则收紧。其余属性仍按调用方传入原样设置，调用方不得把
   用户可控数据放进属性。
   本文件与全部 v2 原型页的数据均为模拟数据，不接真实接口。 */
(function () {
  "use strict";

  /* URL 属性允许范围：相对路径/查询/# 片段，或 https:// 绝对地址。
     其余一律拒绝：javascript:/data:/http: 等协议、// 协议相对地址、
     以及用空白/控制字符混淆的协议名。 */
  var URL_ATTRS = { href: 1, src: 1, action: 1, formaction: 1, poster: 1, cite: 1, background: 1, "xlink:href": 1 };
  function isSafeUrl(v) {
    var s = String(v).replace(/[\t\r\n]/g, "").replace(/^[\u0000-\u0020]+/, "");
    if (!s) return false;
    if (s.charAt(0) === "#") return true;
    if (s.indexOf("//") === 0) return false;
    var m = /^([a-zA-Z][a-zA-Z0-9+.\-]*):/.exec(s);
    if (m) return m[1].toLowerCase() === "https";
    return true;
  }
  function rejectAttr(k, v) {
    if (window.console && console.warn) console.warn("[ds] 已拒绝不安全属性", k, "=", v);
  }

  /* h(tag, attrs, ...children)：DOM 构建器。children 为字符串时走文本节点；
     attrs 支持 class、text、dataset 与可信静态属性。事件属性（on*）只接受
     函数（走 addEventListener），字符串等非函数值一律拒绝，不落 setAttribute；
     URL 属性（href/src 等）只接受 isSafeUrl 允许的范围，其余拒绝。 */
  function h(tag, attrs) {
    var el = document.createElement(tag);
    attrs = attrs || {};
    Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v == null) return;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k === "html") { /* 禁止：原型内不提供 HTML 注入通道 */ }
      else if (k.indexOf("on") === 0) {
        if (typeof v === "function") el.addEventListener(k.slice(2), v);
        else rejectAttr(k, v);
      }
      else if (k === "dataset") Object.keys(v).forEach(function (d) { el.dataset[d] = v[d]; });
      else if (URL_ATTRS[k]) { if (isSafeUrl(v)) el.setAttribute(k, v); else rejectAttr(k, v); }
      else el.setAttribute(k, v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, child) {
    if (child == null) return;
    if (Array.isArray(child)) { child.forEach(function (c) { append(el, c); }); return; }
    if (child instanceof Node) { el.appendChild(child); return; }
    el.appendChild(document.createTextNode(String(child)));
  }
  function icon(name, cls) {
    var i = document.createElement("i");
    i.setAttribute("data-lucide", name);
    if (cls) i.className = cls;
    return i;
  }
  function icons() { if (window.lucide) lucide.createIcons(); }

  /* ---------- 状态标签（全站一份映射） ---------- */
  var STATUS_CLASS = { "待派发": "t-pending", "待接单": "t-wait", "执行中": "t-doing", "待审核": "t-review", "已完成": "t-done" };
  var AGENT_CLASS = { "运行中": "t-doing", "空闲": "t-pending", "已停用": "t-off" };
  function statusTag(st) { return h("span", { "class": "tag " + (STATUS_CLASS[st] || "t-pending"), text: st }); }
  function agentTag(st) { return h("span", { "class": "tag " + (AGENT_CLASS[st] || "t-pending"), text: st }); }

  /* ---------- 来源标签（与状态分开成组，见规范 2c / 2g） ----------
     platform 平台内执行 / sim 平台模拟 / vika 旧适配同步 / native 原生工单 / none 未接入
     未知 kind 一律落 unknown「未知 / 未确认」，不得默认归入 platform，
     否则会把真实来源不明的记录误标成平台内执行。 */
  var SRC = {
    platform: { cls: "src", icon: "server", label: "平台内执行" },
    sim: { cls: "src src-sim", icon: "flask-conical", label: "平台模拟" },
    vika: { cls: "src src-vika", icon: "refresh-cw", label: "Vika 同步 · 旧适配" },
    native: { cls: "src src-native", icon: "ticket", label: "Vika 原生工单" },
    none: { cls: "src src-none", icon: "unplug", label: "未接入" },
    unknown: { cls: "src src-unknown", icon: "circle-help", label: "未知 / 未确认" }
  };
  function srcTag(kind, extra) {
    var s = SRC[kind] || SRC.unknown;
    return h("span", { "class": s.cls }, icon(s.icon), extra ? s.label + " " + extra : s.label);
  }

  /* ---------- 四态组件 ---------- */
  function stateEmpty(title, body, action) {
    var box = h("div", { "class": "state" },
      icon("inbox"),
      h("div", { "class": "st-t", text: title }),
      body ? h("div", { "class": "st-b", text: body }) : null);
    if (action) box.appendChild(action);
    return box;
  }
  function stateError(msg, onRetry) {
    var box = h("div", { "class": "state err" },
      icon("cloud-off"),
      h("div", { "class": "st-t", text: "加载失败" }),
      h("div", { "class": "st-b", text: msg || "网络异常，请稍后重试" }));
    if (onRetry) box.appendChild(h("button", { "class": "mini", onclick: onRetry }, icon("rotate-ccw"), "重试"));
    return box;
  }
  function skelLines(widths) {
    var box = h("div", null);
    widths.forEach(function (w) { box.appendChild(h("div", { "class": "skel skel-line " + (w || "") })); });
    return box;
  }

  /* ---------- toast ---------- */
  function toast(msg) {
    var wrap = document.querySelector(".toast-wrap");
    if (!wrap) { wrap = h("div", { "class": "toast-wrap" }); document.body.appendChild(wrap); }
    var t = h("div", { "class": "toast" }, icon("check"), h("span", { text: msg }));
    wrap.appendChild(t); icons();
    setTimeout(function () { t.classList.add("hide"); setTimeout(function () { t.remove(); }, 320); }, 2600);
  }

  /* ---------- 导航（单一来源：业务侧栏 / 运营侧栏 / 移动横滑） ---------- */
  var BIZ_NAV = [
    { href: "chat.html", icon: "message-square", label: "会话", key: "chat" },
    { href: "dashboard.html", icon: "layout-dashboard", label: "数据总览", key: "dashboard" },
    { group: "看板" },
    { href: "employee-board.html", icon: "users", label: "员工状态", key: "employees" },
    { href: "schedules.html", icon: "alarm-clock", label: "定时任务", key: "schedules" },
    { href: "knowledge.html", icon: "library", label: "知识库", key: "knowledge" },
    { href: "performance.html", icon: "trending-up", label: "绩效考核", key: "performance" },
    { href: "task-detail.html", icon: "list-checks", label: "任务协作", key: "tasks" },
    { href: "#", icon: "bot", label: "智能体管理", key: "agents", demo: true },
    { href: "#", icon: "sliders-horizontal", label: "规则配置", key: "rules", demo: true },
    { href: "#", icon: "log-out", label: "退出登录", key: "logout", demo: true }
  ];
  var OPS_NAV = [
    { href: "ops.html", icon: "layout-dashboard", label: "总览", key: "ops" },
    { href: "#", icon: "users", label: "账号管理", key: "accounts", demo: true },
    { href: "#", icon: "boxes", label: "空间管理", key: "spaces", demo: true },
    { href: "#", icon: "activity", label: "运行监控", key: "monitor", demo: true },
    { href: "#", icon: "scroll-text", label: "审计日志", key: "audit", demo: true },
    { href: "#", icon: "settings", label: "系统设置", key: "settings", demo: true },
    { href: "#", icon: "log-out", label: "退出登录", key: "logout", demo: true }
  ];
  function navItems(items, active) {
    return items.map(function (it) {
      if (it.group) return h("div", { "class": "nav-group", text: it.group });
      var a = h("a", { href: it.href, "class": it.key === active ? "active" : "" }, icon(it.icon), it.label);
      if (it.demo) a.addEventListener("click", function (e) { e.preventDefault(); toast("原型演示：该页未在本轮原型范围内"); });
      return a;
    });
  }
  function sidebar(items, active, brand, brandSub) {
    return h("aside", { "class": "sidebar" },
      h("div", { "class": "logo" }, h("h1", { text: brand }), brandSub ? h("div", { "class": "brand-sub", text: brandSub }) : null),
      h("nav", { "class": "nav" }, navItems(items, active)));
  }
  function mobileNav(items, active) {
    var bar = h("nav", { "class": "mnav" });
    items.forEach(function (it) {
      if (it.group) { bar.appendChild(h("span", { "class": "sep" })); return; }
      var a = h("a", { href: it.href, "class": it.key === active ? "active" : "" }, icon(it.icon), it.label);
      if (it.demo) a.addEventListener("click", function (e) { e.preventDefault(); toast("原型演示：该页未在本轮原型范围内"); });
      bar.appendChild(a);
    });
    return bar;
  }
  function topbar(title, userText, updText) {
    return h("div", { "class": "topbar" },
      h("h2", { text: title }),
      h("span", { "class": "sp" }),
      updText ? h("span", { "class": "upd-note", text: updText }) : null,
      h("span", { "class": "userchip", text: userText }));
  }
  function protoBadge() {
    return h("div", { "class": "proto-badge" }, icon("flask-conical"), "原型 · 模拟数据");
  }
  /* 标准内容页骨架：侧栏 + 移动导航 + 顶栏，返回 .main 供页面填充 */
  function pageShell(opts) {
    var items = opts.ops ? OPS_NAV : BIZ_NAV;
    var main = h("main", { "class": "main" });
    main.appendChild(topbar(opts.title, opts.user, opts.upd));
    main.appendChild(mobileNav(items, opts.active));
    var layout = h("div", { "class": "layout" },
      sidebar(items, opts.active, opts.ops ? "运营控制台" : "数字员工平台", opts.ops ? "平台运营" : null), main);
    document.body.appendChild(layout);
    document.body.appendChild(protoBadge());
    icons();
    return main;
  }

  window.DS = {
    h: h, icon: icon, icons: icons,
    statusTag: statusTag, agentTag: agentTag, srcTag: srcTag,
    stateEmpty: stateEmpty, stateError: stateError, skelLines: skelLines,
    toast: toast, pageShell: pageShell, protoBadge: protoBadge,
    STATUS_CLASS: STATUS_CLASS
  };
})();
