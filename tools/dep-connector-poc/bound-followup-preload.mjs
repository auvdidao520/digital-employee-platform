import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { installBoundFollowupPolicy } from "./bound-followup-policy.mjs";

const module = process.env.DEP_PINNED_TASK_MANAGER;
const dir = process.env.DEP_STATE_DIR;
if (!module || !dir || process.env.DEP_ENABLE_BOUND_FOLLOWUPS!=="1") {
  throw Error("Bound follow-up preload is only supported in a dedicated opt-in runtime");
}
const { TaskManager } = await import(pathToFileURL(resolve(module)));
installBoundFollowupPolicy(TaskManager,resolve(dir));
