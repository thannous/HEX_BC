"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { sendFindDecision } from "@/lib/takeoff/item-table-client";
import { ITEM_REVIEW_LIMITS } from "@/lib/takeoff/item-table";
import { FIND_REASONS, type FindCommand, type FindsView, type UnlistedFind } from "@/lib/takeoff/unlisted-finds";

const coord = (f: UnlistedFind) => `${f.jobId}/${f.index}`;

export function FindSource({ find, decision }: { find: UnlistedFind; decision?: { projectId: string; id: string } }) {
  const query = decision && find.documentId ? `?${new URLSearchParams({ projectId: decision.projectId, decisionId: decision.id })}` : "";
  return <div className="min-w-0 space-y-1 whitespace-normal text-sm font-normal">
    <p>{find.planName} · page {find.page}</p>
    <p className="break-words text-muted-foreground">{find.evidence}</p>
    <a className="underline" target="_blank" rel="noreferrer"
      href={`/api/takeoff/jobs/${find.jobId}/vector-plans/${find.fileId}${query}#page=${find.page}`}>Voir le plan — page {find.page}</a>
  </div>;
}

const planHref = (find: UnlistedFind) => `/api/takeoff/jobs/${find.jobId}/vector-plans/${find.fileId}#page=${find.page}`;

/**
 * A find: its designation and its gestures, then where it was seen, then what the reading saw, whole — it is what the
 * person judges the find on, so it wraps rather than hide in a title. The plan's name is left out when every find comes
 * from the one plan the page shows: its page is enough.
 */
function FindLine({ find, select, actions, planShown }: { find: UnlistedFind; select: ReactNode; actions: ReactNode; planShown: boolean }) {
  return <li className="flex min-w-0 items-start gap-2 py-2">
    {select}
    <div className="min-w-0 flex-1">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <strong className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">{find.designation}</strong>
        {actions}
      </div>
      <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm text-muted-foreground">
        <span className="min-w-0 [overflow-wrap:anywhere]">{planShown ? `${find.planName} · page ${find.page}` : `page ${find.page}`}</span>
        <a className="shrink-0 text-primary underline underline-offset-2" target="_blank" rel="noreferrer"
          aria-label={`Voir le plan — page ${find.page}`} href={planHref(find)}>Voir le plan</a>
      </p>
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{find.evidence}</p>
    </div>
  </li>;
}

/** In a dialog, the find is judged as on the page: where it was seen and what the reading saw, whole. */
function FindSeen({ find }: { find: UnlistedFind }) {
  return <div className="space-y-1 text-sm text-muted-foreground [overflow-wrap:anywhere]">
    <p>{find.planName} · page {find.page}</p>
    <p>{find.evidence}</p>
  </div>;
}

/** Finds shown before the rest is unfolded: enough to judge the list, not so many that the table of items moves away. */
const FINDS_SHOWN = 5;

type Editor = { kind: "add" | "dismiss"; finds: UnlistedFind[]; revision: number; key: string };
type Section = Extract<FindCommand,{kind: "add"}>["entries"][number]["section"];

function AdditionFields({ find, sections, index }: { find: UnlistedFind; sections: FindsView["sections"]; index: number }) {
  const [choice,setChoice] = useState("default");
  return <fieldset className="min-w-0 space-y-2 rounded-tag border p-4">
    <legend className="px-1 text-sm font-medium">{find.designation}</legend>
    <FindSeen find={find} />
    <label className="block text-sm">Désignation<Input name={`label-${index}`} defaultValue={find.designation} required maxLength={4000} /></label>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="text-sm">Unité<Input name={`unit-${index}`} required maxLength={32} placeholder="u, m, m²…" /></label>
      <label className="text-sm">Section<NativeSelect name={`section-${index}`} value={choice} onChange={e => setChoice(e.target.value)}>
        <option value="default">Postes ajoutés</option>
        {sections.map(s => <option value={s.itemId} key={s.itemId}>{s.name}</option>)}
        <option value="new">Nouvelle section…</option>
      </NativeSelect></label>
    </div>
    {choice === "new" && <label className="block text-sm">Nom de la nouvelle section<Input required maxLength={120} name={`title-${index}`} /></label>}
  </fieldset>;
}

type FindActions = {
  projectId: string; planKey: string | null;
  /** The page shows one plan (its filter, or the affaire's only plan read). */
  onePlanShown?: boolean;
  refresh: (kind: FindCommand["kind"]) => Promise<unknown>;
  measure: (plan: string, name: string, items: string[]) => void;
};

