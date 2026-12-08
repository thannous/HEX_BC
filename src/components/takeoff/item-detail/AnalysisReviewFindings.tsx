"use client";

import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import useSWR from "swr";

import { uiString } from "@/components/i18n/ui-copy";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { WorkspacePanel, workspaceContent } from "@/components/workspace";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { foundArticleQualifiers, proposeFoundArticles } from "@/lib/takeoff/found-articles";
import { ITEM_REVIEW_LIMITS } from "@/lib/takeoff/item-table";
import { fetchUnlistedFinds, sendFindDecision } from "@/lib/takeoff/item-table-client";
import type { FindCommand, UnlistedFind } from "@/lib/takeoff/unlisted-finds";
import { FindMeasureDialog, type FindMeasureSelection } from "../item-table/FindMeasureDialog";
import { isTakeoffReadRefusal } from "../useTakeoffRequestActivity";
import { usePlanPageTurner } from "./planPageTurner";
import { useReviewFindingsWindow } from "./reviewFindingsWindow";
import { SaveFindsTemplate } from "./SaveFindsTemplate";

type AddCommand = Extract<FindCommand, { kind: "add" }>;
type Article = { id: string; label: string; unit: string };
type ArticleGroup = { find: UnlistedFind; articles: Article[] };
type Editor = { groups: ArticleGroup[]; open: boolean; error: string; stale: boolean } & (
  | { kind: "editing"; revision: number; intent: string }
  | { kind: "retry"; command: AddCommand }
);
type PendingMeasure = Omit<FindMeasureSelection, "revisionId"> & {
  articles: { find: UnlistedFind; id: string; label: string }[];
  scope: string;
};

/**
 * Where a find was seen, in the panel's compact form: its plan and page, turning the plan beside the list to that page
 * when it shows that copy (a find has no coordinates: the page is all the reading gave), with the PDF a click away in a
 * new tab; otherwise the plan and page open the PDF, as before. Then the sentence that found it on one line, with the
 * full evidence in a tooltip.
 */
function FindPlace({ find }: { find: UnlistedFind }) {
  const turner = usePlanPageTurner();
  const href = `/api/takeoff/jobs/${find.jobId}/vector-plans/${find.fileId}#page=${find.page}`;
  const target = { jobId: find.jobId, fileId: find.fileId, page: find.page };
  return (
    <>
      {turner?.shows(target) ? (
        <span className="flex max-w-full items-baseline gap-2">
          <Button variant="link" size="xs" className="typo-data h-auto min-w-0 truncate p-0" onClick={() => turner.turn(target)}>
            {find.planName} · page {find.page}
          </Button>
          <a className="typo-data shrink-0 text-muted-foreground underline underline-offset-2" target="_blank" rel="noreferrer"
            aria-label={uiString("Ouvrir le PDF de {plan}, page {page}, dans un nouvel onglet")
              .replace("{plan}", find.planName).replace("{page}", String(find.page))} href={href}>PDF</a>
        </span>
      ) : (
        <a className="typo-data block w-fit max-w-full truncate text-primary underline underline-offset-2" target="_blank" rel="noreferrer"
          title={`Voir le plan — page ${find.page}`} href={href}>{find.planName} · page {find.page}</a>
      )}
      {find.evidence ? (
        <Tooltip>
          <TooltipTrigger render={<span tabIndex={0} />}
            className="block min-w-0 cursor-help truncate rounded-tag text-xs text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">
            {find.evidence}
          </TooltipTrigger>
          <TooltipContent align="start" className="max-w-[min(24rem,calc(100vw-2rem))] [overflow-wrap:anywhere]">
            {find.evidence}
          </TooltipContent>
        </Tooltip>
      ) : null}
    </>
  );
}

/** The panel itself: a window of the screen that lays it as one (the detail from 64rem), else folded by its own heading. */
function FindingsPanel({ count, children }: { count: number | undefined; children: ReactNode }) {
  const held = useReviewFindingsWindow();
  return (
    <WorkspacePanel title="Autres ouvrages repérés" id={held?.id} control={held?.control} count={count} defaultCollapsed
      bodyClassName={workspaceContent.body}>
      {children}
    </WorkspacePanel>
  );
}

