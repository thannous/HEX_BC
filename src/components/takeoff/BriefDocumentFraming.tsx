"use client";

import { useProfileKeyCeiling } from "@/components/ai/useProfileKeyCeiling";
import { useId, useRef, useState } from "react";
import { assistTakeoffPreparationAction } from "@/app/dashboard/affaires/_actions/takeoff-preparation";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { TakeoffActionError, unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { allowedDocumentRoles, applyDocumentRoles, protectedRole, readingRole, roleLabels, type BriefDocumentRole } from "@/lib/takeoff/brief-document-roles";
import { takeoffPreparationSchema, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { attachTakeoffPreparationAssistanceProvenance, type TakeoffPreparationAssistance } from "@/lib/takeoff/preparation-assistance";
import { getUnresolvedPlanRevisionIds } from "./TakeoffPreparationFields";

type Preview = {
  basis: string;
  answer: TakeoffPreparationAssistance;
  choices: Record<string, BriefDocumentRole>;
};

export function BriefDocumentFraming({ projectId, draft, sources, save, disabled, onChange, sourceFingerprint, briefUpdatedAt }: {
  projectId: string;
  sourceFingerprint: string;
  briefUpdatedAt: string;
  draft: TakeoffPreparation;
  sources: TakeoffPreparationSource[];
  save: () => Promise<number | null>;
  disabled: boolean;
  onChange: (draft: TakeoffPreparation) => void;
}) {
  const offer = useProfileKeyCeiling("generationOrDocument");
  const hint = useId();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const selected = sources.filter(source => source.active && source.source_version && readingRole(source));
  if (!selected.some(source => readingRole(source) === "measure")) return null;
  const ids = selected.map(source => source.document_id);
  function previewBasis() {
    const scope = takeoffPreparationSchema.shape.scope.safeParse(draft.scope);
    return JSON.stringify([projectId, sourceFingerprint, briefUpdatedAt, scope.success ? scope.data : draft.scope,
      ids, draft.sources.map(s => [s.document_id, s.document_name, s.active, s.confirmed, s.source_version, s.pages,
        s.drawing_view, s.plan_scope, s.saved_plan_areas, s.alternate_of, s.page_triage]), draft.plan_revision_decisions, draft.conventions.calibration]);
  }
  const stale = preview !== null && previewBasis() !== preview.basis;
  const proposal = !stale && preview?.answer.document_roles;
  const rows = proposal && preview ? proposal.rows.map(row => ({ ...row, role: preview.choices[row.document_id] ?? row.role })) : [];
  const next = rows.length ? applyDocumentRoles(draft, selected, rows, new Set(Object.keys(preview?.choices ?? {}))) : null;
  const hold = selected.length > 80 ? "Réduisez la sélection à 80 documents pour proposer un cadrage."
    : getUnresolvedPlanRevisionIds(draft).size ? "Réglez les conflits de versions dans Mes documents avant de demander un cadrage." : "";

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
      if (answer.document_roles && answer.status === "available") setPreview({ answer, basis, choices: {} });
      else setNotice(answer.message);
    } catch (error) {
      setNotice(error instanceof TakeoffActionError ? error.message : "Cadrage indisponible. Vous pouvez choisir les pièces dans Mes documents.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <div className="mt-2 grid min-w-0 gap-2 border-t border-border pt-2">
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
      {rows.map(row => {
        const source = selected.find(s => s.document_id === row.document_id);
        const role = source && readingRole(source);
        if (!role || !source) return null;
        const locked = protectedRole(draft, source);
        return <div key={row.document_id} className="flex min-w-0 flex-wrap items-center gap-2 border-t border-border pt-2">
          <div className="min-w-0 flex-1 basis-64">
            <label htmlFor={hint + source.document_id} className="font-medium wrap-anywhere">{source.document_name}</label>
            <p className="text-xs text-muted-foreground wrap-anywhere">{row.explanation}</p>
            {locked && locked !== row.explanation && <p className="text-xs">{locked}</p>}
          </div>
          <NativeSelect id={hint + source.document_id} className="w-full sm:w-auto" value={row.role}
            onChange={event => setPreview({ ...preview, choices: { ...preview.choices,
              [row.document_id]: event.target.value as BriefDocumentRole } })}>
            <option value="review">{roleLabels.review}</option>
            {allowedDocumentRoles(draft, source).map(option => <option key={option} value={option}>{roleLabels[option]}</option>)}
          </NativeSelect>
        </div>;
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" size="sm" disabled={!next} onClick={() => {
          if (!next || disabled) return;
          const corrected = rows.some((row, i) => row.role !== proposal.rows[i].role);
          onChange(corrected ? next : attachTakeoffPreparationAssistanceProvenance(next, preview.answer, proposal.id));
          setPreview(null);
          setNotice("Rôles appliqués au brouillon. Vérifiez les périmètres et tracez les zones demandées.");
        }}>Appliquer au brouillon</Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setPreview(null)}>Ignorer</Button>
        {!next && <p className="text-sm text-warning">{rows.some(row => row.role === "review")
          ? "Précisez le rôle de chaque pièce." : "Gardez au moins un plan à mesurer."}</p>}
      </div>
    </fieldset>}
  </div>;
}
