import { validFollowupPage, validFollowupSequence, validFollowupText, workFollowupHref } from "./work-followups.js";
import { artifactIdPattern } from "../../tools/dep-connector-poc/output-artifacts.mjs";
import { scheduleFields } from "./daily-schedules.js";
import { triageFilters, triageHref } from "./task-triage.js";
import { historyFilters, historyHref, historyQuery } from "./conversation-history.js";
import { parseEvidenceEmployee, evidenceFilterHref } from "./employee-evidence.js";
import { recordExportLimit } from "./record-export.js";
import { createMemberKnowledge } from "./member-knowledge.js";
import { createLeaderAuthorizer, createLeaderReadOnly, leaderGrantMatches } from "./leader-readonly.js";
import { taskReviewInput, taskReviewNoteLimit } from "./task-reviews.js";
import { publishedKnowledgeReads } from "./published-knowledge.js";
import { knowledgeImportTicketPattern, maxKnowledgeImportBytes, parseKnowledgeImport } from "./knowledge-imports.js";
import { createPrivateKnowledge, knowledgeSearchText, validKnowledgeFile } from "./private-knowledge.js";
import { expansionFormByteLimit, expansionTextLimits, validExpansion, validExpansionDecision } from "./team-expansion.js";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import {
  createToken, passwordRecord, sessionCookie, sessionCookieName, sessionDigest, sessionSeconds, tokenDigest, validCredentials, verifyPassword
} from "./auth.js";
import { dispatchStatusBatchSize, validDispatchAnchor } from "./dispatch-state.js";
import { conversationDispatch } from "./conversation-dispatch.js";
import { positiveSafeInteger } from "./vika-identifiers.js";
import { validDispatchRequestId } from "./dispatch-intents.js";
import { loginPage, spacePage, changePasswordPage, teamPage, expansionPage, expansionReviewPage, tasksPage, tasksTriagePage, schedulesPage, taskArtifactsPage, workFollowupsPage, taskStopPage, taskEvidencePage, employeeEvidencePage, leaderSummaryPage, leaderPlansPage, memberKnowledgePage, knowledgePage, knowledgeFilePage, knowledgeImportPage, recordExportPage, conversationHistoryPage, conversationsPage, pendingDispatchPage } from "./views.js";

const browserAssets = [
  ["style.css", "text/css; charset=utf-8"],
  ["theme-dark.css", "text/css; charset=utf-8"],
  ["theme.js", "text/javascript; charset=utf-8"],
  ["tasks-filter.js", "text/javascript; charset=utf-8"],
  ["conversation-attachment.js", "text/javascript; charset=utf-8"],
  ["dispatch-state.js", "text/javascript; charset=utf-8"],
  ["dispatch-status-browser.js", "text/javascript; charset=utf-8"]
].map(([name, mime]) => {
  const contents = readFileSync(new URL(name, import.meta.url));
  return ["/" + name, { GET: ({ response }) => send(response, 200, mime, contents) }];
});
class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(response, status, type, body) {
  response.writeHead(status, { "Content-Type": type });
  response.end(body);
}

function html(response, status, body) {
  send(response, status, "text/html; charset=utf-8", body);
}

function json(response, status, data) {
  send(response, status, "application/json; charset=utf-8", JSON.stringify(data));
}

function redirect(response, target) {
  response.writeHead(303, { Location: target });
  response.end();
}

async function boundedBody(request, limit) {
  if (Number(request.headers["content-length"]) > limit) throw new RequestError(413, "请求内容过大");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) throw new RequestError(413, "请求内容过大");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readForm(request, limit) {
  const type = request.headers["content-type"]?.split(";")[0].trim().toLowerCase();
  if (type !== "application/x-www-form-urlencoded") throw new RequestError(415, "需要使用网页表单");
  const bytes = await boundedBody(request, limit);
  try {
    const data = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    decodeURIComponent(data);
    return new URLSearchParams(data);
  } catch {
    return null;
  }
}

async function readKnowledgeUpload(request) {
  const type = request.headers["content-type"];
  if (typeof type !== "string" || !/^multipart\/form-data;/i.test(type) || type.length > 256) {
    throw new RequestError(415, "请选择要导入的文件");
  }
  const bytes = await boundedBody(request, maxKnowledgeImportBytes + 2048);
  try {
    const form = await new Request("http://127.0.0.1", { method: "POST", headers: { "Content-Type": type }, body: bytes }).formData();
    const file = form.get("file");
    const ticket = form.get("ticket");
    if ([...form.keys()].length !== 2 || !(file instanceof File) || typeof ticket !== "string" ||
        !knowledgeImportTicketPattern.test(ticket)) return null;
    const upload = parseKnowledgeImport(file.name, Buffer.from(await file.arrayBuffer()));
    return upload ? { ticket, upload } : null;
  } catch { return null; }
}

async function credentials(request) {
  const params = await readForm(request, 4096);
  if (!params) return null;
  const username = params.get("username");
  const password = params.get("password");
  if (params.size !== 2 || username === null || password === null) return null;
  return validCredentials(username, password) ? { username, password } : null;
}

