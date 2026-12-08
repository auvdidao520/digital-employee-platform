export const dispatchState = ({ accepted, hasReport }) => hasReport ? "reported" : accepted ? "accepted" : "unconfirmed";

export function dispatchStatusText(state, kind) {
  if (kind === "receipt") return state === "unconfirmed" ? "接收未确认" : "实例已接收";
  if (kind === "report") return state === "reported" ? "平台已记录报告" : "暂无已记录报告";
  return state === "reported" ? "平台已记录报告" :
    state === "accepted" ? "实例已接收" : "接收未确认";
}

export const validDispatchAnchor = value => typeof value === "string" && value.length === 52 && /^dispatch-[\w-]{43}$/.test(value);
export const dispatchStatusBatchSize = 50;
