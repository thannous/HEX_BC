import { workspaceSchema, type Workspace } from "@/lib/estimates/consultation/drafts";

// Only called with the scope returned by a successful, authorized read. Keep offers in the tab
// unless the estimator opts in on this device. A draft belongs to a member, tenant and version.
export function openWorkspace(scope: string) {
  const key = "estimate-consultation/v1/" + scope;
  try {
    let persistent = localStorage.getItem(key);
    let session = sessionStorage.getItem(key);
    const raw = persistent ?? session;
    const unchanged = () => localStorage.getItem(key) === persistent && sessionStorage.getItem(key) === session;
    const initial: Workspace = { whole: [], choices: {}, manual: [], batches: [] };
    if (raw !== null) {
      const envelope = JSON.parse(raw);
      if (envelope.scope !== scope) return null;
      const saved = workspaceSchema.parse(envelope.work);
      if (saved.batches.some(b => !b.recipients.length || b.recipients.some(r => r.articles.length !== b.lines.length))) return null;
      Object.assign(initial, saved);
    }
    return {
      initial, kept: persistent !== null,
      unchanged,
      save(work: Workspace, keep: boolean) {
        if (!unchanged()) return false;
        const value = JSON.stringify({ scope, work });
        if (keep) {
          localStorage.setItem(key, value);
          persistent = value;
          sessionStorage.removeItem(key);
          session = null;
        } else {
          sessionStorage.setItem(key, value);
          session = value;
          if (persistent !== null) localStorage.removeItem(key);
          persistent = null;
        }
        return true;
      },
    };
  } catch { return null; }
}
