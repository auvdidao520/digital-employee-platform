import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { passwordRecord } from "../node-platform/src/auth.js";
import { createPlatformServer } from "../node-platform/src/server.js";
import { openStore } from "../node-platform/src/store.js";

const { chromium } = createRequire(import.meta.url)("playwright");

function contrast(a, b) {
  const luminance = rgb => rgb.reduce((sum, channel, i) => {
    const x = channel / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  }, 0);
  const levels = [luminance(a), luminance(b)].sort((left, right) => left - right);
  return (levels[1] + 0.05) / (levels[0] + 0.05);
}

async function verifyTheme(page, selected, scheme) {
  const active = page.locator('.theme-control input:checked');
  await page.waitForFunction(expected => {
    const visible = document.querySelector('.theme-control input:checked');
    return visible?.value === expected.selected && getComputedStyle(document.documentElement).colorScheme === expected.scheme;
  }, { selected, scheme });
  assert.equal(await active.count(), 1);
  const pairs = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    return [["--ink", "--bg"], ["--muted", "--surface"], ["--danger", "--surface"], ["--wait-text", "--wait-bg"]]
      .map(pair => pair.map(token => root.getPropertyValue(token).trim()));
  });
  const rgb = hex => {
    assert.match(hex, /^#[0-9a-f]{3}([0-9a-f]{3})?$/i);
    const channels = hex.length === 4 ? [...hex.slice(1)].map(ch => ch.repeat(2)) : hex.slice(1).match(/../g);
    return channels.map(value => parseInt(value, 16));
  };
  for (const [ink, background] of pairs) {
    assert.ok(contrast(rgb(ink), rgb(background)) >= 4.5, `${ink} on ${background} (${scheme})`);
  }
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
}

test("theme follows the system or a stored choice across sign in, routes and browser history", async t => {
  const store = openStore(":memory:");
  t.after(() => store.close());
  const username = "appearance.owner", password = randomBytes(20).toString("hex");
  assert.ok(store.createAccount(username, "验收用户", await passwordRecord(password)));
  const server = createPlatformServer(store);
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.DEP_CHROMIUM, args: ["--no-sandbox"] });
  t.after(() => browser.close());

  for (const width of [320, 390, 681, 1280]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: "dark" });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error));
      assert.equal((await page.goto(base + "/login")).status(), 200);
      await verifyTheme(page, "system", "dark");
      await page.emulateMedia({ colorScheme: "light" });
      await verifyTheme(page, "system", "light");

      const appearance = page.getByRole("group", { name: "外观" });
      // The native radios are intentionally visually hidden; their labels have a full tap target.
      await appearance.getByText("深色", { exact: true }).click();
      await verifyTheme(page, "dark", "dark");
      await page.getByLabel("账号", { exact: true }).fill(username);
      await page.getByLabel("密码", { exact: true }).fill(password);
      await page.getByRole("button", { name: "登录", exact: true }).click();
      await page.waitForURL(base + "/space");
      await verifyTheme(page, "dark", "dark");

      const navigation = page.getByRole("navigation", { name: "工作台" });
      const sidebar = await page.locator(".sidebar").boundingBox();
      for (const [label, route] of [
        ["会话", "/conversations"], ["任务看板", "/tasks"], ["我的团队", "/team"], ["知识库", "/knowledge"]
      ]) {
        await navigation.getByRole("link", { name: label, exact: true }).click();
        await page.waitForURL(base + route);
        assert.equal(await navigation.locator('[aria-current="page"]').innerText(), label);
        assert.deepEqual(await page.locator(".sidebar").boundingBox(), sidebar);
        await verifyTheme(page, "dark", "dark");
      }
      await page.reload();
      await verifyTheme(page, "dark", "dark");

      const second = await context.newPage();
      assert.equal((await second.goto(base + "/team")).status(), 200);
      await verifyTheme(second, "dark", "dark");
      await second.emulateMedia({ colorScheme: "dark" });
      await second.getByRole("group", { name: "外观" }).getByText("浅色", { exact: true }).click();
      await verifyTheme(second, "light", "light");
      await verifyTheme(page, "light", "light");
      await page.goBack();
      await page.waitForURL(base + "/team");
      await verifyTheme(page, "light", "light");

      await page.bringToFront();
      await appearance.getByRole("radio", { name: "浅色", exact: true }).focus();
      await page.keyboard.press("ArrowLeft");
      assert.ok(await appearance.getByRole("radio", { name: "跟随系统" }).evaluate(input =>
        document.activeElement === input && getComputedStyle(input.nextElementSibling).outlineStyle === "solid"));
      await verifyTheme(page, "system", "light");
      await verifyTheme(second, "system", "dark");
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
});
