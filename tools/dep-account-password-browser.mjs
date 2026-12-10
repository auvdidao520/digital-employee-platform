import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { test } from "node:test";
import { passwordRecord } from "../node-platform/src/auth.js";
import { createPlatformServer } from "../node-platform/src/server.js";
import { openStore } from "../node-platform/src/store.js";

const { chromium } = createRequire(import.meta.url)("playwright");

test("owner can change their password via Personal Space on mobile and desktop", async t => {
  const store = openStore(":memory:");
  const server = createPlatformServer(store);
  await once(server.listen(0, "127.0.0.1"), "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    store.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.DEP_CHROMIUM, args: ["--no-sandbox"] });
  t.after(() => browser.close());
  for (const width of [320, 390, 681, 1280]) {
    const username = "password.fixture." + width;
    const current = "old-test-only-password";
    const next = "next-test-only-password";
    assert.ok(store.createAccount(username, "账号验收", await passwordRecord(current)));
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    try {
      const page = await context.newPage();
      const logIn = async password => {
        await page.getByLabel("账号", { exact: true }).fill(username);
        await page.getByLabel("密码", { exact: true }).fill(password);
        await page.getByRole("button", { name: "登录", exact: true }).click();
        await page.waitForURL(base + "/space");
      };
      const changeLink = page.getByRole("link", { name: "修改密码", exact: true });
      await page.goto(base + "/login");
      await logIn(current);
      const sidebar = await page.locator(".sidebar").boundingBox();
      await changeLink.click();
      await page.waitForURL(base + "/account/password");
      assert.deepEqual(await page.locator(".sidebar").boundingBox(), sidebar);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByRole("link", { name: "返回个人空间" }).click();
      await page.waitForURL(base + "/space");
      await page.goBack();
      await page.waitForURL(base + "/account/password");
      await page.reload();

      const currentField = page.getByLabel("当前密码", { exact: true });
      const nextField = page.getByLabel("新密码", { exact: true });
      const confirmField = page.getByLabel("确认新密码", { exact: true });
      const save = page.getByRole("button", { name: "保存新密码", exact: true });
      await currentField.focus();
      await page.keyboard.press("Tab");
      assert.ok(await nextField.evaluate(el => document.activeElement === el && getComputedStyle(el).outlineStyle === "solid"));
      await currentField.fill(current);
      await nextField.fill(next);
      await confirmField.fill("not-the-same-password");
      await save.click();
      await page.getByRole("alert").filter({ hasText: "两次输入的新密码不一致" }).waitFor({ state: "visible" });
      assert.deepEqual(await page.locator(".sidebar").boundingBox(), sidebar);
      assert.equal(await currentField.inputValue(), "");
      assert.equal(await nextField.inputValue(), "");
      assert.equal(await confirmField.inputValue(), "");
      await currentField.fill(current);
      await nextField.fill(next);
      await confirmField.fill(next);
      await save.click();
      await page.waitForURL(base + "/login");
      await page.goto(base + "/account/password");
      await page.waitForURL(base + "/login");
      await logIn(next);
      assert.deepEqual(await page.locator(".sidebar").boundingBox(), sidebar);
    } finally {
      await context.close();
    }
  }
});
