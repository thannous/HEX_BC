import { workspaceSchema, type Workspace } from "@/lib/estimates/consultation/drafts";

// Only called with the scope returned by a successful, authorized read. Keep offers in the tab
// unless the estimator opts in on this device. A draft belongs to a member, tenant and version.
export function openWorkspace(scope: string) {
  const key = "estimate-consultation/v1/" + scope;
  try {
    let persistent = localStorage.getItem(key);
    let session = sessionStorage.getItem(key);
    // Another tab can opt in to persistence while this tab still has pending input.
    const isolated = session !== null && persistent !== null && JSON.parse(session).pending !== false;
    const raw = isolated ? session : persistent ?? session;
    const unchanged = () => localStorage.getItem(key) === persistent && sessionStorage.getItem(key) === session;
    const initial: Workspace = { whole: [], choices: {}, manual: [], batches: [] };
    let legacy = false;
    let supportsArticleLinks = false;
    let supportsPrivateFields = false;
    let supportsNetPrices = false;
    let pending = false;
    let base: string | null = null;
    if (raw !== null) {
      const envelope = JSON.parse(raw);
      if (envelope.scope !== scope) return null;
      legacy = envelope.pending === undefined;
      supportsArticleLinks = envelope.supportsArticleLinks === true;
      supportsPrivateFields = envelope.supportsPrivateFields === true;
      supportsNetPrices = envelope.supportsNetPrices === true;
      pending = envelope.pending !== false;
      base = envelope.base ?? null;
      const saved = workspaceSchema.parse(envelope.work);
      if (saved.batches.some(b => !b.recipients.length || b.recipients.some(r => r.articles.length !== b.lines.length))) return null;
      Object.assign(initial, saved);
    }
    return {
      initial, pending, legacy, supportsArticleLinks, supportsPrivateFields, supportsNetPrices, base, kept: !isolated && persistent !== null,
      unchanged,
      // Another tab may have replaced the profile copy. Only discard our own
      // unchanged session buffer, never remove the new profile copy.
      discardSessionIfSuperseded() {
        if (localStorage.getItem(key) === persistent || sessionStorage.getItem(key) !== session) return false;
        if (session !== null) sessionStorage.removeItem(key);
        session = null;
        return true;
      },
      save(work: Workspace, keep: boolean, base: string | null = null, pending = true) {
        if (!unchanged() || (isolated && keep)) return false;
        const value = JSON.stringify({ scope, work, base, pending, supportsArticleLinks: true, supportsPrivateFields: true, supportsNetPrices: true });
        if (keep) {
          localStorage.setItem(key, value);
          persistent = value;
          sessionStorage.removeItem(key);
          session = null;
        } else {
          sessionStorage.setItem(key, value);
          session = value;
          if (!isolated && persistent !== null) {
            localStorage.removeItem(key);
            persistent = null;
          }
        }
        return true;
      },
    };
  } catch { return null; }
}
