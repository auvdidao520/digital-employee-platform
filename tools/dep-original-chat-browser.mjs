import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

async function verifyComposingEnter(input) {
  for (const key of [{ isComposing: true }, { keyCode: 229 }]) {
    const prevented = await input.evaluate((element, options) => {
      const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    }, key);
    assert.equal(prevented, false, "IME Enter must leave candidate confirmation to the browser");
  }
}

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
      await verifyComposingEnter(input);
      assert.equal(await input.inputValue(), "我的草稿", "starter or IME must not consume a home draft");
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
    const secondTitle = "另一个浏览器验收工单";
    const second = await postTaskData("/api/tasks", { title: secondTitle, content: "独立留言草稿" });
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
      const homeDraft = "主页未发送草稿";
      await page.locator("#composerInput").fill(homeDraft);
      await inspect.click();
      await page.getByRole("heading", { name: taskTitle, exact: true }).waitFor({ state: "visible" });
      await page.getByText("浏览器验收步骤", { exact: true }).waitFor({ state: "visible" });
      assert.equal(page.url(), origin + "/chat", "task inspection stays in the existing workspace");
      const draft = page.locator("#composerInput");
      assert.equal(await draft.inputValue(), "", "home draft cannot enter the order composer");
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
      await page.locator(".toast").waitFor({ state: "hidden" });
      async function selectOrder(orderId, title) {
        if (!await page.locator("#leaderPanel").isVisible()) await page.locator("#leaderToggle").click();
        await page.locator('#sessList [data-id="' + orderId + '"]').click();
        await page.getByRole("heading", { name: title, exact: true }).waitFor();
        await draft.waitFor({ state: "visible" });
      }
      const original = "切换前的工单留言 " + page.viewportSize().width;
      const other = "另一个工单的独立草稿";
      await draft.fill(original);
      await verifyComposingEnter(draft);
      await draft.press("End");
      await draft.press("Shift+Enter");
      assert.equal(await draft.inputValue(), original + "\n", "Shift+Enter must insert a line break");
      await selectOrder(second.id, secondTitle);
      assert.equal(await draft.inputValue(), "", "unsent text must not follow the composer to another order");
      await draft.fill(other);
      await selectOrder(id, taskTitle);
      assert.equal(await draft.inputValue(), original + "\n");
      let release;
      const delivery = new Promise(resolve => { release = resolve; });
      let started;
      const began = new Promise(resolve => { started = resolve; });
      const deferFailure = async route => {
        started();
        await delivery;
        await route.abort("failed");
      };
      await page.route(commentsUrl, deferFailure);
      page.once("dialog", confirmNote);
      try {
        const attempted = page.waitForRequest(request => request.url() === commentsUrl && request.method() === "POST");
        await Promise.all([attempted, draft.press("Enter")]);
        await began;
        await selectOrder(second.id, secondTitle);
        assert.equal(await draft.inputValue(), other);
      } finally {
        release();
        page.off("dialog", confirmNote);
      }
      await page.locator(".toast").waitFor({ state: "visible" });
      await page.unroute(commentsUrl, deferFailure);
      assert.equal(await draft.inputValue(), other, "late failure must not change the visible draft");
      await selectOrder(id, taskTitle);
      assert.equal(await draft.inputValue(), original + "\n", "late failure must restore the original order's draft");
      page.once("dialog", confirmNote);
      const [retried] = await Promise.all([
        page.waitForResponse(response => response.url() === commentsUrl && response.request().method() === "POST"),
        draft.press("Enter")
      ]);
      assert.equal((await retried.json()).code, 0);
      const saved = await (await request.get(origin + "/api/tasks/" + id)).json();
      assert.equal(saved.data.comments.filter(comment => comment.content === original).length, 1,
        "only the explicit retry should save a comment");
      // Let the real API commit first, then simulate loss of its response.
      await page.locator(".toast").waitFor({ state: "hidden" });
      const acknowledgementLost = "保存后回执丢失 " + page.viewportSize().width;
      let firstRequestId;
      const forwardThenDrop = async route => {
        firstRequestId = route.request().postDataJSON().requestId;
        const saved = await route.fetch();
        assert.equal((await saved.json()).code, 0);
        await route.abort("failed");
      };
      async function countSaved() {
        const detail = await (await request.get(origin + "/api/tasks/" + id)).json();
        return detail.data.comments.filter(comment => comment.content === acknowledgementLost).length;
      }
      await page.route(commentsUrl, forwardThenDrop);
      page.once("dialog", confirmNote);
      try {
        await draft.fill(acknowledgementLost);
        await draft.press("Enter");
        await page.locator(".toast").waitFor({ state: "visible" });
        assert.equal(await draft.inputValue(), acknowledgementLost);
        assert.equal(await countSaved(), 1, "first request reached SQLite before its response was lost");
      } finally {
        page.off("dialog", confirmNote);
        await page.unroute(commentsUrl, forwardThenDrop);
      }
      async function submitAgain() {
        page.once("dialog", confirmNote);
        const [response] = await Promise.all([
          page.waitForResponse(res => res.url() === commentsUrl && res.request().method() === "POST"),
          draft.press("Enter")
        ]);
        assert.equal((await response.json()).code, 0);
        await draft.waitFor({ state: "visible" });
        return response.request().postDataJSON().requestId;
      }
      assert.match(firstRequestId, /^[0-9a-f-]{36}$/);
      assert.equal(await submitAgain(), firstRequestId, "retry must reuse the original submission identifier");
      assert.equal(await countSaved(), 1, "retry following a lost acknowledgement must not duplicate a saved comment");
      await draft.fill(acknowledgementLost);
      assert.notEqual(await submitAgain(), firstRequestId, "same text may be sent again as a separate intentional submission");
      assert.equal(await countSaved(), 2);
      await page.getByRole("button", { name: "返回会话", exact: true }).click();
      await reply.waitFor({ state: "visible" });
      assert.equal(await page.locator("#headTitle").innerText(), "数字领导");
      assert.equal(await page.locator("#composerInput").isVisible(), true);
      assert.equal(await page.locator("#composerInput").inputValue(), homeDraft);
    }
    const tasksPage = scenarios[1];
    const agentsUrl = origin + "/api/agents";
    const blockAgents = route => route.abort("failed");
    await tasksPage.route(agentsUrl, blockAgents);
    try {
      await tasksPage.goto(origin + "/task/list");
      await tasksPage.locator("#taskBody").getByRole("link", { name: taskTitle, exact: true }).waitFor();
      await tasksPage.locator("#agentsNotice").waitFor({ state: "visible" });
    } finally {
      await tasksPage.unroute(agentsUrl, blockAgents);
    }

    const title = "发布回归 " + randomUUID();
    await tasksPage.locator("#pTitle").fill(title);
    const dispatchUrl = url => url.origin === prefix && /\/api\/tasks\/\d+\/dispatch$/.test(url.pathname);
    const blockDispatch = route => route.abort("failed");
    await tasksPage.route(dispatchUrl, blockDispatch);
    try {
      await tasksPage.locator("#pubForm").evaluate(form => {
        form.requestSubmit();
        form.requestSubmit();
      });
      await tasksPage.getByText("任务已发布，但自动派单失败", {exact:false}).waitFor();
      await tasksPage.locator("#taskBody").getByRole("link", {name:title}).waitFor();
      const list = await (await request.get(origin + "/api/tasks")).json();
      assert.equal(list.data.filter(item => item.title === title).length, 1);
      assert.equal(await tasksPage.locator("#pTitle").inputValue(), "");
      assert.equal(await tasksPage.locator("#pSubmit").isEnabled(), true);
    } finally {
      await tasksPage.unroute(dispatchUrl, blockDispatch);
    }
    const tasksUrl = origin + "/api/tasks";
    const blockTasks = route => route.abort("failed");
    await tasksPage.route(tasksUrl, blockTasks);
    try {
      await tasksPage.goto(origin + "/chat");
      await tasksPage.locator(".markdown-reply").filter({hasText:"已收到测试回复"}).waitFor({state:"visible"});
      await tasksPage.getByText("原有工单暂不可读取", {exact:true}).waitFor({state:"visible"});
      assert.equal(await tasksPage.locator("#composerInput").isEnabled(), true);
    } finally {
      await tasksPage.unroute(tasksUrl, blockTasks);
    }
    console.log("Original task list: real Java login and SQLite; missing agent list and failed dispatch do not hide or duplicate tasks.");
    console.log("Original chat on 390/1280 px: login, empty starters, Markdown, one-level card, task navigation and return, Escape, scoped drafts, explicit retry, lost acknowledgement and IME Enter passed.");
  } finally {
    await browser.close();
  }
}
