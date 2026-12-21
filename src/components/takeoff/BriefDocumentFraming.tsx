"use client";

import { useProfileKeyCeiling } from "@/components/ai/useProfileKeyCeiling";
import { type ReactNode, useId, useRef, useState } from "react";
import { assistTakeoffPreparationAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { allowedDocumentRoles, applyDocumentRoles, currentDocumentRole, protectedRole, readingRole, roleLabels, type BriefDocumentRole } from "@/lib/takeoff/brief-document-roles";
import { takeoffPreparationSchema, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { attachTakeoffPreparationAssistanceProvenance, type TakeoffPreparationAssistance } from "@/lib/takeoff/preparation-assistance";
import { getUnresolvedPlanRevisionIds } from "./TakeoffPreparationFields";

type Preview = {
  basis: string;
  answer: TakeoffPreparationAssistance;
  choices: Record<string, BriefDocumentRole>;
  applied: ReadonlySet<string>;
};

export type FramingOptions = {
  projectId: string;
  sourceFingerprint: string;
  briefUpdatedAt: string;
  draft: TakeoffPreparation;
  sources: TakeoffPreparationSource[];
  save: () => Promise<number | null>;
  disabled: boolean;
  onChange: (draft: TakeoffPreparation) => TakeoffPreparation;
};

export function BriefDocumentFraming({ options, visible, children }: {
  options: FramingOptions;
  visible: ReadonlySet<string>;
  children: (render?: (id: string) => ReactNode) => ReactNode;
}) {
  const { projectId, draft, sources, save, disabled, onChange, sourceFingerprint, briefUpdatedAt } = options;
  const offer = useProfileKeyCeiling("generationOrDocument");
  const hint = useId();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const selected = sources.filter(source => source.active && source.source_version && readingRole(source));
  if (!selected.some(source => readingRole(source) === "measure")) return children();
  const ids = selected.map(source => source.document_id);
  function previewBasis(current = draft, selectedIds = ids) {
    const scope = takeoffPreparationSchema.shape.scope.safeParse(current.scope);
    return JSON.stringify([projectId, sourceFingerprint, briefUpdatedAt, scope.success ? scope.data : current.scope,
      selectedIds, current.sources.map(s => [s.document_id, s.document_name, s.active, s.confirmed, s.source_version, s.pages,
        s.drawing_view, s.plan_scope, s.saved_plan_areas, s.alternate_of, s.page_triage]), current.plan_revision_decisions, current.conventions.calibration]);
  }
  const stale = preview !== null && previewBasis() !== preview.basis;
  const proposal = !stale && preview?.answer.document_roles;
  const rows = proposal && preview ? proposal.rows.filter(row => !preview.applied.has(row.document_id)).map(row => ({ ...row, role: preview.choices[row.document_id] ?? row.role })) : [];
  // An invisible row must never be edited by a filtered application. Keep its actual
  // role when validating that at least one measurable plan remains in the whole request.
  function proposedChange(ids: ReadonlySet<string>) {
    if (!rows.length) return null;
    const scoped = selected.map((source): typeof rows[number] => {
      const row = rows.find(item => item.document_id === source.document_id);
      if (row && ids.has(source.document_id)) return row;
      return { document_id: source.document_id, role: currentDocumentRole(draft, source) ?? "review", explanation: "" };
    });
    const edits = new Set(Object.keys(preview?.choices ?? {}).filter(id => ids.has(id)));
    return applyDocumentRoles(draft, selected, scoped, edits);
  }
  const offered = rows.filter(row => visible.has(row.document_id));
  const next = offered.length ? proposedChange(visible) : null;
  function apply(change: TakeoffPreparation | null, targets: typeof rows) {
    if (!change || disabled || busy || !preview || !proposal) return;
    const complete = targets.length === rows.length;
    const original = complete && !preview.applied.size && rows.every((row, i) => row.role === proposal.rows[i].role);
    const updated = onChange(original ? attachTakeoffPreparationAssistanceProvenance(change, preview.answer, proposal.id) : change);
    if (complete) setPreview(null);
    else {
      // Only our own edit can advance the preview. Outside edits still invalidate the whole proposal.
      const applied = new Set([...preview.applied, ...targets.map(row => row.document_id)]);
      const remainingIds = ids.filter(id => change.sources.some(s => s.document_id === id && s.active));
      setPreview({ ...preview, applied, basis: previewBasis(updated, remainingIds) });
    }
    setNotice(complete ? "Rôles appliqués au brouillon. Vérifiez les périmètres et tracez les zones demandées."
      : "Choix appliqué au brouillon. Les autres suggestions restent à relire.");
  }
  const hold = selected.length > 80 ? "Réduisez la sélection à 80 documents pour proposer un cadrage."
    : getUnresolvedPlanRevisionIds(draft).size ? "Réglez les conflits de versions dans Plans à lire avant de demander un cadrage." : "";

  async function propose() {
    const instruction = draft.scope.instruction;
    if (pending.current || disabled || hold || !instruction) return;
    pending.current = true;
    setBusy(true);
    setPreview(null);
    setNotice("");
    try {
      const basis = previewBasis();
      const expectedRevision = await save();
      const answer = unwrapTakeoffActionResult(await assistTakeoffPreparationAction({
        projectId, expectedRevision, ...(offer && { offerId: offer.offerId }), briefReview: { documentIds: ids, sourceFingerprint, briefUpdatedAt, instruction },
      }));
      if (answer.document_roles && answer.status === "available") setPreview({ answer, basis, choices: {}, applied: new Set() });
      else setNotice(answer.message);
    } catch (error) {
      setNotice(error instanceof TakeoffActionError ? error.message : "Cadrage indisponible. Vous pouvez choisir les pièces dans Plans à lire.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <><div className="mt-2 grid min-w-0 gap-2 border-t border-border pt-2">
    {offer && <p className="text-sm text-muted-foreground">{offer.notice}</p>}
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button type="button" size="sm" variant="outline" aria-describedby={hint}
        disabled={disabled || busy || Boolean(hold)} onClick={propose}>
        {busy ? "Lecture du brief…" : "Proposer les rôles avec l’IA"}
      </Button>
      <p id={hint} className="min-w-0 flex-1 basis-64 text-xs text-muted-foreground">
        {hold || "Le brouillon est enregistré avant l’analyse du brief et des informations sur les pièces. Aucun PDF envoyé. Appel facturé si votre profil utilise une clé API."}
      </p>
    </div>
    <div role="status">
      {stale ? "La sélection ou le périmètre a changé. Redemandez une proposition."
        : notice || (proposal ? "Proposition à relire. Aucun rôle n’a encore été appliqué." : "")}
    </div>
    {preview && proposal && <fieldset className="grid min-w-0 gap-2" disabled={disabled || busy}>
      <legend className="mb-1 font-semibold">Rôle des documents pour ce métré</legend>
      <p className="text-xs text-muted-foreground">Une référence est lue sans comptage. Une pièce exclue reste dans le dossier. Pour une zone, vous gardez la main sur le tracé.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={!next} onClick={() => apply(next, offered)}>
          {offered.length === rows.length ? "Appliquer au brouillon" : `Appliquer aux pièces affichées (${offered.length})`}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setPreview(null)}>Ignorer</Button>
        {!next && <p className="text-sm text-warning">{!offered.length ? "Aucune suggestion affichée."
          : offered.some(row => row.role === "review") ? "Précisez le rôle de chaque pièce." : "Gardez au moins un plan à mesurer."}</p>}
      </div>
    </fieldset>}
  </div>
  {children(id => {
    if (!preview || !proposal) return null;
    const row = rows.find(item => item.document_id === id);
    if (!row) return null;
    const source = selected.find(s => s.document_id === row.document_id);
    const role = source && readingRole(source);
    if (!role || !source) return null;
    const locked = protectedRole(draft, source);
    const single = proposedChange(new Set([id]));
    return <fieldset disabled={disabled || busy} className="flex min-w-0 flex-wrap items-center gap-2 border-t border-border pt-2">
      <div className="min-w-0 flex-1 basis-64">
        <label htmlFor={hint + source.document_id} className="font-medium text-primary">Suggestion IA <span className="sr-only">pour {source.document_name}</span></label>
        <p className="text-xs text-muted-foreground wrap-anywhere">{row.explanation}</p>
        {locked && locked !== row.explanation && <p className="text-xs">{locked}</p>}
      </div>
      <NativeSelect id={hint + source.document_id} className="w-full sm:w-auto" value={row.role}
        onChange={event => setPreview({ ...preview, choices: { ...preview.choices,
          [row.document_id]: event.target.value as BriefDocumentRole } })}>
        <option value="review">{roleLabels.review}</option>
        {allowedDocumentRoles(draft, source).map(option => <option key={option} value={option}>{roleLabels[option]}</option>)}
      </NativeSelect>

      <Button type="button" size="sm" variant="outline" aria-label={`Appliquer la suggestion de ${source.document_name}`}
        disabled={!single} onClick={() => apply(single, [row])}>Appliquer ici</Button>
    </fieldset>;
  })}
  </>;
}
