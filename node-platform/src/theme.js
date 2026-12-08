(() => {
  const storageKey = "dep-node-theme";
  const stylesheet = document.getElementById("dark-theme");
  const systemMedia = stylesheet.media;
  const mediaByTheme = new Map([["system", systemMedia], ["light", "not all"], ["dark", "all"]]);
  let controls = [];
  let theme;

  function apply(value) {
    theme = mediaByTheme.has(value) ? value : "system";
    stylesheet.media = mediaByTheme.get(theme);
    for (const control of controls) control.checked = control.value === theme;
  }

  function restore() {
    try { apply(localStorage.getItem(storageKey)); }
    catch { apply(theme); }
  }

  // 在解析页面内容前应用，避免页面跳转时闪回系统配色。
  restore();
  document.documentElement.classList.add("theme-enhanced");

  document.addEventListener("DOMContentLoaded", () => {
    controls = document.querySelectorAll('.theme-control input[name="theme"]');
    for (const control of controls) {
      control.addEventListener("change", () => {
        if (!control.checked) return;
        apply(control.value);
        try { localStorage.setItem(storageKey, theme); }
        catch { /* 禁用存储时，当前页仍可切换。 */ }
      });
    }
    apply(theme);
  });

  // 历史导航可能在 pageshow 之后恢复旧表单值，下一轮再同步当前偏好。
  window.addEventListener("pageshow", () => { setTimeout(restore, 0); });
  window.addEventListener("storage", event => {
    if (event.key === storageKey || event.key === null) restore();
  });
})();
