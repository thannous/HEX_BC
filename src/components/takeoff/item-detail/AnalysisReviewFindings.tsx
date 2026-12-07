"use client";

import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { OneLine } from "@/components/ui/one-line";
import { WorkspacePanel, workspaceContent } from "@/components/workspace";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { ITEM_REVIEW_LIMITS } from "@/lib/takeoff/item-table";
import { fetchUnlistedFinds, sendFindDecision } from "@/lib/takeoff/item-table-client";
import type { FindCommand, UnlistedFind } from "@/lib/takeoff/unlisted-finds";
import { FindMeasureDialog, type FindMeasureSelection } from "../item-table/FindMeasureDialog";
import { isTakeoffReadRefusal } from "../useTakeoffRequestActivity";

type AddCommand = Extract<FindCommand, { kind: "add" }>;
type Editor = { finds: UnlistedFind[]; open: boolean; error: string; stale: boolean } & (
  | { kind: "editing"; revision: number; intent: string }
  | { kind: "retry"; command: AddCommand }
);
type PendingMeasure = Omit<FindMeasureSelection, "revisionId"> & { finds: UnlistedFind[]; scope: string };

/**
 * Where a find was seen, in the panel's compact form: its plan and page as a link opening that page, then the sentence
 * that found it on one line (the whole sentence in its title).
 */
function FindPlace({ find }: { find: UnlistedFind }) {
  return (
    <>
      <a className="typo-data block w-fit max-w-full truncate text-primary underline underline-offset-2" target="_blank" rel="noreferrer"
        title={`Voir le plan — page ${find.page}`}
        href={`/api/takeoff/jobs/${find.jobId}/vector-plans/${find.fileId}#page=${find.page}`}>{find.planName} · page {find.page}</a>
      {find.evidence ? <OneLine as="p" className="text-xs text-muted-foreground">{find.evidence}</OneLine> : null}
    </>
  );
}