export function AnalysisReviewFindings({ projectId, viewerKey, jobId, planKey, children }: {
  projectId: string;
  viewerKey: string;
  jobId: string;
  planKey: string;
  /** The panel, and how many ouvrages it lists (what the button of its window counts). */
  children: (findings: ReactNode, count: number) => ReactNode;
}) {
  const router = useRouter();
  const { data, error, isLoading, mutate } = useSWR(
    ["unlisted-finds", viewerKey, projectId], () => fetchUnlistedFinds(projectId), { shouldRetryOnError: false },
  );
  const scope = JSON.stringify([viewerKey, projectId, jobId, planKey]);
  const [checked, setChecked] = useState<{ scope: string; indices: number[] } | null>(null);
  const [editors, setEditors] = useState(() => new Map<string, Editor>());
  const [saving, setSaving] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [pending, setPending] = useState<PendingMeasure[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [selection, setSelection] = useState<(FindMeasureSelection & { scope: string }) | null>(null);
  const [status, setStatus] = useState("");
  const [measureError, setMeasureError] = useState("");
  const formId = useId();
  const submitting = useRef(false);
  const articleToFocus = useRef<string | null>(null);

  const denied = isTakeoffReadRefusal(error);
  const canWrite = Boolean(!denied && data?.canWrite);
  const editor = editors.get(scope);
  const retrying = editor?.kind === "retry";
  const entries: AddCommand["entries"] = editor?.groups.flatMap(({ find, articles }) => articles.map((article, index) => {
    const label = article.label.trim();
    const qualifiers = foundArticleQualifiers(label);
    return {
      jobId: find.jobId, index: find.index, label, unit: article.unit.trim(), section: { kind: "default" },
      ...(articles.length > 1 ? { article: index + 1 } : {}),
      ...(qualifiers ? { qualifiers } : {}),
    };
  })) ?? [];
  const articleCount = entries.length;
  const articleLimit = ITEM_REVIEW_LIMITS.items;
  const locked = saving || retrying || editor?.stale;
  const pendingInScope = pending.filter((entry) => entry.scope === scope);
  const finds = (denied ? [] : data?.finds ?? []).filter((find) => find.jobId === jobId && find.planKey === planKey
    && !pendingInScope.some((entry) => entry.articles.some((added) => added.find.index === find.index)));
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
    const groups = works.map((find) => ({
      find,
      articles: proposeFoundArticles(find.designation).map((article) => ({ ...article, id: crypto.randomUUID() })),
    }));
    updateEditor({ kind: "editing", open: true, error: "", stale: false, groups, revision: data.revision, intent: crypto.randomUUID() });
  }

  function closeEditor() {
    updateEditor(editor?.kind === "retry" && !editor.stale ? { ...editor, open: false } : undefined);
  }

  function updateArticles(group: ArticleGroup, articles: Article[]) {
    if (editor?.kind !== "editing" || locked) return;
    updateEditor({ ...editor, groups: editor.groups.map((current) => current === group ? { ...group, articles } : current) });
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
    if (!editor || !canWrite || submitting.current || savingTemplate || editor.stale || articleCount > articleLimit) return;
    const command: AddCommand = editor.kind === "retry" ? editor.command : {
      kind: "add", intentKey: editor.intent, expectedRevision: editor.revision, entries,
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
      const { groups } = editor;
      const articles = groups.flatMap(({ find, articles }) => articles.map(({ id, label }) => ({ find, id, label: label.trim() })));
      const entry = { scope, articles, plan: planKey, name: groups[0].find.planName, items: receipt.itemIds, intent: crypto.randomUUID() };
      setPending((current) => [...current, entry]);
      const addedIndices = new Set(groups.map(({ find }) => find.index));
      setChecked((current) => current?.scope === scope ? { scope, indices: current.indices.filter((index) => !addedIndices.has(index)) } : current);
      updateEditor(undefined);
      router.refresh();
      await prepareMeasure(entry);
    }
  }

  const findings = finds.length > 0 || pendingInScope.length > 0 || retrying || isLoading || error || status ? (
    // Folded at first: the items to decide come first; the count says there is more to look at.
    <FindingsPanel count={finds.length > 0 ? finds.length : undefined}>
      {isLoading ? <p role="status" className="text-xs text-muted-foreground">Chargement des autres ouvrages repérés…</p> : null}
      {error ? <Alert variant="danger">
        Impossible de lire les autres ouvrages repérés. <Button type="button" size="xs" variant="outline" onClick={() => void mutate()}>Réessayer</Button>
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
          <p className="text-sm font-medium">{entry.articles.length === 1 ? "Poste ajouté" : `${entry.articles.length} postes ajoutés`}</p>
          <ul className="m-0 list-none space-y-2 p-0">
            {entry.articles.map(({ find, id, label }) => (
              <li key={id} className="min-w-0 space-y-1">
                <p className="line-clamp-2 text-sm [overflow-wrap:anywhere]" title={label}>{label}</p>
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
    </FindingsPanel>
  ) : null;

  return <>
    {children(findings, finds.length)}
    {editor?.open && canWrite ? (
      <Dialog open onOpenChange={(open) => { if (!open && !saving && !savingTemplate) closeEditor(); }}>
        <DialogContent size={articleCount === 1 ? "sm" : "md"} showCloseButton={!saving && !savingTemplate && !retrying}>
          <DialogHeader>
            <DialogTitle>Ajouter et mesurer</DialogTitle>
            <DialogDescription>{articleCount === 1
              ? "Ajoutez le poste à l’affaire, puis confirmez sa mesure sur le plan."
              : `Ajoutez les ${articleCount} postes à l’affaire, puis confirmez leur mesure groupée sur le plan.`}
            </DialogDescription>
          </DialogHeader>
          <form id={formId} onSubmit={add} className="space-y-4">
            {editor.groups.map((group) => (
              <fieldset key={group.find.index} disabled={locked || savingTemplate} className="min-w-0 space-y-2 rounded-tag border p-4">
                <legend className="px-1 text-sm font-medium [overflow-wrap:anywhere]">{group.find.designation}</legend>
                {group.articles.map((article, index) => (
                  <div key={article.id} role="group" aria-label={`Article ${index + 1}`}
                    className="grid items-start gap-2 sm:grid-cols-[minmax(0,1fr)_6rem]">
                    <label className="block space-y-1 text-sm">
                      <span>Désignation</span>
                      <Input value={article.label} required maxLength={4000}
                        ref={(input) => {
                          if (input && articleToFocus.current === article.id) {
                            articleToFocus.current = null;
                            input.focus();
                          }
                        }}
                        onChange={(event) => updateArticles(group, group.articles.map((row) =>
                          row.id === article.id ? { ...row, label: event.target.value } : row))} />
                    </label>
                    <label className="block space-y-1 text-sm">
                      <span>Unité</span>
                      <Input value={article.unit} placeholder="u, m, m²…" required maxLength={32}
                        onChange={(event) => updateArticles(group, group.articles.map((row) =>
                          row.id === article.id ? { ...row, unit: event.target.value } : row))} />
                    </label>
                    {group.articles.length > 1 && !locked ? (
                      <Button type="button" size="xs" variant="ghost" className="w-fit sm:col-span-2"
                        onClick={() => {
                          articleToFocus.current = (group.articles[index + 1] ?? group.articles[index - 1]).id;
                          updateArticles(group, group.articles.filter((row) => row.id !== article.id));
                        }}>Retirer l’article</Button>
                    ) : null}
                  </div>
                ))}
                {!locked ? (
                  <Button type="button" size="xs" variant="outline" disabled={articleCount >= articleLimit}
                    onClick={() => {
                      const id = crypto.randomUUID();
                      articleToFocus.current = id;
                      updateArticles(group, [...group.articles, { id, label: "", unit: group.articles[0].unit }]);
                    }}>Ajouter un article</Button>
                ) : null}
              </fieldset>
            ))}
            {articleCount > articleLimit ? <Alert variant="danger">
              Limite de {articleLimit.toLocaleString("fr-FR")} articles par mesure. Retirez des articles ou réduisez la sélection.
            </Alert> : null}
            {editor.error ? <Alert variant="danger">{editor.error}</Alert> : null}
            {retrying && !editor.stale ? <p className="text-sm">L’ajout reste à confirmer. Réessayez pour renvoyer la même demande.</p> : null}
          </form>
          {editor.kind === "editing" ? <SaveFindsTemplate key={editor.intent} viewerKey={viewerKey}
            lines={entries.map(({ label, unit, qualifiers }) => ({ label, unit, ...(qualifiers ? { qualifiers } : {}) }))}
            disabled={locked} onSavingChange={setSavingTemplate} /> : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={saving || savingTemplate} onClick={closeEditor}>{retrying ? "Fermer" : "Annuler"}</Button>
            <Button type="submit" form={formId} disabled={saving || savingTemplate || editor.stale || articleCount > articleLimit}>
              {saving ? "Ajout en cours…" : retrying ? "Réessayer l’ajout"
                : articleCount === 1 ? "Ajouter le poste" : `Ajouter les ${articleCount} postes`}
            </Button>
          </DialogFooter>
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
