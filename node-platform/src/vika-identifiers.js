export const validBindingKey = value => typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{2,63}$/.test(value);
export const validBridgeBinding = value => typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/i.test(value);

export const validNativeTaskId = value => typeof value === "string" && /^t[1-9][0-9]{0,15}(?![\s\S])/.test(value);
export const positiveSafeInteger = value => Number.isSafeInteger(value) && value > 0;
export const validDispatchAttemptKey = value => typeof value === "string" &&
  /^[1-9][0-9]{0,15}-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}(?![\s\S])/i.test(value);
