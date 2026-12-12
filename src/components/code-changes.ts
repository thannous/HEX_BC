// No customer data crosses tabs. Subscribers reload under their own session.
export function notifyCodeChange(tenantId: string) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel("nomenclature:" + tenantId);
  channel.postMessage("refresh");
  channel.close();
}

export function observeCodeChanges(tenantId: string, refresh: () => void) {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel("nomenclature:" + tenantId);
  channel.onmessage = refresh;
  return () => channel.close();
}
