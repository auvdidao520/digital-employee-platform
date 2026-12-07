import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root=fileURLToPath(new URL("../",import.meta.url));
const {chromium}=createRequire(import.meta.url)("playwright");
const executable=process.env.DEP_CHROMIUM ?? chromium.executablePath();
if (!existsSync(executable)) throw new Error("Chromium 未安装；请先运行 Playwright 的 chromium 安装命令。");
const tests=[
  "tools/dep-leader-poc/leader-browser-smoke.mjs",
  "tools/dep-openviking-poc/member-knowledge-browser.mjs",
  "tools/dep-team-profile-browser.mjs",
  "tools/dep-member-pause-browser.mjs",
  "tools/dep-theme-browser.mjs",
  "tools/dep-account-password-browser.mjs",
  "node-platform/test/delivery-archive.test.js",
  "node-platform/test/runtime-owner.test.js"
];
if(process.argv.length!==2) throw new Error("此验收入口不接受数据库、网址、账号或其他启动参数。");
const isolated=Object.fromEntries(Object.entries(process.env).filter(([key])=>
  !/^(?:DEP_|VIKA_|OPENVIKING_|PERSONAL_AGENT_)/i.test(key)
));
const child=spawn(process.execPath,["--test","--test-concurrency=2",...tests],{
  cwd:root,stdio:"inherit",env:{...isolated,DEP_CHROMIUM:executable}
});
const [code,signal]=await once(child,"exit");
if (code!==0) {
  if(signal)process.stderr.write("隔离浏览器验收未完成："+signal+"\n");
  process.exitCode=code??1;
}
