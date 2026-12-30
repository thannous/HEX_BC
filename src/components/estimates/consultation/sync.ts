import { jsonRequest } from "@/lib/estimates/client-http";
import { hasArticleLinks, hasNetPrices, hasPrivateFields, workspaceSchema, type Workspace } from "@/lib/estimates/consultation/drafts";
import { byText } from "@/lib/text/compare";
import { openWorkspace } from "./workspace";

type RecordState = { revision: string | null; work: Workspace | null };
export type SyncState = "empty" | "saving" | "saved" | "failed" | "conflict" | "legacy" | "tooLarge";
const path = (id: string) => "/api/estimates/" + encodeURIComponent(id) + "/consultation";

export async function loadConsultation(id: string, scope: string): Promise<RecordState> {
  const response = await fetch(path(id), { cache: "no-store" });
  if (!response.ok) throw new Error("Consultation indisponible");
  const { data } = await response.json();
  if (data.scope !== scope || (data.work === null) !== (data.revision === null)) throw new Error("Consultation incompatible");
  return { revision: data.revision, work: data.work === null ? null : workspaceSchema.parse(data.work) };
}

// JSONB may reorder the keys of the decisions record.
function comparable(work: Workspace | null) {
  if (!work) return null;
  const normalized = workspaceSchema.parse(work);
  return JSON.stringify({ ...normalized, choices: Object.entries(normalized.choices).sort(([a], [b]) => byText(a, b)) });
}

// One writer per dialog. The server revision is the authority across devices.
// Browser storage is a recovery copy, never an unconditional replacement for the server.
export function synchronizer(id: string, scope: string, remote: RecordState, notify: (state: SyncState) => void) {
  const local = openWorkspace(scope);
  const recovered = local?.pending && comparable(local.initial) !== comparable(remote.work);
  const initial = recovered ? local.initial : remote.work ?? local?.initial ?? { whole: [], choices: {}, manual: [], batches: [] };
  let revision = recovered ? local.base : remote.revision;
  let other = remote;
  let dirty = !!recovered && !local.legacy;
  let conflict = !!recovered && (local.legacy || local.base !== remote.revision ||
    (!local.supportsArticleLinks && !!remote.work && hasArticleLinks(remote.work)) ||
    (!local.supportsPrivateFields && !!remote.work && hasPrivateFields(remote.work)) ||
    (!local.supportsNetPrices && !!remote.work && hasNetPrices(remote.work)));
  let work = initial;
  let keep = !!local?.kept;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | undefined;

  function backup() {
    try { return !!local?.save(work, keep, revision, dirty); }
    catch { return false; }
  }

  async function drain() {
    while (dirty && !conflict) {
      const sent = work;
      const response = await fetch(path(id), jsonRequest("PUT", { scope, revision, work: sent, supportsArticleLinks: true, supportsPrivateFields: true, supportsNetPrices: true }));
      if (response.status === 409) {
        const current = await loadConsultation(id, scope);
        // A previous write may have succeeded even though its response was lost.
        if (comparable(current.work) !== comparable(sent)) {
          other = current;
          conflict = true;
          break;
        }
        revision = current.revision;
      } else if (response.status === 413) {
        notify("tooLarge");
        return false;
      } else {
        if (!response.ok) throw new Error();
        revision = (await response.json()).data.revision;
        if (!revision) throw new Error();
      }
      dirty = sent !== work;
      backup();
    }
    notify(conflict ? "conflict" : "saved");
    return !conflict;
  }

  function flush(): Promise<boolean> {
    clearTimeout(timer);
    if (running) return running;
    if (conflict || !dirty) return Promise.resolve(!conflict);
    notify("saving");
    running = drain().catch(() => { notify("failed"); return false; }).finally(() => { running = undefined; });
    return running;
  }

  return {
    initial, keep, flush, unsaved: () => dirty,
    status: (conflict ? remote.work ? "conflict" : "legacy" : dirty ? "saving" : revision ? "saved" : "empty") as SyncState,
    other: () => other.work,
    preference(persist: boolean) {
      keep = persist;
      return backup();
    },
    change(next: Workspace, persist: boolean) {
      work = next;
      keep = persist;
      dirty = true;
      if (!conflict) {
        notify("saving");
        clearTimeout(timer);
        timer = setTimeout(() => void flush(), 500);
      }
      return backup();
    },
    async verify() {
      if (!await flush()) return false;
      const current = await loadConsultation(id, scope);
      if (current.revision !== revision) {
        other = current;
        conflict = true;
        notify("conflict");
      }
      return !conflict;
    },
    async resolve(useLocal: boolean) {
      if (useLocal) {
        revision = other.revision;
        conflict = false;
        dirty = true;
        backup();
        await flush();
      } else {
        const current = await loadConsultation(id, scope);
        if (!current.work) throw new Error();
        if (local && !local.save(current.work, keep, current.revision, false) && !local.discardSessionIfSuperseded())
          throw new Error("Copie locale modifiée. Vérifiez les autres fenêtres.");
        work = current.work;
        revision = current.revision;
        dirty = false;
        return current;
      }
    },
  };
}
