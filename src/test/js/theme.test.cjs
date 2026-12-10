const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const webapp = resolve(__dirname, "../../main/webapp");
const ui = readFileSync(resolve(webapp, "assets/ui.js"), "utf8");

function boot(storage) {
  const root = { dataset: {} };
  const button = new EventTarget();
  const attributes = new Map();
  button.setAttribute = (name, value) => attributes.set(name, value);
  const main = new EventTarget();
  const bar = new EventTarget();
  main.prepend = (element) => { element.parentNode = main; };
  bar.append = (element) => { element.parentNode = bar; };

  const document = new EventTarget();
  document.documentElement = root;
  document.body = {};
  let showTopbar = false;
  let onMutation;
  document.querySelector = (selector) => {
    if (selector === ".login-wrap, .main") return main;
    if (selector === ".chat-head, .topbar" && showTopbar) return bar;
    return null;
  };
  document.querySelectorAll = () => [];
  document.createElement = () => button;
  const window = new EventTarget();
  const browser = { document, window, requestAnimationFrame() {} };
  Object.defineProperty(browser, "localStorage", { get: storage });
  browser.MutationObserver = class {
    constructor(callback) { onMutation = callback; }
    observe() {}
  };
  runInNewContext(ui, browser);
  const initialTheme = root.dataset.theme;
  document.dispatchEvent(new Event("DOMContentLoaded"));

  return {
    root, window, button, attributes, initialTheme, main, bar,
    renderTopbar() { showTopbar = true; onMutation(); },
    click() { button.dispatchEvent(new Event("click")); }
  };
}

test("all JSP views load the shared theme styles and script", () => {
  const assets = readFileSync(resolve(webapp, "WEB-INF/tags/workspaceAssets.tag"), "utf8");
  assert.equal((assets.match(/assets\/style\.css/g) || []).length, 1);
  assert.equal((assets.match(/assets\/ui\.js/g) || []).length, 1);
  const folder = resolve(webapp, "WEB-INF/views");
  for (const name of readdirSync(folder).filter(name => name.endsWith(".jsp"))) {
    const view = readFileSync(resolve(folder, name), "utf8");
    const usesTag = (view.match(/<dep:workspaceAssets\b/g) || []).length;
    const directStyles = (view.match(/assets\/style\.css/g) || []).length;
    const directScript = (view.match(/assets\/ui\.js/g) || []).length;
    assert.deepEqual([usesTag + directStyles, usesTag + directScript], [1, 1], name);
  }
});

test("defaults to light and restores explicit dark and light choices", () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  let page = boot(() => storage);
  assert.equal(page.initialTheme, undefined);
  page.click();
  assert.equal(page.attributes.get("aria-pressed"), "true");
  page = boot(() => storage);
  assert.equal(page.initialTheme, "dark");
  page.click();
  assert.equal(page.attributes.get("aria-pressed"), "false");
  assert.equal(boot(() => storage).initialTheme, undefined);
});

test("theme control survives unavailable storage and dynamically rendered headers", () => {
  const page = boot(() => { throw new Error("storage unavailable"); });
  assert.equal(page.initialTheme, undefined);
  assert.equal(page.button.parentNode, page.main);
  page.click();
  page.renderTopbar();
  assert.equal(page.button.parentNode, page.bar);
  assert.equal(page.root.dataset.theme, "dark");
  assert.equal(page.attributes.get("aria-pressed"), "true");
});