export function createPlatformServer(store, approvals = [], knowledgeAccess = null, leaderAccess = [],
  { dispatch = conversationDispatch(store, approvals), schedulesEnabled = false, scheduleClock = Date.now, nativeStopEnabled = false, artifactArchiveEnabled = false, leaderPlanAccess = [], memberKnowledgeAccess = [] } = {}) {
  const knowledge = createPrivateKnowledge(knowledgeAccess);
  const reservedTokens = [...approvals.map(row => row.token), ...(knowledgeAccess?.spaces ?? []).map(row => row.apiKey)];
  const leaderRead = createLeaderReadOnly(store, dispatch.employees, leaderAccess, reservedTokens);
  const authorizeLeaderPlan = createLeaderAuthorizer(store, leaderPlanAccess, [...reservedTokens, ...leaderAccess.map(row => row.token)]);
  const planGrants = new Map(leaderPlanAccess.map(row => [row.spaceId, row]));
  const readGrants = new Map(leaderAccess.map(row => [row.spaceId,row]));
  const plansEnabled = spaceId => leaderGrantMatches(store,planGrants.get(spaceId));
  function leaderCapability(spaceId) {
    return plansEnabled(spaceId) ? "plans" : leaderGrantMatches(store,readGrants.get(spaceId)) ? "summary" : null;
  }
  const approvedEmployees = spaceId => dispatch.employees(spaceId).flatMap(({ memberId }) => {
    const approval = dispatch.scheduleTarget(spaceId, memberId);
    return approval ? [approval] : [];
  });
  const publishedKnowledge = publishedKnowledgeReads(knowledge,store);
  const membersKnowledge = createMemberKnowledge(store,knowledge,publishedKnowledge,memberKnowledgeAccess,[
    ...reservedTokens, ...leaderAccess.map(row=>row.token), ...leaderPlanAccess.map(row=>row.token)
  ]);
  function credentialBudget(maxTries, concurrency) {
    let resetAt = 0, attempts = 0, active = 0;
    return async (response, rejected, work) => {
      const now = Date.now();
      if (now >= resetAt) {
        resetAt = now + 60_000;
        attempts = 0;
      }
      if (attempts >= maxTries || active >= concurrency) {
        response.setHeader("Retry-After", attempts >= maxTries ? Math.ceil((resetAt - now) / 1000) : 1);
        return rejected();
      }
      attempts += 1;
      active += 1;
      try { return await work(); }
      finally { active -= 1; }
    };
  }
  const loginBudget = credentialBudget(30, 4);
  const passwordChangeBudget = credentialBudget(20, 2);

  async function login(request, response, previousDigest, cookieName) {
    const form = await credentials(request);
    if (!form) return html(response, 400, loginPage("账号或密码格式不正确"));
    return loginBudget(response, () => html(response, 429, loginPage("登录请求较多，请稍后重试")), async () => {
      const account = store.accountCredentials(form.username);
      if (!await verifyPassword(form.password, account)) {
        return html(response, 401, loginPage("账号或密码不正确"));
      }
      const token = createToken();
      const issued = Date.now();
      if (!store.replaceSession(previousDigest, tokenDigest(token), account, issued, issued + sessionSeconds * 1000)) {
        return html(response, 401, loginPage("账号或密码不正确"));
      }
      response.setHeader("Set-Cookie", sessionCookie(cookieName, token));
      redirect(response, "/space");
    });
  }

  async function updateOwnPassword({ request, response, principal, digest, cookieName }) {
    const fields = await readForm(request, 4096);
    const current = fields?.get("currentPassword");
    const next = fields?.get("newPassword");
    const confirmed = fields?.get("confirmPassword");
    const show = (status, message) => html(response, status, changePasswordPage(principal, message));
    if (fields?.size !== 3 || typeof current !== "string" || typeof next !== "string" ||
        !validCredentials(principal.username, current) || !validCredentials(principal.username, next)) {
      return show(400, "请填写当前密码和符合要求的新密码");
    }
    if (next !== confirmed) return show(400, "两次输入的新密码不一致");
    if (next === current) return show(400, "新密码不能和当前密码相同");
    return passwordChangeBudget(response, () => show(429, "改密请求较多，请稍后重试"), async () => {
      const account = store.accountCredentials(principal.username);
      if (account?.id !== principal.accountId || !await verifyPassword(current, account)) {
        return show(400, "当前密码不正确");
      }
      const record = await passwordRecord(next);
      const changed = store.changePassword(account, digest, record, Date.now());
      response.setHeader("Set-Cookie", sessionCookie(cookieName));
      if (!changed) return html(response, 409, loginPage("登录状态已变化，本次未修改密码，请重新登录后重试"));
      return redirect(response, "/login");
    });
  }

  // URL 与 HTTP 方法只在路由表注册一次；Allow 也从同一处生成。
  function requireSession(handler, api = false) {
    return ({ request, response, principal, url, digest, cookieName }) => {
      if (!principal) {
        return api ? json(response, 401, { error: "请先登录" }) : redirect(response, "/login");
      }
      return handler({ request, response, principal, url, digest, cookieName });
    };
  }

  function readCollection(load, spaceId, principal) {
    try {
      return load(spaceId, principal);
    } catch (error) {
      console.error(error);
      return null;
    }
  }

  function workspaceCollection(page, load) {
    return requireSession(({ response, principal }) => {
      const records = readCollection(load, principal.spaceId, principal);
      return html(response, records === null ? 500 : 200, page(principal, records));
    });
  }

  function conversationPage(principal, records, input = {}, employees = dispatch.employees(principal.spaceId)) {
    return conversationsPage(principal, records, { requestId: randomUUID(), ...input, employees });
  }

  function teamRoster(spaceId) {
    const eligible = new Set(dispatch.employees(spaceId).map(employee => employee.memberId));
    return store.membersForSpace(spaceId).map(member => ({ ...member, dispatchEligible: eligible.has(member.id),
      leaderCapability:member.role==="leader" ? leaderCapability(spaceId) : null }));
  }

  function teamData(spaceId,principal) {
    return {members:teamRoster(spaceId),capacity:store.employeeQuotaForSpace(spaceId),
      profile:store.teamRoleProfileForSpace(spaceId),canReview:store.canReviewExpansion(principal.accountId)};
  }

  async function updateMemberAvailability({request,response,principal}) {
    const form=await readForm(request,1024);
    const member=Number(form?.get("member")),generation=Number(form?.get("generation"));
    const action=form?.get("action");
    function fail(status,message) {
      return html(response,status,teamPage(principal,teamData(principal.spaceId,principal),message));
    }
    if(form?.size!==3 || !positiveSafeInteger(member) || !positiveSafeInteger(generation) ||
       String(member)!==form.get("member") || String(generation)!==form.get("generation") ||
       !["pause","resume"].includes(action))return fail(400,"无效的员工或调整操作。");
    if(!store.setMemberDispatchPaused(principal,member,generation,action==="pause",Date.now())) {
      return fail(404,"找不到该员工的当前绑定，请核对后再操作。");
    }
    return redirect(response,"/team");
  }

  const showConversations = requireSession(({ response, principal, url }) => {
    const params = url.searchParams;
    const raw = params.get("employee");
    const memberId = Number(raw);
    if (url.search && (params.size !== 1 || !/^[1-9][0-9]*$/.test(raw) || !positiveSafeInteger(memberId))) {
      throw new RequestError(400, "无效的会话入口");
    }
    const employees = dispatch.employees(principal.spaceId);
    const unavailable = raw !== null && !employees.some(employee => employee.memberId === memberId);
    const records = readCollection(store.conversationsForSpace, principal.spaceId);
    const data = unavailable ? { error: "该员工当前不可派工，请回团队页查看状态。" } : { memberId };
    return html(response, records === null ? 500 : unavailable ? 404 : 200,
      conversationPage(principal, records, data, employees));
  });

  async function dispatchOutcome(response, principal, operation, input = {}) {
    let result;
    try {
      result = await operation();
    } catch (error) {
      console.error("会话派工接收或入账未确认", error);
      result = { state: "unconfirmed" };
    }
    if (result.state === "accepted") return redirect(response, input.back ?
      taskDetailHref(result.anchor, input.back) : "/conversations#" + result.anchor);

    const messages = {
      "invalid-order": [400, "请选择员工并输入有效的派工文本，编码后的请求不能超过 32 KiB。"],
      "invalid-attachment": [400, "附件须为一个不超过 4 KiB 的 UTF-8 .txt 文件。请选择文件后重试。"],
      "target-unavailable": [403, "该派工目标当前不可用。"],
      "request-conflict": [409, "原派工的文本或目标已有记录，请勿改投后重试。"],
      "conflict": [409, "实例拒绝该次派工，请核对已有记录。"],
      "rejected": [422, "实例拒绝了该次派工。"],
      "authorization-failed": [502, "实例未确认本次接收。请联系运维检查授权。"],
      "unconfirmed": [502, "接收未确认。重试会使用同一次派工编号。"]
    };
    const [status, error] = messages[result.state];
    const retryable = result.state === "unconfirmed" || result.state === "authorization-failed";
    if (input.anchor) return showPendingDispatch(response, principal, input.anchor, input.back, status, error);
    const records = readCollection(store.conversationsForSpace, principal.spaceId);
    return html(response, records === null ? 500 : status, conversationPage(principal, records, {
      memberId: input.memberId,
      requestId: validDispatchRequestId(input.requestId) ? input.requestId : randomUUID(),
      instruction: input.instruction?.slice(0, 6000), error,
      attachmentName: input.attachment?.name,
      retryAnchor: retryable ? result.anchor : undefined,
      // A retryable failure without an anchor means the outcome is unknown
      // before any record could be located (e.g. the initial intent write
      // failed). Offer an exact resubmission under the original requestId
      // instead of locking the form with no way to retry.
      retryInput: retryable && !result.anchor && validDispatchRequestId(input.requestId) &&
        positiveSafeInteger(input.memberId) && typeof input.instruction === "string" ? {
          memberId: input.memberId, requestId: input.requestId,
          instruction: input.instruction, attachment: input.attachment ?? null
        } : undefined,
      locked: !["invalid-order", "invalid-attachment"].includes(result.state)
    }));
  }

  async function sendConversation({ request, response, principal }) {
    const params = await readForm(request, 64 * 1024);
    const fields = ["memberId", "requestId", "instruction"];
    const hasAttachment = params?.has("attachmentName") || params?.has("attachmentContent");
    if (hasAttachment) fields.push("attachmentName", "attachmentContent");
    const input = {
      attachment: hasAttachment ? { name: params.get("attachmentName"), content: params.get("attachmentContent") } : null,
      memberId: Number(params?.get("memberId")),
      requestId: params?.get("requestId"),
      instruction: params?.get("instruction") ?? ""
    };
    const valid = params?.size === fields.length && fields.every(field => params.has(field)) &&
      /^[1-9][0-9]*$/.test(params.get("memberId"));
    return dispatchOutcome(response, principal, () => valid ? dispatch.submit(principal.spaceId, input) :
      { state: "invalid-order" }, input);
  }

  function dispatchRequestAnchor(params) {
    const anchor = params?.get("anchor");
    if (params?.size !== 1 || !validDispatchAnchor(anchor)) {
      throw new RequestError(400, "无效的派工记录");
    }
    return anchor;
  }

  function showPendingDispatch(response, principal, anchor, back, code = 200, error = "") {
    const record = store.reservedDispatchForAnchor(principal.spaceId, anchor);
    if (!record) return html(response, 404, pendingDispatchPage(principal, null, back));
    if (record.accepted) return redirect(response, back ? taskDetailHref(anchor, back) : "/conversations#" + anchor);
    const { title, assignee, instruction, attachment, dispatchPaused } = record;
    return html(response, code, pendingDispatchPage(principal,
      { title, assignee, instruction, anchor, attachmentName: attachment?.name, dispatchPaused }, back, error));
  }

  function pendingDispatchDetail({ response, principal, url }) {
    const params = new URLSearchParams(url.searchParams);
    const back = taskBackLink(params);
    if (back && !["triage","schedule","history"].includes(back.name)) throw new RequestError(400, "无效的返回入口");
    return showPendingDispatch(response, principal, dispatchRequestAnchor(params), back);
  }

  async function retryConversation({ request, response, principal }) {
    const form = await readForm(request, 1024);
    const back = taskBackLink(form);
    if (back && !["triage","schedule","history"].includes(back.name)) throw new RequestError(400, "无效的返回入口");
    const anchor = dispatchRequestAnchor(form);
    return dispatchOutcome(response, principal, () => dispatch.resume(principal.spaceId, anchor), { anchor, back });
  }

  function showTasksTriage({ response, principal, url }) {
    const params = url.searchParams;
    const filter = params.get("filter") ?? "all";
    if (params.size !== (params.has("filter") ? 1 : 0) || !triageFilters.has(filter)) {
      throw new RequestError(400, "无效的派工筛选");
    }
    const data = readCollection(spaceId => dispatch.triage(spaceId, filter), principal.spaceId);
    return html(response, data ? 200 : 503, tasksTriagePage(principal, data, filter));
  }

  function renderSchedules(response, principal, view = {}, status = 200) {
    const data = readCollection(id => {
      const { plans, runs } = store.dailySchedulesForSpace(id);
      return {
        // Binding identifiers stay server-side; the page only learns
        // whether the plan's original instance is still available.
        plans: plans.map(({ generation,bindingKey,port,expectedBinding,...plan }) => ({
          ...plan, targetAvailable:Boolean(dispatch.schedulePlanTarget(id,
            { ...plan,generation,bindingKey,port,expectedBinding }))
        })),
        runs, employees:dispatch.employees(id)
      };
    }, principal.spaceId);
    return html(response,data ? status : 503,schedulesPage(principal,data,{ ...view,schedulesEnabled }));
  }

  function scheduleId(value) {
    const id = Number(value);
    return /^[1-9][0-9]*$/.test(value ?? "") && positiveSafeInteger(id) ? id : null;
  }

  function showSchedules({response,principal,url}) {
    if (!url.search) return renderSchedules(response, principal);
    const id=scheduleId(url.searchParams.get("edit"));
    if (url.searchParams.size!==1 || !id) throw new RequestError(400,"无效的计划编号");
    try {
      const plan=store.dailyScheduleForSpace(principal.spaceId,id);
      return plan ? renderSchedules(response,principal,{edit:plan}) :
        renderSchedules(response,principal,{message:"计划不存在或不可访问。"},404);
    } catch (error) {
      console.error("定时计划读取失败",error);
      return renderSchedules(response,principal,{message:"暂时无法读取要编辑的计划。"},503);
    }
  }

  async function saveSchedule({request,response,principal,url}) {
    if (url.search) throw new RequestError(400,"无效的计划保存地址");
    const form=await readForm(request,65_536);
    const names=["id","member","time","zone","instruction"];
    if (form?.size!==names.length || names.some(name=>form.getAll(name).length!==1)) {
      return renderSchedules(response,principal,{message:"无效的计划表单。"},400);
    }
    const raw=Object.fromEntries(names.map(name=>[name,form.get(name)]));
    const id=raw.id ? scheduleId(raw.id) : null;
    if (raw.id && !id) return renderSchedules(response,principal,{message:"无效的计划编号。"},400);
    const fields=scheduleFields(raw);
    const edit={id,memberId:Number(raw.member),time:raw.time?.slice(0,5),zone:raw.zone,instruction:raw.instruction.slice(0,6000)};
    try {
      if (id!==null && !store.dailyScheduleForSpace(principal.spaceId,id)) {
        return renderSchedules(response,principal,{message:"计划不存在或不可访问。"},404);
      }
      if (!fields) return renderSchedules(response,principal,{edit,message:"请选择员工、时区和有效时间，填写派工内容。"},400);
      const target=dispatch.scheduleTarget(principal.spaceId,fields.memberId);
      const result=store.saveDailySchedule(principal.spaceId,id,raw,target,scheduleClock());
      if (result==="saved") return redirect(response,"/tasks/schedules");
      if (result==="missing") return renderSchedules(response,principal,{message:"计划不存在或不可访问。"},404);
      const message=result==="limit" ? "最多保存 20 个计划。" :
        result==="duplicate" ? "同一员工已有相同的每日计划，没有重复创建。" : "原员工授权无效，计划未保存。";
      return renderSchedules(response,principal,{edit,message},409);
    } catch (error) {
      console.error("保存定时计划失败",error);
      return renderSchedules(response,principal,{edit,message:"暂时无法保存，已保留输入。"},503);
    }
  }

  async function setSchedulePause({request,response,principal}) {
    const form=await readForm(request,1024);
    const id=scheduleId(form?.get("id")), operation=form?.get("operation");
    if (form?.size!==2 || !id || !["pause","resume"].includes(operation)) {
      return renderSchedules(response,principal,{message:"无效的暂停或继续操作。"},400);
    }
    try {
      if (operation==="resume") {
        const plan=store.dailyScheduleForSpace(principal.spaceId,id);
        if (!plan) return renderSchedules(response,principal,{message:"计划不存在或不可访问。"},404);
        if (!dispatch.schedulePlanTarget(principal.spaceId,plan)) {
          return renderSchedules(response,principal,{message:
            "原执行实例已不可用，计划未恢复，未改派到新实例。请编辑计划并明确保存新目标后再继续。"},409);
        }
      }
      if (!store.setDailySchedulePaused(principal.spaceId,id,operation==="pause",scheduleClock())) {
        return renderSchedules(response,principal,{message:"计划不存在或不可访问。"},404);
      }
      return redirect(response,"/tasks/schedules");
    } catch (error) {
      console.error("更新定时计划状态失败",error);
      return renderSchedules(response,principal,{message:"暂时无法更新计划状态。"},503);
    }
  }

  function readDispatchStatuses({ response, principal, url }) {
    const anchors = url.searchParams.getAll("anchor");
    if (!anchors.length || anchors.length > dispatchStatusBatchSize ||
        anchors.length !== url.searchParams.size || anchors.some(anchor => !validDispatchAnchor(anchor))) {
      return json(response, 400, { error: "无效的派工编号" });
    }
    return json(response, 200, { statuses: store.dispatchStatusesForSpace(principal.spaceId, anchors) });
  }

  function expansionData(spaceId) {
    return readCollection(id => ({
      capacity: store.employeeQuotaForSpace(id),
      profile: store.teamRoleProfileForSpace(id),
      requests: store.expansionRequestsForSpace(id)
    }), spaceId);
  }

  function showExpansion({ response, principal }) {
    const data = expansionData(principal.spaceId);
    return html(response, data ? 200 : 500, expansionPage(principal, data));
  }

  async function submitExpansion({ request, response, principal }) {
    const form = await readForm(request, expansionFormByteLimit);
    const input = Object.fromEntries(["name", "role", "purpose"].map(key => [key, form?.get(key) ?? ""]));
    if (form?.size === 3 && validExpansion(input)) {
      try {
        const state = store.createExpansionRequest(principal.spaceId, input);
        if (state === "created" || state === "already-pending") return redirect(response, "/team/expansion");
      } catch (error) {
        console.error("增员申请保存失败", error);
        return html(response, 503, expansionPage(principal, expansionData(principal.spaceId), input,
          "暂时无法保存申请，请稍后重试。"));
      }
    }
    return html(response, 400, expansionPage(principal, expansionData(principal.spaceId), {
      name: [...input.name].slice(0, expansionTextLimits.name).join(""),
      role: input.role, purpose: [...input.purpose].slice(0, expansionTextLimits.purpose).join("")
    }, `请填写员工名称、岗位和用途，名称不超过 ${expansionTextLimits.name} 字，用途不超过 ${expansionTextLimits.purpose} 字。`));
  }

  function reviewFailure(response, principal, error) {
    console.error("增员审批暂不可用", error);
    return html(response, 500, expansionReviewPage(principal, null, "暂时无法完成审批操作，请返回审批队列后重试。"));
  }

  function reviewQueue(response, principal, status = 200, message = "") {
    let requests;
    try { requests = store.expansionReviewQueue(principal.accountId); }
    catch (error) { return reviewFailure(response, principal, error); }
    if (requests === null) throw new RequestError(403, "没有增员审批权限");
    return html(response, status, expansionReviewPage(principal, requests, message));
  }

  async function submitExpansionReview({ request, response, principal }) {
    let authorized;
    try { authorized = store.canReviewExpansion(principal.accountId); }
    catch (error) { return reviewFailure(response, principal, error); }
    if (!authorized) throw new RequestError(403, "没有增员审批权限");
    const form = await readForm(request, 1024);
    const raw = form?.get("id");
    const id = /^\d{1,15}$/.test(raw ?? "") ? Number(raw) : NaN;
    const decision = form?.get("decision");
    if (form?.size !== 2 || !Number.isSafeInteger(id) || id <= 0 || !validExpansionDecision(decision)) {
      return reviewQueue(response, principal, 400, "请选择有效的申请和审批结果。");
    }
    let outcome;
    try { outcome = store.reviewExpansion(principal.accountId, id, decision); }
    catch (error) { return reviewFailure(response, principal, error); }
    if (outcome === "forbidden") throw new RequestError(403, "没有增员审批权限");
    if (validExpansionDecision(outcome)) return redirect(response, "/team/review");
    return reviewQueue(response, principal, 409, "该申请已被处理或当前无法审批，未新增员工。");
  }

  // A short-lived notice keeps POST results on the canonical GET detail page.
  // The URL only contains a random reference; another session cannot reuse it.
  const reportNotices = new Map();
  function taskWithOwnerReview(spaceId, anchor) {
    const record = store.taskEvidenceForAnchor(spaceId, anchor);
    return record?.report ? { ...record, ownerReview: store.taskReviewForSpace(spaceId, anchor) } : record;
  }

  function taskBackLink(params) {
    const employee = params?.get("evidenceEmployee") ?? null;
    const history = params?.get("history") ?? null;
    const triage = params?.get("triage") ?? null;
    const schedule = params?.get("schedule") ?? null;
    const leaderGoal = params?.get("leaderGoal") ?? null;
    if ([employee,history,triage,schedule,leaderGoal].filter(value => value !== null).length > 1) {
      throw new RequestError(400, "只允许一个返回入口");
    }
    if (leaderGoal !== null) {
      if (params.getAll("leaderGoal").length !== 1 || !validDispatchRequestId(leaderGoal)) {
        throw new RequestError(400, "无效的派工计划返回入口");
      }
      params.delete("leaderGoal");
      return { name:"leaderGoal", value:leaderGoal, href:leaderPlanPath+"?id="+leaderGoal, label:"返回派工计划" };
    }
    if (schedule !== null) {
      if (params.getAll("schedule").length !== 1 || schedule !== "runs") throw new RequestError(400, "无效的计划返回入口");
      params.delete("schedule");
      return { name:"schedule", value:schedule, href:"/tasks/schedules#schedule-runs", label:"返回执行记录" };
    }
    if (triage !== null) {
      if (params.getAll("triage").length !== 1 || !triageFilters.has(triage)) throw new RequestError(400, "无效的派工筛选");
      params.delete("triage");
      return { name:"triage", value:triage, href:triageHref(triage), label:"返回派工异常" };
    }
    if (employee !== null) {
      if (!employee || params.getAll("evidenceEmployee").length !== 1 ||
          parseEvidenceEmployee(employee) === undefined) throw new RequestError(400, "无效的员工筛选");
      params.delete("evidenceEmployee");
      return { name: "evidenceEmployee", value: employee, href: evidenceFilterHref(employee), label: "返回员工交付证据" };
    }
    if (history !== null) {
      const filters = history.length <= 2048 && historyFilters(new URLSearchParams(history));
      if (!filters || params.getAll("history").length !== 1) throw new RequestError(400, "无效的历史筛选");
      params.delete("history");
      return { name: "history", value: historyQuery(filters), href: historyHref(filters), label: "返回会话历史" };
    }
    return null;
  }

  function taskDetailHref(anchor, back, notice) {
    const params = new URLSearchParams({ anchor });
    if (back) params.set(back.name, back.value);
    if (notice) params.set("notice", notice);
    return "/tasks/detail?" + params;
  }

  function showTaskEvidence({ response, principal, url, digest }) {
    const noticeId = url.searchParams.get("notice");
    const params = new URLSearchParams(url.searchParams);
    if (params.getAll("notice").length > 1) throw new RequestError(400, "无效的报告回执");
    params.delete("notice");
    const back = taskBackLink(params);
    const anchor = dispatchRequestAnchor(params);
    try {
      const record = taskWithOwnerReview(principal.spaceId, anchor);
      const notice = noticeId && reportNotices.get(noticeId);
      const message = record?.accepted && !record.hasReport && notice &&
        notice.digest === digest && notice.anchor === anchor && notice.until > Date.now() ? notice.message : "";
      return html(response, record ? 200 : 404, taskEvidencePage(principal, record, false, message, null, back, nativeStopEnabled));
    } catch (error) {
      console.error("任务详情读取失败", error);
      return html(response, 500, taskEvidencePage(principal, null, true, "", null, back));
    }
  }

  async function renderTaskStop(response,principal,params,submit=false) {
    const back=taskBackLink(params);
    const anchor=dispatchRequestAnchor(params);
    let state;
    if (!nativeStopEnabled) state="unsupported";
    else {
      try{state=await dispatch.nativeStop(principal.spaceId,anchor,submit);}
      catch(error){ console.error("核对原工单撤回失败",error);state="unavailable"; }
    }
    const code=state==="missing"?404:["unavailable","stopped-not-saved"].includes(state)?503:submit && state==="requested"?202:200;
    return html(response,code,taskStopPage(principal,{anchor,back,state,detailHref:taskDetailHref(anchor,back)}));
  }

  async function requestTaskStop({request,response,principal}) {
    const form=await readForm(request,8192);
    return renderTaskStop(response,principal,form,true);
  }

  function renderFollowups(response,principal,anchor,back,options={}) {
    const data=readCollection(id=>dispatch.followups(id,anchor,options.page ?? 1) ?? false,principal.spaceId);
    return html(response, data===null ? 503 : data===false ? 404 : options.status ?? 200,
      workFollowupsPage(principal,data,{anchor,back,detailHref:taskDetailHref(anchor,back),requestId:randomUUID(),...options}));
  }

  function showWorkFollowups({response,principal,url}) {
    const params=new URLSearchParams(url.searchParams),back=taskBackLink(params);
    const rawPage=params.get("page");
    const page=rawPage===null ? 1 : Number(rawPage);
    if (params.getAll("page").length>1 || (rawPage!==null &&
        (!/^[1-9][0-9]*$/.test(rawPage) || !validFollowupPage(page)))) {
      throw new RequestError(400,"无效的追问分页");
    }
    params.delete("page");
    return renderFollowups(response,principal,dispatchRequestAnchor(params),back,{page});
  }

  async function applyWorkFollowup({request,response,principal}) {
    const form=await readForm(request,65_536);
    const back=taskBackLink(form);
    const action=form?.get("operation");
    const names=action==="send" ? ["anchor","operation","requestId","instruction"] : ["anchor","operation","seq"];
    if (!["send","retry","refresh"].includes(action) || form?.size!==names.length ||
        names.some(name=>form.getAll(name).length!==1)) throw new RequestError(400,"无效的追问请求");
    const anchor=dispatchRequestAnchor(new URLSearchParams({anchor:form.get("anchor") ?? ""}));
    const requestId=form.get("requestId");
    const instruction=form.get("instruction") ?? "";
    const input=validDispatchRequestId(requestId) ? { requestId,instruction:instruction.slice(0,6000) } : {instruction:instruction.slice(0,6000)};
    const seq=Number(form.get("seq"));
    if (action==="send" ? !validDispatchRequestId(requestId) || !validFollowupText(instruction) :
        (!/^[1-9][0-9]?$/.test(form.get("seq") ?? "") || !validFollowupSequence(seq))) {
      return renderFollowups(response,principal,anchor,back,{...input,status:400,message:"请输入有效的追问文本。"});
    }
    let outcome;
    try {
      const id=principal.spaceId;
      if (action==="send") outcome=await dispatch.startFollowup(id,anchor,requestId,instruction);
      if (action==="retry") outcome=await dispatch.retryFollowup(id,anchor,seq);
      if (action==="refresh") outcome=await dispatch.refreshFollowup(id,anchor,seq);
    } catch (error) {
      console.error("核对原工单追问失败",error);
      return renderFollowups(response,principal,anchor,back,{...input,status:503,message:"暂无法核实，原工单未改投。"});
    }
    if (["queued","running","result","ended","mismatch"].includes(outcome)) return redirect(response,workFollowupHref(anchor,back));
    const messages={
      missing:[404,"追问不存在或不可访问。"], blocked:[409,"上一条追问尚未确认结果，不能并发再开一轮。"],
      superseded:[409,"已有更新的追问轮次，这条旧追问不能再重试；历史记录仍可查看。"],
      limit:[409,"原工单追问已达 50 轮上限，不能再发送新追问；已有记录仍可查看。"],
      conflict:[409,"原工单已变更或收到不同的同编号内容，未改投。"],
      "target-unavailable":[409,"原员工实例不可用，未改投其他实例。"],
      "capability-unavailable":[409,"原实例没有启用受约束的续接能力，追问未入队。"],
      rejected:[409,"原实例拒绝接收这条追问，未入队，可修改后重新发送。"],
      "not-observed":[200,"尚未核实原工单中是否出现新一轮，未视为已续接。"],
      ambiguous:[409,"原实例返回不唯一，不能确认续接。"],
      busy:[503,"核对追问较多，请稍后再试。"]
    };
    const [status,message]=messages[outcome] ?? [503,"接收或续接未确认；可以从原追问按原编号再核对。"];
    return renderFollowups(response,principal,anchor,back,{...input,status,message});
  }

  function taskArtifactListHref(anchor,back) {
    const query=new URLSearchParams({anchor});
    if(back)query.set(back.name,back.value);
    return "/tasks/artifacts?"+query;
  }

  async function renderTaskArtifactArchive({request,response,principal}) {
    const params=await readForm(request,4096);
    const back=taskBackLink(params);
    const anchor=dispatchRequestAnchor(params);
    if (!artifactArchiveEnabled) throw new RequestError(404,"页面不存在");
    let result;
    try { result=await dispatch.archiveArtifacts(principal,anchor); }
    catch(error) { console.error("保存交付文件副本失败",error);result="unavailable"; }
    if (["archived","already-archived"].includes(result)) return redirect(response,taskArtifactListHref(anchor,back));
    const info=result==="missing" ? [404,"交付文件不存在或不可访问。"] :
      result==="limit" ? [409,"个人交付副本已到 25 MiB 上限，本次未保存。"] :
      [503,"全部文件都通过核验后才会保存，本次未能确认。"];
    return html(response,info[0],taskArtifactsPage(principal,anchor,
      {state:result==="missing"?"missing":"unavailable"},back,taskDetailHref(anchor,back),{message:info[1]}));
  }

  async function showTaskArtifacts({ response,principal,url }) {
    const params = new URLSearchParams(url.searchParams);
    const fileId=params.get("file");
    if (params.getAll("file").length>1 || (fileId!==null && !artifactIdPattern.test(fileId))) {
      throw new RequestError(400,"无效的交付文件");
    }
    params.delete("file");
    const back=taskBackLink(params);
    const anchor=dispatchRequestAnchor(params);
    let result;
    try { result=await dispatch.artifacts(principal.spaceId,anchor,fileId); }
    catch (error) {
      console.error("核对任务交付文件失败",error);
      result={state:"unavailable"};
    }
    if (result.state==="ready" && fileId!==null) {
      response.writeHead(200,{ "Content-Type":"application/octet-stream",
        "Content-Disposition":'attachment; filename="'+result.name+'"',
        "Content-Length":result.bytes.length });
      response.end(result.bytes);
      return;
    }
    const status=result.state==="ready" ? 200 : result.state==="missing" ? 404 : 503;
    return html(response,status,taskArtifactsPage(principal,anchor,result,back,taskDetailHref(anchor,back),
      {canArchive:artifactArchiveEnabled}));
  }

  async function submitTaskReview({ request, response, principal }) {
    const form = await readForm(request, 8192);
    const anchor = dispatchRequestAnchor(new URLSearchParams({ anchor: form?.get("anchor") ?? "" }));
    const decision = form?.get("decision");
    const note = form?.get("note") ?? "";
    const back = taskBackLink(form);
    const target = taskDetailHref(anchor, back);
    const edit = { decision, note: note.slice(0, taskReviewNoteLimit) };
    const spaceId = principal.spaceId;
    const current = taskWithOwnerReview(spaceId, anchor);
    const reviewFailure = (status, message, record = current) => html(response, status,
      taskEvidencePage(principal, record, false, "", { ...edit, message }, back));
    if (!current?.report) return html(response, 404, taskEvidencePage(principal, null, false, "", null, back));
    if (form?.size !== 3 || !form.has("note") || !taskReviewInput(decision, note)) {
      return reviewFailure(400, "请选择验收或退回。退回必须填写原因，最多 400 字符。");
    }
    let result;
    try { result = store.reviewTask(principal, anchor, decision, note, Date.now()); }
    catch (error) {
      console.error("任务验收写入失败", error);
      return reviewFailure(503, "暂时无法保存，已保留本次填写的理由。");
    }
    if (result === "recorded" || result === "unchanged") return redirect(response, target);
    if (result === "conflict") {
      let latest;
      try { latest = taskWithOwnerReview(spaceId, anchor); }
      catch { return reviewFailure(503, "该报告可能已处理，暂时无法核对。已保留本次填写的理由。"); }
      return reviewFailure(409, "该报告已由本账号处理，不能覆盖原记录。", latest);
    }
    return html(response, 404, taskEvidencePage(principal, null, false, "", null, back));
  }

  async function refreshTaskReport({ request, response, principal, digest }) {
    const params = await readForm(request, 8192);
    const back = taskBackLink(params);
    const anchor = dispatchRequestAnchor(params);
    const { spaceId } = principal;
    let result;
    try { result = await dispatch.refreshReport(spaceId, anchor); }
    catch (error) {
      console.error("原实例报告核对失败", error);
      result = "unavailable";
    }
    if (result === "recorded" || result === "already-recorded") {
      return redirect(response, taskDetailHref(anchor, back));
    }
    if (result === "not-found") return html(response, 404, taskEvidencePage(principal, null, false, "", null, back));
    const notices = {
      "target-unavailable": "原员工实例不可用，未查询其他员工。",
      "in-progress": "原员工仍在处理，没有最终报告。",
      "awaiting-report": "原员工已结束当前轮次，但最终报告还未生成。",
      "handed-back": "原员工已退回该轮任务，没有最终报告。",
      "stopped": "原实例确认该轮工单已停止；本次查询只核对状态，不是撤回回执。",
      "ended-without-result": "原员工已结束该轮任务，没有可记录的成功报告。",
      "no-result": "原员工的最终报告没有可展示的正文。",
      "not-observed": "原实例还未查到与这次派工对应的执行轮次。",
      "busy": "当前查报告的请求较多，请稍后重试。",
      "observation-not-saved": "收到原实例的状态，但暂时无法保存，异常看板未更新。请稍后再核对。"
    };
    const id = randomUUID();
    const message = notices[result] ?? "暂时未能核实最终报告，未修改工单状态。";
    if (reportNotices.size >= 128) reportNotices.delete(reportNotices.keys().next().value);
    reportNotices.set(id, { digest, anchor, message, until: Date.now() + 60_000 });
    return redirect(response, taskDetailHref(anchor, back, id));
  }

  async function showKnowledge({ response, principal, url }) {
    const params = url.searchParams;
    const query = knowledgeSearchText(params);
    if (query === null || params.size !== (params.has("q") ? 1 : 0)) {
      return html(response, 400, knowledgePage(principal, { state: "invalid" }));
    }
    const data = await publishedKnowledge.list(principal.spaceId, query);
    return html(response, data.state === "unavailable" ? 503 : 200,
      knowledgePage(principal, data, query, knowledge.mayImport(principal.spaceId),
        membersKnowledge.activeForOwner(principal.spaceId).length > 0));
  }

  const memberKnowledgePath = "/knowledge/member-access";
  function renderMemberKnowledge(response, principal, status = 200, error = "") {
    const members = membersKnowledge.activeForOwner(principal.spaceId);
    return html(response,members.length ? status : 404,memberKnowledgePage(principal,members,error));
  }

  async function updateMemberKnowledge({request,response,principal}) {
    const form = await readForm(request,1024);
    const member = Number(form?.get("member"));
    const action = form?.get("action");
    if (form?.size !== 2 || !positiveSafeInteger(member) || String(member)!==form.get("member") ||
        !["grant","revoke"].includes(action)) return renderMemberKnowledge(response,principal,400,"无效的成员或操作。");
    if (!membersKnowledge.setByOwner(principal,member,action==="grant",Date.now())) {
      return renderMemberKnowledge(response,principal,404,"成员不存在或实例不是当前授权代际。");
    }
    return redirect(response,memberKnowledgePath);
  }

  async function readMemberKnowledge({request,response,url}, file = false) {
    const query = knowledgeSearchText(url.searchParams);
    const name = url.searchParams.get("file");
    if (file ? url.searchParams.size!==1 || !validKnowledgeFile(name) :
      query === null || url.searchParams.size !== (url.searchParams.has("q") ? 1 : 0)) {
      return json(response,400,{error:"无效的检索参数"});
    }
    const auth = request.headers.authorization;
    const outcome = await (file ? membersKnowledge.read(auth,name) : membersKnowledge.list(auth,query));
    if (outcome.status !== 200) return json(response,outcome.status,{error:"成员知识库未授权"});
    const {result} = outcome;
    const status = {ready:200,missing:404,disabled:403}[result.state] ?? 503;
    return json(response,status,status===200 ? result : {error:status===404?"资料不存在":"知识库不可用"});
  }

  async function showKnowledgeFile({ response, principal, url }) {
    const params = url.searchParams;
    const name = params.get("file");
    const query = knowledgeSearchText(params);
    if (query === null || params.getAll("file").length !== 1 ||
        params.size !== (params.has("q") ? 2 : 1) || !validKnowledgeFile(name)) {
      return html(response, 404, knowledgeFilePage(principal, null, { state: "missing" }));
    }
    const data = await publishedKnowledge.read(principal.spaceId, name);
    const code = data.state === "ready" ? 200 : data.state === "unavailable" ? 503 : 404;
    return html(response, code, knowledgeFilePage(principal, data.title ?? null, data, query));
  }

  function importPermission(spaceId) {
    if (!knowledge.mayImport(spaceId)) return null;
    return knowledge.bindingForSpace(spaceId);
  }

  function importPage(response, principal, ticket = null, status = 200, message = "") {
    const target = importPermission(principal.spaceId);
    if (!target) return html(response, 403, knowledgeImportPage(principal, { denied: true }));
    const now = Date.now();
    const entry = ticket ? store.knowledgeImportForSpace(principal.spaceId, ticket, now, target) : null;
    if (ticket && !entry) return html(response, 404, knowledgeImportPage(principal, { missing: true }));
    const recent = store.knowledgeImportsForSpace(principal.spaceId, now, target);
    return html(response, status, knowledgeImportPage(principal, { ticket, entry, recent, nextTicket: randomUUID(), message }));
  }

  async function completeImport(spaceId, target, ticket, attempt) {
    const result = await knowledge.write(spaceId, attempt.file, attempt.body, target.target);
    store.finishKnowledgeImport(spaceId, ticket, attempt.lease, result.state === "indexed" || result.state === "uncertain" ? result.state : "failed");
  }

  async function submitKnowledgeImport({ request, response, principal, url }) {
    const { spaceId } = principal;
    const target = importPermission(spaceId);
    if (!target) return importPage(response, principal);
    if (url.search) return importPage(response, principal, null, 400, "无效的导入地址。");
    let form;
    try { form = await readKnowledgeUpload(request); }
    catch (error) {
      if (!(error instanceof RequestError)) throw error;
      return importPage(response, principal, null, error.status, error.message);
    }
    if (!form) return importPage(response, principal, null, 400, "请选择一个不超过 4 KiB 的 UTF-8 文本文件。");
    const { ticket, upload } = form;
    const attempt = store.beginKnowledgeImport(spaceId, ticket, upload, Date.now(), target);
    if (attempt.state === "conflict") return importPage(response, principal, null, 409, "这次提交已记录不同的文件，请重新选择。");
    if (attempt.state === "processing") await completeImport(spaceId, target, ticket, attempt);
    return redirect(response, "/knowledge/import?ticket=" + ticket);
  }

  async function retryKnowledgeImport({ request, response, principal }) {
    const { spaceId } = principal;
    const target = importPermission(spaceId);
    if (!target) return importPage(response, principal);
    const form = await readForm(request, 1024);
    const ticket = form?.get("ticket");
    if (form?.size !== 1 || !knowledgeImportTicketPattern.test(ticket)) return importPage(response, principal, null, 400, "无效的导入记录。");
    const attempt = store.retryKnowledgeImport(spaceId, ticket, Date.now(), target.target);
    if (attempt) await completeImport(spaceId, target, ticket, attempt);
    return redirect(response, "/knowledge/import?ticket=" + ticket);
  }

  function showLeaderSummary({ response, principal }) {
    try {
      const summary = store.leaderSummaryForSpace(principal.spaceId);
      return html(response, summary ? 200 : 404, leaderSummaryPage(principal, summary, false, plansEnabled(principal.spaceId)));
    } catch (error) {
      console.error("领导汇总读取失败", error);
      return html(response, 503, leaderSummaryPage(principal, null, true));
    }
  }

  const leaderPlanPath = "/team/leader/plans";
  function renderLeaderPlans(response, principal, id = null, status = 200, error = "") {
    if (!plansEnabled(principal.spaceId)) return html(response, 404,
      leaderPlansPage(principal, { unavailable: true, error: "此空间尚未启用派工计划。" }));
    const goal = id === null ? null : store.leaderGoalForSpace(principal.spaceId, id);
    if (id !== null && !goal) return html(response, 404,
      leaderPlansPage(principal, { unavailable: true, error: "计划不存在或不可访问。" }));
    return html(response, status, leaderPlansPage(principal, {
      goal, error, goals: id === null ? store.leaderGoalsForSpace(principal.spaceId) : [],
      employeeNames: goal ? new Map(store.membersForSpace(principal.spaceId).map(({id,name})=>[id,name])) : null
    }));
  }

  async function saveLeaderGoal({request,response,principal}) {
    if (!plansEnabled(principal.spaceId)) return renderLeaderPlans(response, principal);
    const form = await readForm(request, 4096);
    if (form?.size === 2 && form.has("title") && /^[1-8]$/.test(form.get("budget") ?? "")) {
      const result = store.createLeaderGoal(principal, { title: form.get("title")?.trim(), budget: Number(form.get("budget")) }, Date.now());
      if (result.state === "recorded") return redirect(response, leaderPlanPath + "?id=" + result.id);
    }
    return renderLeaderPlans(response, principal, null, 400, "请填写目标，并选择 1 至 8 步。");
  }

  async function approveLeaderPlan({request,response,principal}) {
    if (!plansEnabled(principal.spaceId)) return renderLeaderPlans(response, principal);
    const form = await readForm(request, 1024);
    const id = form?.get("id");
    const version = Number(form?.get("version"));
    if (form?.size !== 2 || !validDispatchRequestId(id) || !positiveSafeInteger(version) ||
        String(version) !== form.get("version")) return renderLeaderPlans(response, principal, null, 400, "无效的方案版本。");
    if (!plansEnabled(principal.spaceId)) return renderLeaderPlans(response, principal);
    const result = store.approveLeaderSteps(principal, id, version, approvedEmployees(principal.spaceId), planGrants.get(principal.spaceId));
    if (result.state === "approved") return redirect(response, leaderPlanPath + "?id=" + id);
    return renderLeaderPlans(response, principal, id, 409,
      result.state === "stale" ? "方案已更新或已批准，请核对当前版本。" :
      result.state === "leader-unavailable" ? "领导绑定已变更，请由当前领导重新拟定。" : "方案或原员工不可用，请重新拟定。");
  }

  async function deliverLeaderStep(spaceId, id, stepId) {
    const current = store.leaderStepForExecution(spaceId, id, stepId);
    if (!current.step) return { state:current.state };
    const { employee, target, requestId, text } = current.step;
    const result = await dispatch.submit(spaceId, {
      memberId:employee, requestId, instruction:text
    }, { memberId:employee, ...target });
    // A pause landing between the plan check and submission is still just a
    // pause when the approved binding remains current; a changed binding
    // keeps the target-unavailable refusal and is never reassigned.
    if (result.state === "target-unavailable") {
      const binding = store.dispatchBindingsForSpace(spaceId).find(row => row.memberId === employee);
      if (binding?.generation === target.generation && binding.bindingKey === target.bindingKey &&
          store.isDispatchPaused(spaceId, employee, target.generation)) return { state:"paused" };
    }
    return { state:result.state };
  }

  async function runLeaderPlanStep({request,response,principal}) {
    if (!plansEnabled(principal.spaceId)) return renderLeaderPlans(response, principal);
    const form = await readForm(request, 1024);
    const id = form?.get("id"), stepId = form?.get("step");
    if (form?.size !== 2 || !validDispatchRequestId(id) || typeof stepId !== "string" || stepId.length > 32) {
      return renderLeaderPlans(response, principal, null, 400, "无效的派工步骤。");
    }
    if (!plansEnabled(principal.spaceId)) return renderLeaderPlans(response, principal);
    const result = await deliverLeaderStep(principal.spaceId, id, stepId);
    if (result.state === "missing") return renderLeaderPlans(response, principal, id, 404, "步骤不存在或方案尚未批准。");
    if (result.state === "blocked") return renderLeaderPlans(response, principal, id, 409, "先核验前置步骤的交付报告。");
    if (!["accepted","reported","ended"].includes(result.state)) {
      return renderLeaderPlans(response, principal, id, 409, result.state === "paused" ?
        "员工暂停接单，恢复接单后可派发这一步，未改派。" : result.state === "target-unavailable" ?
        "原员工绑定不可用，未改派。" : "未确认接收。若生成了工单，重试仍使用原工单。");
    }
    return redirect(response, leaderPlanPath + "?id=" + id);
  }

  async function refreshLeaderStepReport(spaceId,id,stepId,authorization) {
    const selected = store.leaderStepForReports(spaceId,id,stepId);
    if (!selected) return {state:"missing"};
    if (selected.state === "reported") return {state:selected.state};
    if (!["accepted","ended"].includes(selected.state)) return {state:"unconfirmed"};
    const {memberId,generation}=planGrants.get(spaceId);
    const next = await dispatch.refreshReport(spaceId,selected.anchor,{
      slot:"leader:"+memberId+":"+generation,
      stillAllowed:()=>authorizeLeaderPlan(authorization).status===200
    });
    const actual = store.leaderStepForReports(spaceId,id,stepId);
    return {state:actual && ["reported","ended"].includes(actual.state) ? actual.state : next};
  }

  async function leaderPlanTool({request,response,url}, mode = "read") {
    const access = authorizeLeaderPlan(request.headers.authorization);
    if (access.status !== 200) return json(response, access.status, { error: "派工计划工具未授权" });
    if (mode === "read") {
      if (!url.search) return json(response, 200, { goals: store.leaderGoalsForSpace(access.spaceId) });
      const id = url.searchParams.get("id");
      if (url.searchParams.size !== 1 || !validDispatchRequestId(id)) return json(response, 400, { error: "无效的计划编号" });
      const goal = store.leaderGoalForSpace(access.spaceId, id, {includeReports:true});
      return goal ? json(response, 200, { goal }) : json(response, 404, { error: "计划不存在" });
    }
    if (url.search || request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return json(response, 415, { error: "需要提交 JSON 方案" });
    }
    const bytes = await boundedBody(request, 300 * 1024);
    let payload;
    try { payload = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes)); }
    catch { return json(response, 400, { error: "无效的方案 JSON" }); }
    if (!payload || Object.keys(payload).length !== 2 || !validDispatchRequestId(payload.id) ||
        (mode !== "propose" ? typeof payload.step !== "string" || payload.step.length > 32 : !Array.isArray(payload.steps))) {
      return json(response, 400, { error: "无效的计划编号或步骤" });
    }
    // The request body may arrive after the original leader binding rotates.
    const latest = authorizeLeaderPlan(request.headers.authorization);
    if (latest.status !== 200) return json(response, latest.status, { error: "派工计划工具未授权" });
    if (mode === "reports") {
      const result = await refreshLeaderStepReport(latest.spaceId,payload.id,payload.step,request.headers.authorization);
      const current = authorizeLeaderPlan(request.headers.authorization);
      if (current.status !== 200) return json(response,current.status,{ error:"派工计划工具未授权" });
      return json(response,result.state === "missing" ? 404 : 200,result);
    }
    if (mode === "dispatch") {
      const result = await deliverLeaderStep(latest.spaceId, payload.id, payload.step);
      const status = {missing:404,accepted:200,reported:200,ended:200}[result.state] ?? 409;
      return json(response, status, result);
    }
    const result = store.proposeLeaderSteps(latest.spaceId, payload.id, payload.steps, approvedEmployees(latest.spaceId), planGrants.get(latest.spaceId));
    const status = {recorded:200,missing:404,locked:409,"employee-unavailable":409,"leader-unavailable":403}[result.state] ?? 400;
    return json(response, status, result);
  }

  function readLeaderTool(response, authorization, name) {
    try {
      const { status, ...result } = leaderRead[name](authorization);
      return json(response, status, status === 200 ? result : { error: "领导工具未授权" });
    } catch (error) {
      console.error("领导工具读取失败", error);
      return json(response, 503, { error: "暂时无法读取领导空间" });
    }
  }

  function showEmployeeEvidence({ response, principal, url }) {
    const raw = url.searchParams.get("employee") ?? "";
    const id = parseEvidenceEmployee(raw);
    if (id === undefined || (url.searchParams.size > 0 &&
      (url.searchParams.size !== 1 || !url.searchParams.has("employee")))) {
      return html(response, 400, employeeEvidencePage(principal, null, "无效的员工筛选。"));
    }
    let data;
    try { data = store.employeeEvidenceForSpace(principal.spaceId, id); }
    catch (error) {
      console.error("员工证据查询失败", error);
      return html(response, 503, employeeEvidencePage(principal, null, "暂时无法读取，请稍后重新打开。", evidenceFilterHref(String(id ?? "all"))));
    }
    return html(response, data ? 200 : 404,
      employeeEvidencePage(principal, data, data ? "" : "员工不存在或不可访问。"));
  }

  function downloadAccountRecords({ response, principal }) {
    let result;
    try { result = store.accountRecordsForExport(principal.spaceId, new Date().toISOString()); }
    catch (error) {
      console.error("导出个人记录失败", error);
      return html(response, 503, recordExportPage(principal, "暂时无法生成文件，请稍后重试。"));
    }
    if (result.state === "too-many") {
      return html(response, 422, recordExportPage(principal,
        `记录超过单次导出上限 ${recordExportLimit} 条，未生成不完整的文件。`));
    }
    response.setHeader("Content-Disposition", 'attachment; filename="digital-employee-records.json"');
    return json(response, 200, result.value);
  }

  function renderHistory(response, principal, filters, status = 200, message = "") {
    if (!filters) return html(response, 400, conversationHistoryPage(principal, null, null, "无效的历史筛选。"));
    let data;
    try { data = store.conversationHistoryForSpace(principal.spaceId, filters); }
    catch (error) {
      console.error("会话历史读取失败", error);
      return html(response, 503, conversationHistoryPage(principal, null, filters, "暂时无法读取会话历史，请稍后重试。"));
    }
    return html(response, data ? status : 404,
      conversationHistoryPage(principal, data, filters, data ? message : "员工或会话页不存在，或不可访问。"));
  }

  async function archiveConversation({ request, response, principal }) {
    const params = await readForm(request, 8192);
    const anchor = params?.get("anchor"), action = params?.get("action");
    if (!params || params.getAll("anchor").length !== 1 || params.getAll("action").length !== 1 || !validDispatchAnchor(anchor)) {
      return renderHistory(response, principal, null);
    }
    params.delete("anchor");
    params.delete("action");
    const filters = historyFilters(params);
    if (!filters || !["archive","restore"].includes(action)) return renderHistory(response, principal, null);
    let result;
    try { result = store.setConversationArchive(principal, anchor, action, Date.now()); }
    catch (error) {
      console.error("会话归档保存失败", error);
      return renderHistory(response, principal, filters, 503, "暂时无法保存归档状态，请稍后重试。");
    }
    if (result === "done") return redirect(response, historyHref(filters));
    return renderHistory(response, principal, filters, result === "missing" ? 404 : 409,
      result === "missing" ? "会话不存在或不可访问。" : "只有验收通过的会话可以归档；待处理记录仍会保留。");
  }

  function currentSpace({ spaceId, displayName }) {
    return { id: spaceId, name: displayName + "的个人空间" };
  }

  const postConversation = requireSession(sendConversation);
  const routes = new Map([
    ["/", { GET: ({ response, principal }) => redirect(response, principal ? "/space" : "/login") }],
    ["/login", {
      GET: ({ response, principal }) => principal ? redirect(response, "/space") : html(response, 200, loginPage()),
      POST: ({ request, response, digest, cookieName }) => login(request, response, digest, cookieName)
    }],
    ["/logout", { POST: ({ response, digest, cookieName }) => {
      if (digest) store.revokeSession(digest);
      response.setHeader("Set-Cookie", sessionCookie(cookieName));
      return redirect(response, "/login");
    } }],
    ...browserAssets,
    ["/space", { GET: requireSession(({ response, principal }) =>
      html(response, 200, spacePage(principal, currentSpace(principal)))) }],
    ["/account/password", {
      GET: requireSession(({ response, principal }) => html(response, 200, changePasswordPage(principal))),
      POST: requireSession(updateOwnPassword)
    }],
    ["/exports", {
      GET: requireSession(({ response, principal }) => html(response, 200, recordExportPage(principal))),
      POST: requireSession(downloadAccountRecords)
    }],
    ["/team", { GET: workspaceCollection(teamPage,teamData) }],
    ["/team/availability", { POST:requireSession(updateMemberAvailability) }],
    ["/team/leader", { GET: requireSession(showLeaderSummary) }],
    [leaderPlanPath, { query:true, GET:requireSession(({response,principal,url}) => {
      const id = url.searchParams.get("id");
      if (url.search && (url.searchParams.size !== 1 || !validDispatchRequestId(id))) {
        return renderLeaderPlans(response, principal, null, 400, "无效的计划编号。");
      }
      return renderLeaderPlans(response, principal, id);
    }), POST:requireSession(context => {
      if (context.url.search) throw new RequestError(400, "无效的计划地址");
      return saveLeaderGoal(context);
    }) }],
    [leaderPlanPath + "/approve", { POST:requireSession(approveLeaderPlan) }],
    [leaderPlanPath + "/dispatch", { POST:requireSession(runLeaderPlanStep) }],
    ["/api/leader/plans", { query:true, GET: context => leaderPlanTool(context), POST: context => leaderPlanTool(context, "propose") }],
    ["/api/leader/plans/dispatch", { POST: context => leaderPlanTool(context, "dispatch") }],
    ["/api/leader/plans/report", { POST: context => leaderPlanTool(context, "reports") }],
    ["/team/evidence", { query: true, GET: requireSession(showEmployeeEvidence) }],
    ["/team/expansion", { GET: requireSession(showExpansion), POST: requireSession(submitExpansion) }],
    ["/team/review", {
      GET: requireSession(({ response, principal }) => reviewQueue(response, principal)),
      POST: requireSession(submitExpansionReview)
    }],
    ["/tasks", { GET: workspaceCollection(tasksPage, store.taskBoardForSpace) }],
    ["/tasks/triage", { query:true, GET:requireSession(showTasksTriage) }],
    ["/tasks/schedules", { query:true, GET:requireSession(showSchedules), POST:requireSession(saveSchedule) }],
    ["/tasks/schedules/pause", { POST:requireSession(setSchedulePause) }],
    ["/knowledge", { query: true, GET: requireSession(showKnowledge) }],
    [memberKnowledgePath, { GET:requireSession(({response,principal})=>renderMemberKnowledge(response,principal)),
      POST:requireSession(updateMemberKnowledge) }],
    ["/api/member/knowledge", { query:true,GET:context=>readMemberKnowledge(context) }],
    ["/api/member/knowledge/detail", { query:true,GET:context=>readMemberKnowledge(context,true) }],
    ["/knowledge/detail", { query: true, GET: requireSession(showKnowledgeFile) }],
    ["/knowledge/import", { query: true, GET: requireSession(({ response, principal, url }) => {
      const ticket = url.searchParams.get("ticket");
      if (url.search && (url.searchParams.size !== 1 || !knowledgeImportTicketPattern.test(ticket))) {
        return importPage(response, principal, null, 400, "无效的导入记录。");
      }
      return importPage(response, principal, ticket);
    }), POST: requireSession(submitKnowledgeImport) }],
    ["/knowledge/import/retry", { POST: requireSession(retryKnowledgeImport) }],
    ["/tasks/detail", { query: true, GET: requireSession(showTaskEvidence) }],
    ["/tasks/artifacts", { query: true, GET: requireSession(showTaskArtifacts) }],
    ["/tasks/artifacts/archive", { POST:requireSession(renderTaskArtifactArchive) }],
    ["/tasks/followups", { query: true, GET: requireSession(showWorkFollowups) }],
    ["/tasks/followups/action", { POST: requireSession(applyWorkFollowup) }],
    ["/tasks/stop", { query:true, GET:requireSession(({response,principal,url})=>
      renderTaskStop(response,principal,new URLSearchParams(url.searchParams))) }],
    ["/tasks/stop/request", { POST:requireSession(requestTaskStop) }],
    ["/tasks/review", { POST: requireSession(submitTaskReview) }],
    ["/tasks/refresh-report", { POST: requireSession(refreshTaskReport) }],
    ["/api/leader/employees", { GET: ({ request, response }) =>
      readLeaderTool(response, request.headers.authorization, "list") }],
    ["/api/leader/summary", { GET: ({ request, response }) =>
      readLeaderTool(response, request.headers.authorization, "summary") }],
    ["/api/dispatch-status", { query: true, GET: requireSession(readDispatchStatuses, true) }],
    ["/conversations", {
      query: true,
      GET: showConversations,
      POST: context => {
        if (context.url.search) throw new RequestError(400, "无效的派工地址");
        return postConversation(context);
      }
    }],
    ["/conversations/history", { query: true, GET: requireSession(({ response, principal, url }) =>
      renderHistory(response, principal, historyFilters(url.searchParams))) }],
    ["/conversations/history/archive", { POST: requireSession(archiveConversation) }],
    ["/conversations/detail", { query: true, GET: requireSession(pendingDispatchDetail) }],
    ["/conversations/retry", { POST: requireSession(retryConversation) }],
    ["/api/session", { GET: requireSession(({ response, principal: { accountId, username, displayName } }) =>
      json(response, 200, { accountId, username, displayName }), true) }],
    ["/api/space", { GET: requireSession(({ response, principal }) =>
      json(response, 200, currentSpace(principal)), true) }]
  ]);

  const server = createServer({
    headersTimeout: 5_000, requestTimeout: 10_000, connectionsCheckingInterval: 1_000
  }, async (request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Content-Security-Policy",
      "default-src 'none'; connect-src 'self'; script-src 'self'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    response.setHeader("X-Content-Type-Options", "nosniff");
    // 让浏览器的同源表单保留 Origin，供下方的来源校验使用。
    response.setHeader("Referrer-Policy", "same-origin");

    try {
      const { port } = server.address();
      const authority = request.headers.host;
      const suffix = port === 80 ? "" : ":" + port;
      if (request.headersDistinct.host?.length !== 1 ||
          (authority !== "127.0.0.1" + suffix && authority !== "localhost" + suffix)) {
        throw new RequestError(400, "无效的服务地址");
      }
      const origin = "http://" + authority;
      const url = URL.parse(request.url, origin);
      if (!url || url.origin !== origin || !request.url.startsWith("/")) {
        throw new RequestError(400, "无效的请求地址或查询参数");
      }

      const route = routes.get(url.pathname);
      const { query, ...methods } = route ?? {};
      if (url.search && !query) throw new RequestError(400, "无效的请求地址或查询参数");
      if (!route) throw new RequestError(404, "页面不存在");
      if (!Object.hasOwn(methods, request.method)) {
        response.setHeader("Allow", Object.keys(methods).join(", "));
        throw new RequestError(405, "请求方法不支持");
      }
      if (request.method === "POST" && request.headers.origin !== origin) {
        throw new RequestError(403, "请求来源不受信任");
      }

      // Cookie 不按端口隔离；同一电脑上的独立实例使用不同名称。
      const cookieName = sessionCookieName(port);
      const digest = sessionDigest(cookieName, request.headers.cookie);
      return await methods[request.method]({
        request, response, digest, cookieName, url,
        get principal() { return digest ? store.principalForSession(digest, Date.now()) : undefined; }
      });
    } catch (error) {
      if (response.destroyed || response.headersSent) return;
      if (error instanceof RequestError) {
        if (error.status === 413) response.setHeader("Connection", "close");
        return send(response, error.status, "text/plain; charset=utf-8", error.message);
      }
      console.error(error);
      send(response, 500, "text/plain; charset=utf-8", "服务暂不可用");
    }
  });
  return server;
}
