import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

// Called by the fresh loopback fixture runner; never connects to a live Vika
// service or modifies an existing installation. The reply checks UI, not inference.
export async function verifyOriginalChat(origin, javaDb) {
  const { chromium } = createRequire(import.meta.url)("playwright");
  const executablePath = process.env.DEP_CHAT_CHROMIUM;
  const browser = await chromium.launch(executablePath ? { executablePath } : {});
  const prefix = new URL(origin).origin;
  const scenarios = [];
  try {
    for (const width of [390, 1280]) {
      const context = await browser.newContext({ viewport: { width, height: 860 } });
      const page = await context.newPage();
      await page.route("**/*", route => new URL(route.request().url()).origin === prefix
        ? route.continue() : route.abort());
      await page.goto(origin + "/chat");
      assert.equal(page.url(), origin + "/login", "anonymous chat must redirect to sign-in");
      await page.locator('input[name="username"]').fill("admin");
      await page.locator('input[name="password"]').fill("123456");
      await Promise.all([
        page.waitForURL(origin + "/chat"),
        page.locator('button[type="submit"]').click()
      ]);
      const sidebar = page.locator("#workspaceSidebar");
      const toggle = sidebar.locator(".workspace-toggle");
      if (width === 390) await toggle.press("Enter");
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      await sidebar.getByRole("link", { name: "知识库", exact: true }).press("Escape");
      assert.equal(await toggle.getAttribute("aria-expanded"), "false");
      assert.equal(await toggle.evaluate(node => document.activeElement === node), true);
      if (width === 1280) {
        await page.reload();
        assert.equal(await toggle.getAttribute("aria-expanded"), "false",
          "desktop Escape collapse must survive a refresh");
      } else {
        assert.equal(await page.evaluate(() => localStorage.getItem("dep.navCollapsed")), null,
          "mobile Escape must not change desktop preference");
      }
      const input = page.locator("#composerInput");
      await page.locator(".chat-welcome").waitFor({ state: "visible" });
      await page.getByRole("button", { name: "拆解一个任务", exact: true }).click();
      assert.match(await input.inputValue(), /目标：/);
      await input.fill("我的草稿");
      await page.getByRole("button", { name: "整理一份摘要", exact: true }).click();
      assert.equal(await input.inputValue(), "我的草稿", "starter must not replace a draft");
      assert.equal(await input.evaluate(element => document.activeElement === element), true);
      scenarios.push(page);
    }

    const taskTitle = "浏览器验收工单";
    const report = "已收到测试回复\n\n- 可读的 Markdown\n\n| 项目 | 结果 |\n| --- | --- |\n| 工作 | 已检查 |\n\n" +
      "~~~text\n" + "long-code-line-".repeat(80) + "\n~~~";
    // Use normal task creation to let the server assign ownership and record steps.
    const request = scenarios[0].context().request;
    async function postTaskData(path, data) {
      const response = await request.post(origin + path, { headers: { Origin: prefix }, data });
      assert.equal(response.status(), 200, path);
      const result = await response.json();
      assert.equal(result.code, 0, path + ": " + JSON.stringify(result));
      return result.data;
    }
    const { id } = await postTaskData("/api/tasks", { title: taskTitle, content: "测试内容" });
    assert.ok(Number.isSafeInteger(id) && id > 0);
    await postTaskData("/api/tasks/" + id + "/steps", { content: "浏览器验收步骤" });
    const db = new DatabaseSync(javaDb);
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM leader_chat_turn").get().n, 0,
        "prompt starter must never send a message");
      const user = db.prepare("SELECT id FROM sys_user WHERE username=?").get("admin");
      const key = randomUUID();
      db.exec("BEGIN IMMEDIATE");
      db.prepare("UPDATE task SET status = ? WHERE id = ?").run("待核对", id);
      db.prepare("INSERT INTO leader_chat_turn(request_id, user_id, user_message, reply, status) VALUES (?, ?, ?, ?, 'complete')")
        .run(key, user.id, "测试一下会话展示", "**[工单 #" + id + "](task/detail/" + id +
          ")**\n\nVika 原生回报（工单送达仍待核对）\n\n" + report);
      db.prepare("INSERT INTO native_vika_order(platform_task_id, chat_request_id, stage, finished, queued_at_ms) VALUES (?, ?, 'delivery-unconfirmed', 0, ?)")
        .run(id, key, Date.now());
      db.prepare("INSERT INTO leader_chat_turn(request_id, user_id, user_message, reply, status) VALUES (?, ?, ?, ?, 'failed')")
        .run(randomUUID(), user.id, "失败显示检查", "请稍后重试");
      db.exec("COMMIT");
    } finally {
      db.close();
    }

    for (const page of scenarios) {
      await page.reload();
      const reply = page.locator(".markdown-reply").filter({ hasText: "已收到测试回复" });
      const card = page.locator('details.chat-order[data-order-id="' + id + '"]');
      const summary = card.locator("summary");
      await reply.waitFor({ state: "visible" });
      assert.equal(await reply.locator("table").count(), 1);
      assert.equal(await card.locator(".markdown-reply").count(), 0, "the report must not be inside the card");
      assert.equal(await card.evaluate(element => element.open), false);
      assert.match(await summary.innerText(), /待核对/);
      assert.equal(await page.getByText("请稍后重试", { exact: true }).isVisible(), true);
      await summary.press("Enter");
      const inspect = card.getByRole("button", { name: "查看工单", exact: true });
      await inspect.waitFor({ state: "visible" });
      assert.equal(await reply.isVisible(), true);
      const dimensions = await page.locator("#chatFlow").evaluate(flow => ({
        viewport: document.documentElement.clientWidth,
        page: document.documentElement.scrollWidth,
        flow: flow.clientWidth,
        contents: flow.scrollWidth
      }));
      assert.ok(dimensions.page <= dimensions.viewport + 1 && dimensions.contents <= dimensions.flow + 1,
        JSON.stringify(dimensions));
      await summary.press("Enter");
      assert.equal(await card.evaluate(element => element.open), false);
      assert.equal(await reply.isVisible(), true);
      await summary.press("Enter");
      await inspect.click();
      await page.getByRole("heading", { name: taskTitle, exact: true }).waitFor({ state: "visible" });
      await page.getByText("浏览器验收步骤", { exact: true }).waitFor({ state: "visible" });
      assert.equal(page.url(), origin + "/chat", "task inspection stays in the existing workspace");
      const draft = page.locator("#composerInput");
      const draftText = "网络中断后保留这条工单留言";
      const commentsUrl = origin + "/api/tasks/" + id + "/comments";
      let interrupted = 0;
      const interrupt = async route => {
        assert.equal(route.request().method(), "POST");
        interrupted++;
        await route.abort("failed");
      };
      const confirmNote = dialog => dialog.accept();
      await page.route(commentsUrl, interrupt);
      page.once("dialog", confirmNote);
      try {
        await draft.fill(draftText);
        await page.locator("#sendBtn").click();
        await page.locator(".toast").waitFor({ state: "visible" });
        assert.equal(interrupted, 1);
        assert.equal(await draft.inputValue(), draftText, "failed comment must retain the draft");
        assert.equal(await page.locator("#chatFlow").getByText(draftText, { exact: true }).count(), 0,
          "failed comment cannot remain displayed as sent");
        await draft.fill("");
      } finally {
        page.off("dialog", confirmNote);
        await page.unroute(commentsUrl, interrupt);
      }
      await page.getByRole("button", { name: "返回会话", exact: true }).click();
      await reply.waitFor({ state: "visible" });
      assert.equal(await page.locator("#headTitle").innerText(), "数字领导");
      assert.equal(await page.locator("#composerInput").isVisible(), true);
    }
    console.log("Original chat on 390/1280 px: login, empty starters, Markdown, one-level card, task navigation and return, Escape and failed-draft retention passed.");
  } finally {
    await browser.close();
  }
}
