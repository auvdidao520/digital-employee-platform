export const validBindingKey = value => typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{2,63}$/.test(value);
export const validBridgeBinding = value => typeof value === "string" &&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