export function AnalysisReviewFindings({ projectId, viewerKey, jobId, planKey, children }: {
  projectId: string;
  viewerKey: string;
  jobId: string;
  planKey: string;
  children: (findings: ReactNode) => ReactNode;
}) {
  const router = useRouter();
  const { data, error, isLoading, mutate } = useSWR(
    ["unlisted-finds", viewerKey, projectId], () => fetchUnlistedFinds(projectId), { shouldRetryOnError: false },
  );
  const scope = JSON.stringify([viewerKey, projectId, jobId, planKey]);
  const [checked, setChecked] = useState<{ scope: string; indices: number[] } | null>(null);
  const [editors, setEditors] = useState(() => new Map<string, Editor>());
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState<PendingMeasure[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [selection, setSelection] = useState<(FindMeasureSelection & { scope: string }) | null>(null);
  const [status, setStatus] = useState("");
  const [measureError, setMeasureError] = useState("");
  const submitting = useRef(false);

  const denied = isTakeoffReadRefusal(error);
  const canWrite = Boolean(!denied && data?.canWrite);
  const editor = editors.get(scope);
  const retrying = editor?.kind === "retry";
  const pendingInScope = pending.filter((entry) => entry.scope === scope);
  const finds = (denied ? [] : data?.finds ?? []).filter((find) => find.jobId === jobId && find.planKey === planKey
    && !pendingInScope.some((entry) => entry.finds.some((added) => added.index === find.index)));
  const selectedFinds = checked?.scope === scope ? finds.filter((find) => checked.indices.includes(find.index)) : [];
  const selectedIndices = new Set(selectedFinds.map((find) => find.index));
  const selectionFull = selectedFinds.length >= ITEM_REVIEW_LIMITS.items;
  const allSelected = selectedFinds.length === Math.min(finds.length, ITEM_REVIEW_LIMITS.items);
  const busy = saving || preparing || retrying;

  function updateEditor(editor: Editor | undefined) {
    setEditors((current) => {
      const editors = new Map(current);
      if (editor) editors.set(scope, editor);
      else editors.delete(scope);
      return editors;
    });
  }

  function openEditor(works: UnlistedFind[]) {
    if (!data?.canWrite || denied || busy || !works.length) return;
    updateEditor({ kind: "editing", open: true, error: "", stale: false, finds: works, revision: data.revision, intent: crypto.randomUUID() });
  }

  function closeEditor() {
    updateEditor(editor?.kind === "retry" && !editor.stale ? { ...editor, open: false } : undefined);
  }

  async function prepareMeasure(entry: PendingMeasure) {
    setPreparing(true);
    setMeasureError("");
    try {
      const current = await mutate();
      if (!current?.canWrite || !current.revisionId) throw new Error("Impossible de relire la liste des postes.");
      setSelection({ scope: entry.scope, plan: entry.plan, name: entry.name, items: entry.items, intent: entry.intent, revisionId: current.revisionId });
    } catch (cause) {
      setMeasureError(cause instanceof Error ? cause.message : "Impossible de préparer la mesure.");
    } finally {
      setPreparing(false);
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || !canWrite || submitting.current || editor.stale) return;
    const fields = new FormData(event.currentTarget);
    const command: AddCommand = editor.kind === "retry" ? editor.command : {
      kind: "add", intentKey: editor.intent, expectedRevision: editor.revision,
      entries: editor.finds.map((find) => ({
        jobId: find.jobId, index: find.index,
        label: String(fields.get(`designation-${find.index}`) ?? "").trim(),
        unit: String(fields.get(`unit-${find.index}`) ?? "").trim(),
        section: { kind: "default" },
      })),
    };
    if (command.entries.some(({ label, unit }) => !label || !unit)) {
      updateEditor({ ...editor, error: "Renseignez une désignation et une unité pour chaque poste." });
      return;
    }
    submitting.current = true;
    setSaving(true);
    updateEditor({ ...editor, error: "" });
    setStatus("");
    const receipt = await sendFindDecision(projectId, command).catch(async (cause: unknown) => {
      const responseStatus = isTakeoffApiError(cause) ? cause.status : 0;
      if (responseStatus === 409) {
        const current = await mutate().catch(() => undefined);
        const error = current
          ? "La liste a changé. Fermez ce formulaire et sélectionnez de nouveau les ouvrages encore proposés."
          : "La liste a changé. Fermez ce formulaire et actualisez la revue.";
        updateEditor({ ...editor, stale: true, error });
      } else {
        const error = cause instanceof Error ? cause.message : "Impossible d’ajouter les postes.";
        if (responseStatus < 400 || responseStatus === 408 || responseStatus >= 500) {
          updateEditor({ ...editor, kind: "retry", command, error });
        } else {
          updateEditor({ ...editor, error });
        }
      }
      return null;
    });
    submitting.current = false;
    setSaving(false);
    if (receipt) {
      const added = editor.finds;
      const entry = { scope, finds: added, plan: planKey, name: added[0].planName, items: receipt.itemIds, intent: crypto.randomUUID() };
      setPending((current) => [...current, entry]);
      const addedIndices = new Set(added.map((find) => find.index));
      setChecked((current) => current?.scope === scope ? { scope, indices: current.indices.filter((index) => !addedIndices.has(index)) } : current);
      updateEditor(undefined);
      router.refresh();
      await prepareMeasure(entry);
    }
  }

  const findings = finds.length > 0 || pendingInScope.length > 0 || retrying || isLoading || error || status ? (
    // Folded at first: the items to decide come first; the count says there is more to look at.
    <WorkspacePanel title="Ouvrages repérés" count={finds.length > 0 ? finds.length : undefined} defaultCollapsed
      bodyClassName={workspaceContent.body}>
      {isLoading ? <p role="status" className="text-xs text-muted-foreground">Chargement des ouvrages repérés…</p> : null}
      {error ? <Alert variant="danger">
        Impossible de lire les ouvrages repérés. <Button type="button" size="xs" variant="outline" onClick={() => void mutate()}>Réessayer</Button>
      </Alert> : null}
      {canWrite && editor?.kind === "retry" && !editor.open ? (
        <Button type="button" size="xs" variant="outline" className="w-fit" onClick={() => updateEditor({ ...editor, open: true })}>Reprendre l’ajout</Button>
      ) : null}
      {canWrite && finds.length > 1 ? (
        <div className="flex flex-col items-start gap-2">
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" className="size-4 shrink-0" checked={allSelected} disabled={busy}
              ref={(input) => { if (input) input.indeterminate = !allSelected && selectedFinds.length > 0; }}
              onChange={(event) => {
                const indices = event.target.checked
                  ? [...new Set([...selectedIndices, ...finds.map((find) => find.index)])].slice(0, ITEM_REVIEW_LIMITS.items)
                  : [];
                setChecked({ scope, indices });
              }} />
            {finds.length > ITEM_REVIEW_LIMITS.items
              ? `Sélectionner jusqu’à ${ITEM_REVIEW_LIMITS.items.toLocaleString("fr-FR")} ouvrages` : "Tout sélectionner"}
          </label>
          <Button type="button" size="xs" variant="outline" className="w-fit"
            disabled={!selectedFinds.length || busy} onClick={() => openEditor(selectedFinds)}>
            {selectedFinds.length ? `Ajouter et mesurer (${selectedFinds.length})` : "Ajouter et mesurer la sélection"}
          </Button>
        </div>
      ) : null}
      {canWrite && selectionFull && finds.length > selectedFinds.length ? (
        <p role="status" className="text-xs text-muted-foreground">Limite de {ITEM_REVIEW_LIMITS.items} ouvrages par mesure.</p>
      ) : null}
      {finds.length > 0 ? <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {finds.map((find) => (
          <li key={find.index} className="flex min-w-0 items-start gap-2">
            {canWrite && finds.length > 1 ? (
              <input type="checkbox" className="mt-1 size-4 shrink-0"
                aria-label={`Sélectionner l’ouvrage « ${find.designation} »`} checked={selectedIndices.has(find.index)}
                disabled={busy || (selectionFull && !selectedIndices.has(find.index))}
                onChange={(event) => {
                  const indices = event.target.checked ? [...selectedIndices, find.index] : [...selectedIndices].filter((index) => index !== find.index);
                  setChecked({ scope, indices });
                }} />
            ) : null}
            <div className="flex min-w-0 flex-col gap-1">
              {/* Two lines before the cut: the end of a designation (its diameter) is often what sets it apart. */}
              <p className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]" title={find.designation}>{find.designation}</p>
              <FindPlace find={find} />
              {canWrite ? (
                <Button type="button" size="xs" variant="outline" className="mt-1 w-fit" disabled={busy}
                  onClick={() => openEditor([find])}>Ajouter et mesurer</Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul> : null}
      {!denied ? pendingInScope.map((entry) => (
        <div key={entry.intent} className="flex min-w-0 flex-col gap-1">
          <p className="text-sm font-medium">{entry.finds.length === 1 ? "Poste ajouté" : `${entry.finds.length} postes ajoutés`}</p>
          <ul className="m-0 list-none space-y-2 p-0">
            {entry.finds.map((find) => (
              <li key={find.index} className="min-w-0 space-y-1">
                <p className="line-clamp-2 text-sm [overflow-wrap:anywhere]" title={find.designation}>{find.designation}</p>
                <FindPlace find={find} />
              </li>
            ))}
          </ul>
          {canWrite ? (
            <Button type="button" size="xs" variant="outline" className="mt-1 w-fit" disabled={saving || preparing}
              onClick={() => void prepareMeasure(entry)}>Poursuivre la mesure</Button>
          ) : null}
        </div>
      )) : null}
      {preparing ? <p role="status" className="text-xs text-muted-foreground">Préparation de la mesure…</p> : null}
      {measureError ? <Alert variant="danger">{measureError}</Alert> : null}
      {status ? <p role="status" className="text-xs">{status}</p> : null}
    </WorkspacePanel>
  ) : null;

  return <>
    {children(findings)}
    {editor?.open && canWrite ? (
      <Dialog open onOpenChange={(open) => { if (!open && !saving) closeEditor(); }}>
        <DialogContent size={editor.finds.length === 1 ? "sm" : "md"} showCloseButton={!saving && !retrying}>
          <DialogHeader>
            <DialogTitle>Ajouter et mesurer</DialogTitle>
            <DialogDescription>{editor.finds.length === 1
              ? "Ajoutez le poste à l’affaire, puis confirmez sa mesure sur le plan."
              : `Ajoutez les ${editor.finds.length} postes à l’affaire, puis confirmez leur mesure groupée sur le plan.`}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={add} className="space-y-4">
            {editor.finds.map((find, index) => (
              <fieldset key={find.index} disabled={saving || retrying || editor.stale} className="min-w-0 space-y-2 rounded-tag border p-4">
                <legend className="px-1 text-sm font-medium [overflow-wrap:anywhere]">{find.designation}</legend>
                <label className="block space-y-1 text-sm">
                  <span>Désignation</span>
                  <Input name={`designation-${find.index}`} defaultValue={editor.kind === "retry" ? editor.command.entries[index].label : find.designation} required maxLength={4000} />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>Unité</span>
                  <Input name={`unit-${find.index}`} defaultValue={editor.kind === "retry" ? editor.command.entries[index].unit : undefined}
                    placeholder="u, m, m²…" required maxLength={32} />
                </label>
              </fieldset>
            ))}
            {editor.error ? <Alert variant="danger">{editor.error}</Alert> : null}
            {retrying && !editor.stale ? <p className="text-sm">L’ajout reste à confirmer. Réessayez pour renvoyer la même demande.</p> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={closeEditor}>{retrying ? "Fermer" : "Annuler"}</Button>
              <Button type="submit" disabled={saving || editor.stale}>
                {saving ? "Ajout en cours…" : retrying ? "Réessayer l’ajout"
                  : editor.finds.length === 1 ? "Ajouter le poste" : `Ajouter les ${editor.finds.length} postes`}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    ) : null}
    {selection?.scope === scope && canWrite ? (
      <FindMeasureDialog key={selection.intent} projectId={projectId} selection={selection} onClose={() => setSelection(null)}
        onSent={() => {
          setPending((current) => current.filter((entry) => entry.intent !== selection.intent));
          setSelection(null);
          setStatus("Mesure demandée.");
        }} />
    ) : null}
  </>;
}
