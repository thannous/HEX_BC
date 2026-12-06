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
import { fetchUnlistedFinds, sendFindDecision } from "@/lib/takeoff/item-table-client";
import type { UnlistedFind } from "@/lib/takeoff/unlisted-finds";
import { FindMeasureDialog, type FindMeasureSelection } from "../item-table/FindMeasureDialog";
import { isTakeoffReadRefusal } from "../useTakeoffRequestActivity";

type Editor = { find: UnlistedFind; revision: number; intent: string };
type PendingMeasure = Omit<FindMeasureSelection, "revisionId"> & { find: UnlistedFind };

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
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saving, setSaving] = useState(false);
  const [addError, setAddError] = useState("");
  const [staleEditor, setStaleEditor] = useState(false);
  const [pending, setPending] = useState<PendingMeasure[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [selection, setSelection] = useState<FindMeasureSelection | null>(null);
  const [status, setStatus] = useState("");
  const [measureError, setMeasureError] = useState("");
  const submitting = useRef(false);

  const denied = isTakeoffReadRefusal(error);
  const finds = (denied ? [] : data?.finds ?? []).filter((find) => find.jobId === jobId && find.planKey === planKey
    && !pending.some((entry) => entry.find.index === find.index));

  async function prepareMeasure(entry: PendingMeasure) {
    setPreparing(true);
    setMeasureError("");
    try {
      const current = await mutate();
      if (!current?.canWrite || !current.revisionId) throw new Error("Impossible de relire la liste des postes.");
      setSelection({ plan: entry.plan, name: entry.name, items: entry.items, intent: entry.intent, revisionId: current.revisionId });
    } catch (cause) {
      setMeasureError(cause instanceof Error ? cause.message : "Impossible de préparer la mesure.");
    } finally {
      setPreparing(false);
    }
  }

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editor || submitting.current || staleEditor) return;
    const fields = new FormData(event.currentTarget);
    const label = String(fields.get("designation") ?? "").trim();
    const unit = String(fields.get("unit") ?? "").trim();
    if (!label || !unit) {
      setAddError("Renseignez une désignation et une unité.");
      return;
    }
    submitting.current = true;
    setSaving(true);
    setAddError("");
    setStatus("");
    try {
      const { find, intent, revision } = editor;
      const receipt = await sendFindDecision(projectId, {
        kind: "add", intentKey: intent, expectedRevision: revision,
        entries: [{ jobId: find.jobId, index: find.index, label, unit, section: { kind: "default" } }],
      });
      const entry = { find, plan: find.planKey, name: find.planName, items: receipt.itemIds, intent: crypto.randomUUID() };
      setPending((current) => [...current, entry]);
      setEditor(null);
      router.refresh();
      await prepareMeasure(entry);
    } catch (cause) {
      if (isTakeoffApiError(cause) && cause.status === 409) {
        setStaleEditor(true);
        const current = await mutate().catch(() => undefined);
        setAddError(current
          ? "La liste a changé. Fermez ce formulaire et ouvrez de nouveau l’ouvrage s’il est toujours proposé."
          : "La liste a changé. Fermez ce formulaire et actualisez la revue.");
      } else {
        setAddError(cause instanceof Error ? cause.message : "Impossible d’ajouter le poste.");
      }
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  const findings = finds.length > 0 || pending.length > 0 || isLoading || error || status ? (
    // Folded at first: the items to decide come first; the count says there is more to look at.
    <WorkspacePanel title="Ouvrages repérés" count={finds.length > 0 ? finds.length : undefined} defaultCollapsed
      bodyClassName={workspaceContent.body}>
      {isLoading ? <p role="status" className="text-xs text-muted-foreground">Chargement des ouvrages repérés…</p> : null}
      {error ? <Alert variant="danger">
        Impossible de lire les ouvrages repérés. <Button type="button" size="xs" variant="outline" onClick={() => void mutate()}>Réessayer</Button>
      </Alert> : null}
      {finds.length > 0 ? <ul className="m-0 flex list-none flex-col gap-4 p-0">
        {finds.map((find) => (
          <li key={find.index} className="flex min-w-0 flex-col gap-1">
            {/* Two lines before the cut: the end of a designation (its diameter) is often what sets it apart. */}
            <p className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere]" title={find.designation}>{find.designation}</p>
            <FindPlace find={find} />
            {data?.canWrite ? (
              <Button type="button" size="xs" variant="outline" className="mt-1 w-fit" disabled={saving || preparing}
                onClick={() => {
                  setAddError("");
                  setStaleEditor(false);
                  setEditor({ find, revision: data.revision, intent: crypto.randomUUID() });
                }}>Ajouter et mesurer</Button>
            ) : null}
          </li>
        ))}
      </ul> : null}
      {!denied ? pending.map((entry) => (
        <div key={entry.intent} className="flex min-w-0 flex-col gap-1">
          <p className="line-clamp-2 text-sm [overflow-wrap:anywhere]" title={`${entry.find.designation} · Poste ajouté`}>
            {`${entry.find.designation} · Poste ajouté`}
          </p>
          <FindPlace find={entry.find} />
          <Button type="button" size="xs" variant="outline" className="mt-1 w-fit" disabled={saving || preparing}
            onClick={() => void prepareMeasure(entry)}>Poursuivre la mesure</Button>
        </div>
      )) : null}
      {preparing ? <p role="status" className="text-xs text-muted-foreground">Préparation de la mesure…</p> : null}
      {measureError ? <Alert variant="danger">{measureError}</Alert> : null}
      {status ? <p role="status" className="text-xs">{status}</p> : null}
    </WorkspacePanel>
  ) : null;

  return <>
    {children(findings)}
    {editor && !denied ? (
      <Dialog open onOpenChange={(open) => { if (!open && !saving) setEditor(null); }}>
        <DialogContent size="sm" showCloseButton={!saving}>
          <DialogHeader>
            <DialogTitle>Ajouter et mesurer</DialogTitle>
            <DialogDescription>Ajoutez le poste à l’affaire, puis confirmez sa mesure sur le plan.</DialogDescription>
          </DialogHeader>
          <form onSubmit={add} className="space-y-4">
            <label className="block space-y-1 text-sm">
              <span>Désignation</span>
              <Input name="designation" defaultValue={editor.find.designation} required maxLength={4000} disabled={saving} />
            </label>
            <label className="block space-y-1 text-sm">
              <span>Unité</span>
              <Input name="unit" placeholder="u, m, m²…" required maxLength={32} disabled={saving} />
            </label>
            {addError ? <Alert variant="danger">{addError}</Alert> : null}
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={() => setEditor(null)}>Annuler</Button>
              <Button type="submit" disabled={saving || staleEditor}>{saving ? "Ajout en cours…" : "Ajouter le poste"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    ) : null}
    {selection && !denied ? (
      <FindMeasureDialog key={selection.intent} projectId={projectId} selection={selection} onClose={() => setSelection(null)}
        onSent={() => {
          setPending((current) => current.filter((entry) => entry.intent !== selection.intent));
          setSelection(null);
          setStatus("Mesure demandée.");
        }} />
    ) : null}
  </>;
}
