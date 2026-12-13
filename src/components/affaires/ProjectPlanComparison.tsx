"use client";

import { useMemo, useRef, useState } from "react";

import { savePlanComparisonAction } from "@/app/dashboard/affaires/[projectId]/plans/_actions/comparison";
import { PlanComparisonPosts } from "@/components/affaires/PlanComparisonPosts";
import { PlanPdfComparison, PlanPdfSingle, type ComparisonPdf } from "@/components/affaires/PlanRevisionComparison";
import { LeaveImportGuard } from "@/components/products/costing-workbook/LeaveImportGuard";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { useIsHydrated } from "@/hooks/useIsHydrated";
import { suggestPlanPairs, type ComparisonFile, type ComparisonProof, type ComparisonRow,
  type ComparisonSelection,
} from "@/lib/affaires/plan-set-comparison";
import type { loadPlanComparison } from "@/lib/affaires/plan-set-comparison-server";
import { labelledPlanFile } from "@/lib/takeoff/plan-index-label";

type Data = Awaited<ReturnType<typeof loadPlanComparison>>;
type View = { beforeId: string | null; afterId: string | null; before: number; after: number };

function comparisonPdf(file: ComparisonFile): ComparisonPdf {
  const url = `/api/takeoff/plan-sets/${file.setId}/files/${file.id}?include_download_url=1`;
  return {
    url, label: file.name,
    async resolveUrl() {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("Plan indisponible.");
      const result = await response.json() as { data?: { plan_file?: { download_url?: string | null; file_size_bytes?: number | null } } };
      const signed = result.data?.plan_file?.download_url;
      if (!signed) throw new Error("Plan indisponible.");
      return { url: signed, bytes: result.data?.plan_file?.file_size_bytes ?? null };
    },
  };
}

function sheetView(beforeId: string | null, afterId: string | null): View {
  return { beforeId, afterId, before: 1, after: 1 };
}