// The table keys this component by member, project and scope. Only the receipt survives a gap between
// reads of two list revisions. Never keep the previous view, its write permission or an open editor.
export function UnlistedFinds({ view, ...actions }: FindActions & { view: FindsView | undefined }) {
  const issued = useRef(0);
  const [receipt, setReceipt] = useState({ order: 0, ids: [] as string[] });
  function beginAdd() {
    // An earlier editor can still receive its answer after a later add was confirmed.
    const order = ++issued.current;
    return (ids: string[]) => setReceipt(last => last.order > order ? last : { order, ids });
  }
  return view ? <CurrentFinds {...actions} view={view} added={receipt.ids} beginAdd={beginAdd} /> : null;
}

function CurrentFinds({ view, projectId, planKey, onePlanShown = false, refresh, measure, added, beginAdd }: FindActions & {
  view: FindsView; added: readonly string[]; beginAdd: () => (ids: string[]) => void;
}) {
  const inScope = (entry: { planKey: string }) => !planKey || planKey === entry.planKey;
  const finds = view.finds.filter(inScope);
  const dismissed = view.decisions.filter(d => !d.itemId && inScope(d));
  const [selected,setSelected] = useState<string[]>([]);
  const [editor,setEditor] = useState<Editor | null>(null);
  const [reason,setReason] = useState<keyof typeof FIND_REASONS>("outside_scope");
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const [message,setMessage] = useState("");
  const [showAll,setShowAll] = useState(false);
  const justAdded = view.canWrite && view.revisionId
    ? view.decisions.filter(d => d.itemId && added.includes(d.itemId) && inScope(d)) : [];
  const selectedFinds = finds.filter(find => selected.includes(coord(find)));
  function edit(kind: Editor["kind"], items: UnlistedFind[]) {
    setError("");
    setReason("outside_scope");
    setEditor({ kind, finds: items, key: crypto.randomUUID(), revision: view.revision });
  }
  async function save(command: FindCommand) {
    const confirmAdd = command.kind === "add" ? beginAdd() : null;
    setBusy(true);
    setError("");
    try {
      const result = await sendFindDecision(projectId,command);
      if (confirmAdd) {
        confirmAdd(result.itemIds);
        setSelected([]);
        setMessage(result.itemIds.length === 1 ? "Un poste ajouté à la liste. Aucune mesure lancée."
          : `${result.itemIds.length} postes ajoutés à la liste. Aucune mesure lancée.`);
      } else setMessage(command.kind === "undo" ? "Mise à l’écart annulée." : "Ouvrage écarté.");
      setEditor(null);
      await refresh(command.kind);
    } catch (cause) { setError(userErrorMessage(cause, "Impossible d’enregistrer la décision.")); }
    finally { setBusy(false); }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? "").trim();
    if (editor.kind === "dismiss") {
      const [find] = editor.finds;
      void save({ kind: "dismiss", jobId: find.jobId, index: find.index, intentKey: editor.key, reason,
        ...(reason === "other" && { detail: value("detail") }) });
    } else {
      const entries = editor.finds.map((find,i) => {
        const choice = value(`section-${i}`);
        const section: Section = choice === "default" ? { kind: "default" } : choice === "new"
          ? { kind: "new", title: value(`title-${i}`) } : { kind: "existing", itemId: choice };
        return { jobId: find.jobId, index: find.index, label: value(`label-${i}`), unit: value(`unit-${i}`), section };
      });
      void save({ kind: "add", expectedRevision: editor.revision, intentKey: editor.key, entries });
    }
  }
  const truncated = view.notices.filter(n => n.truncated && inScope(n));
  if (!finds.length && !dismissed.length && !view.notices.some(inScope) && !message && !justAdded.length) return null;
  // A ticked find stays shown when the list folds back, so the bulk gesture never acts on an unseen line.
  const planShown = !onePlanShown || new Set(finds.map((find) => find.planKey)).size > 1;
  const shown = showAll ? finds : finds.filter((find, index) => index < FINDS_SHOWN || selected.includes(coord(find)));
  const folded = finds.length - shown.length;
  return <section className="space-y-2 border-t border-border-subtle pt-6" id="ouvrages-hors-liste" aria-labelledby="titre-hors-liste">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="titre-hors-liste" className="text-md font-semibold">Ouvrages vus sur le plan, hors liste ({finds.length})</h3>
      {view.canWrite && selectedFinds.length > 0 && <Button size="sm" variant="outline" onClick={() => edit("add",selectedFinds)}>Ajouter les {selectedFinds.length} ouvrages à la liste</Button>}
    </div>
    {truncated.map((n,i) => <p key={i} className="text-sm text-warning">{n.planName} · liste incomplète : la lecture a vu d’autres ouvrages.</p>)}
    <ul className="divide-y divide-border-subtle">{shown.map(f => <FindLine key={coord(f)} find={f} planShown={planShown}
      select={view.canWrite ? <input type="checkbox" className="mt-2" aria-label={`Sélectionner l’ouvrage « ${f.designation} »`}
        checked={selected.includes(coord(f))} onChange={e => setSelected(e.target.checked ? [...selected,coord(f)] : selected.filter(id => id !== coord(f)))} /> : null}
      actions={view.canWrite ? <div className="flex shrink-0 items-center gap-1"><Button size="xs" variant="outline" onClick={() => edit("add",[f])}>Ajouter à la liste</Button>
        <RowActionsMenu name={f.designation} actions={[{ label: "Écarter", icon: <X />, onSelect: () => edit("dismiss",[f]) }]} /></div> : null} />)}</ul>
    {finds.length > FINDS_SHOWN && (folded > 0 || showAll) && <Button size="sm" variant="ghost" aria-expanded={showAll}
      onClick={() => setShowAll(!showAll)}>{showAll ? "Replier la liste des ouvrages" : `Afficher ${folded > 1 ? `les ${folded} autres ouvrages` : "l’autre ouvrage"}`}</Button>}
    {dismissed.length > 0 && <Disclosure label="Écartés" count={dismissed.length}>
      <ul className="divide-y divide-border-subtle">{dismissed.map(d => <li key={d.id} className="space-y-1 py-2"><strong>{d.designation}</strong>
        <FindSource find={d} decision={{ projectId, id: d.id }} />
        <p className="text-sm">{d.reason && FIND_REASONS[d.reason]}{d.detail && ` · ${d.detail}`} · {d.author} · {new Date(d.date).toLocaleString("fr-FR")}</p>
        {view.canWrite && <Button size="sm" variant="outline" disabled={busy} onClick={() => void save({ kind: "undo", decisionId: d.id })}>Annuler la mise à l’écart</Button>}
      </li>)}</ul></Disclosure>}
    {message && <p role="status" className="text-sm">{message}</p>}
    {[...new Set(justAdded.map(d => d.planKey))].map(plan => {
      const group = justAdded.filter(d => d.planKey === plan);
      return Array.from({ length: Math.ceil(group.length / ITEM_REVIEW_LIMITS.items) }, (_,index) => {
        const start = index * ITEM_REVIEW_LIMITS.items;
        const batch = group.slice(start,start + ITEM_REVIEW_LIMITS.items);
        return <Button key={`${plan}/${start}`} size="sm" variant="outline" onClick={() => measure(plan,batch[0].planName,batch.map(d => d.itemId!))}>
          Mesurer les postes ajoutés sur {batch[0].planName} ({group.length > batch.length ? `${start + 1}–${start + batch.length}` : batch.length})</Button>;
      });
    })}
    {error && !editor && <Alert variant="danger">{error}</Alert>}
    {view.canWrite && editor && <Dialog open onOpenChange={open => { if (!open && !busy) setEditor(null); }}>
      <DialogContent size="md"><DialogHeader><DialogTitle>{editor.kind === "add" ? "Ajouter à la liste" : "Écarter l’ouvrage"}</DialogTitle></DialogHeader>
        <form className="space-y-4" onSubmit={submit}>
          <div className="max-h-[55vh] space-y-2 overflow-y-auto">
            {editor.kind === "add" ? editor.finds.map((f,i) => <AdditionFields key={coord(f)} find={f} sections={view.sections} index={i} />)
              : <><p className="font-medium [overflow-wrap:anywhere]">{editor.finds[0].designation}</p>
                <FindSeen find={editor.finds[0]} /><label className="block text-sm">Motif<NativeSelect value={reason}
                onChange={e => setReason(e.target.value as typeof reason)}>{Object.entries(FIND_REASONS).map(([key,label]) => <option key={key} value={key}>{label}</option>)}</NativeSelect></label>
                {reason === "other" && <label className="block text-sm">Précisez le motif<Input name="detail" required maxLength={300} /></label>}</>}
          </div>
          {error && <Alert variant="danger">{error}</Alert>}
          <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={() => setEditor(null)}>Annuler</Button>
            <Button type="submit" disabled={busy}>{editor.kind === "add" ? "Confirmer l’ajout" : "Confirmer la mise à l’écart"}</Button></DialogFooter>
        </form>
      </DialogContent></Dialog>}
  </section>;
}