export function ProjectPlanComparison({ projectId, selection, data, canEdit }: {
  projectId: string; selection: ComparisonSelection; data: Data; canEdit: boolean;
}) {
  const hydrated = useIsHydrated();
  const [draft, setDraft] = useState(data.draft);
  const [saved, setSaved] = useState(data.draft);
  const [revision, setRevision] = useState(data.revision);
  const [saving, setSaving] = useState(false);
  const [formDirty, setFormDirty] = useState(false);
  const [notice, setNotice] = useState<{ error?: string; saved?: boolean }>({});
  const [proof, setProof] = useState<ComparisonProof | null>(null);
  const [viewGeneration, setViewGeneration] = useState(0);
  const reader = useRef<HTMLElement>(null);

  const before = data.before;
  const after = data.after;
  const beforeById = useMemo(() => new Map(before.map(file => [file.id, file])), [before]);
  const afterById = useMemo(() => new Map(after.map(file => [file.id, file])), [after]);
  const pairs = useMemo(() => {
    const fixed = new Map(draft.pairings.map(pair => [pair.beforeId, pair.afterId]));
    if (selection.referenceFileId && selection.revisedFileId) {
      return new Map([[selection.referenceFileId, selection.revisedFileId]]);
    }
    const reserved = new Set(fixed.values());
    const suggested = suggestPlanPairs(before.filter(file => !fixed.has(file.id)), after.filter(file => !reserved.has(file.id)));
    return new Map([...suggested.map(pair => [pair.beforeId, pair.afterId] as const), ...fixed]);
  }, [before, after, draft.pairings, selection.referenceFileId, selection.revisedFileId]);
  const paired = new Set(pairs.values());
  const [view, setView] = useState(() => sheetView(before[0]?.id ?? null, pairs.get(before[0]?.id) ?? null));
  const old = view.beforeId ? beforeById.get(view.beforeId) : undefined;
  const revised = view.afterId ? afterById.get(view.afterId) : undefined;
  const editable = canEdit && !saving;
  const dirty = saved !== draft;
  const absence = draft.partial ? "Non reçue ou à rapprocher" : "Sans correspondance";

  function browse(next: View) {
    setProof(null);
    setView(next);
  }
  function showProof(next: ComparisonProof) {
    setView({ beforeId: next.before?.fileId ?? null, before: next.before?.page ?? 1, afterId: next.after.fileId, after: next.after.page });
    setProof(next);
    setViewGeneration(generation => generation + 1);
    reader.current?.scrollIntoView({ block: "start" });
    reader.current?.focus({ preventScroll: true });
  }
  function chooseMatch(beforeId: string, value: string) {
    const afterId = value || null;
    setDraft(current => ({ ...current, pairings: [
      ...current.pairings.filter(pair => pair.beforeId !== beforeId && (!afterId || pair.afterId !== afterId)),
      { beforeId, afterId },
    ] }));
    browse(sheetView(beforeId, afterId));
  }
  function putRow(row: ComparisonRow) {
    setDraft(current => {
      const rows = current.rows.some(existing => existing.id === row.id)
        ? current.rows.map(existing => existing.id === row.id ? row : existing)
        : [...current.rows, row];
      return { ...current, rows };
    });
  }
  async function save() {
    setSaving(true);
    setNotice({});
    try {
      const result = await savePlanComparisonAction(projectId, { selection, sourceKey: data.sourceKey, revision, draft });
      if ("error" in result) setNotice({ error: result.error });
      else {
        setRevision(result.revision);
        setSaved(draft);
        setNotice({ saved: true });
      }
    } catch {
      setNotice({ error: "Impossible d’enregistrer la comparaison. Les modifications restent affichées." });
    } finally {
      setSaving(false);
    }
  }

  // A native checkbox can toggle before React receives the change. Keep the
  // server-rendered controls disabled until their handlers are attached.
  return <fieldset aria-label="Comparaison des plans" disabled={!hydrated} className="grid min-w-0 gap-4">
    <LeaveImportGuard warn={dirty || formDirty} guardLinks={dirty || formDirty} title="Quitter sans enregistrer ?"
      description="Les modifications de cette comparaison seront perdues si vous quittez maintenant." />
    <div className="flex flex-wrap items-end gap-4">
      <label className="grid gap-1 text-sm font-medium">Contenu du jeu révisé
        <NativeSelect value={draft.partial ? "partial" : "complete"} disabled={!editable}
          onChange={event => {
            const partial = event.currentTarget.value === "partial";
            setDraft(current => ({ ...current, partial }));
          }}>
          <option value="partial">Envoi partiel</option><option value="complete">Jeu complet</option>
        </NativeSelect>
      </label>
      <label className="flex min-h-9 items-center gap-2 text-sm">
        <input type="checkbox" checked={draft.referenceConfirmed} disabled={!editable || draft.rows.length > 0}
          onChange={event => {
            const referenceConfirmed = event.currentTarget.checked;
            setProof(null);
            setDraft(current => ({ ...current, referenceConfirmed }));
          }} />
        Ces indices ont servi au devis accepté
      </label>
      {editable && !draft.referenceConfirmed && <p className="text-sm text-muted-foreground">Cochez la case après vérification pour pouvoir relever des écarts.</p>}
    </div>
    <section className="grid min-w-0 gap-4 md:grid-cols-[minmax(12rem,1fr)_minmax(0,3fr)]" aria-label="Comparaison des feuilles">
      <aside className="min-w-0 rounded-card border p-4">
        <h2 className="font-semibold">Feuilles</h2>
        <ul className="mt-2 grid gap-1">
          {before.map(file => {
            const afterId = pairs.get(file.id) ?? null;
            const match = afterId ? afterById.get(afterId) : undefined;
            return <li key={file.id}>
              <Button variant={file.id === view.beforeId ? "outline" : "ghost"} aria-pressed={file.id === view.beforeId}
                className="h-auto min-h-11 w-full justify-start py-2 text-left whitespace-normal"
                onClick={() => browse(sheetView(file.id, afterId))}>
                <span className="min-w-0 break-words">
                  <span className="block">{labelledPlanFile(file.name)}</span>
                  <span className="block text-xs text-muted-foreground">{proof?.before?.fileId === file.id && proof.after.fileId === afterId
                    ? `p. ${proof.before.page} → p. ${proof.after.page} · Calage confirmé`
                    : !match ? absence : file.hash && file.hash === match.hash ? "PDF identique" : "À superposer"}</span>
                </span>
              </Button>
            </li>;
          })}
          {after.filter(file => !paired.has(file.id)).map(file => (
            <li key={file.id}>
              <Button variant={!view.beforeId && file.id === view.afterId ? "outline" : "ghost"} aria-pressed={!view.beforeId && file.id === view.afterId}
                className="h-auto min-h-11 w-full justify-start py-2 text-left whitespace-normal"
                onClick={() => browse(sheetView(null, file.id))}>
                <span className="min-w-0 break-words"><span className="block">{file.name}</span><span className="block text-xs text-muted-foreground">Sans feuille de référence</span></span>
              </Button>
            </li>
          ))}
        </ul>
      </aside>
      <section ref={reader} tabIndex={-1} aria-labelledby="plan-comparison-reader" className="grid min-w-0 content-start gap-2 rounded-card border p-4">
        <h2 id="plan-comparison-reader" className="sr-only">Lecteur de comparaison</h2>
        {old && !selection.referenceFileId ? <label className="flex flex-wrap items-center gap-2 text-sm font-medium">Feuille PDF correspondante
          <NativeSelect size="sm" wrapperClassName="flex-1 basis-44" value={revised?.id ?? ""} disabled={!editable}
            onChange={event => chooseMatch(old.id, event.target.value)}>
            <option value="">{absence}</option>
            {after.map(file => <option key={file.id} value={file.id}>{labelledPlanFile(file.name)}</option>)}
          </NativeSelect>
        </label> : null}
        {old && revised ? <PlanPdfComparison key={`${old.id}/${revised.id}/${viewGeneration}`}
          previous={comparisonPdf(old)} current={comparisonPdf(revised)} review={{
            before: view.before, after: view.after, initialAnchors: proof?.anchors ?? null, confirmed: Boolean(proof),
            onPages: (before, after) => browse({ ...view, before, after }),
            onInvalidate: () => setProof(null),
            onConfirm: editable && draft.referenceConfirmed ? (before, after, anchors) => setProof({
              before: { fileId: old.id, page: before }, after: { fileId: revised.id, page: after }, anchors,
            }) : undefined,
          }} />
          : old ? <>
            <p className="text-sm text-muted-foreground">{absence}. Vérifiez la correspondance avant de relever un retrait.</p>
            <PlanPdfSingle key={old.id} pdf={comparisonPdf(old)} page={view.before}
              onPage={before => browse({ ...view, before })} />
          </> : revised ? <PlanPdfSingle key={revised.id} pdf={comparisonPdf(revised)} page={view.after}
            onPage={after => browse({ ...view, after })}
            onConfirm={editable && draft.referenceConfirmed ? () => setProof({
              before: null, after: { fileId: revised.id, page: view.after }, anchors: null,
            }) : undefined} /> : null}
      </section>
    </section>
    <PlanComparisonPosts rows={draft.rows} lines={data.lineItems} files={[...before, ...after]} currency={data.currency}
      exportContext={{ ...data.labels, partial: draft.partial, unmatched: before.filter(file => !pairs.get(file.id)).length }}
      proof={proof} readOnly={!editable} canExport={!dirty && !formDirty} onRow={putRow} onProof={showProof} onFormDirty={setFormDirty} />
    {canEdit ? <div className="flex flex-wrap items-center gap-4">
      <Button disabled={!dirty || formDirty || saving} onClick={save}>Enregistrer la comparaison</Button>
      <p role="status" className="text-sm text-muted-foreground">{saving ? "Enregistrement…" : formDirty ? "Validez la saisie du poste" : dirty ? "Modifications à enregistrer" : notice.saved ? "Comparaison enregistrée" : ""}</p>
      {notice.error ? <p role="alert" className="text-sm text-danger">{notice.error}</p> : null}
    </div> : null}
  </fieldset>;
}
