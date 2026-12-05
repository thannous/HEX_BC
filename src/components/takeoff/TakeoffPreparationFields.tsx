"use client";

import { useEffect, useId, useState, type ChangeEvent } from "react";
import Link from "next/link";

import { TakeoffCalibrationReferencePicker } from "@/components/takeoff/TakeoffCalibrationReferencePicker";
import { TakeoffPreparationSourcePreview } from "@/components/takeoff/TakeoffPreparationSourcePreview";
import { TakeoffPreparationQuestionInput } from "@/components/takeoff/TakeoffPreparationQuestionInput";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NumberedItems } from "@/components/ui/numbered-items";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { reconcileTakeoffPageTriageStatuses } from "@/lib/takeoff/page-triage";
import { findPlanRevisionConflicts, getDeclaredPlanReference, hasCyclicPlanRevisionDecisions, type PlanRevisionDecision } from "@/lib/takeoff/plan-revision-identity";
import { DEFAULT_DOSSIER_SCOPE_INCLUSION, getDeducedPlanCandidates } from "@/lib/takeoff/preparation-from-dossier";
import { orderTakeoffPreparationQuestions } from "@/lib/takeoff/preparation-assistance";
import { changeTakeoffObjective, getTakeoffObjectives, getUnresolvedRevisionReading,
  TAKEOFF_OBJECTIVE_DETAILS, TAKEOFF_OBJECTIVE_QUALIFICATIONS, TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES,
  TAKEOFF_PREPARATION_OBJECTIVES, TAKEOFF_SPECIFIC_OBJECTIVES, type TakeoffObjective, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import { planReadingReservationReach, planReadingRole, type PlanReadingReservationReach } from "@/lib/takeoff/plan-reading-inputs";
import { dimensionSpan } from "@/lib/takeoff/vectors/scale";

/**
 * What a piece is for in the takeoff (TI-775), from the reading rule (M653-02): a piece a reading measures is used to
 * measure; of a reference (the CCTP) a reading receives the technical prescription alone; the DPGF, which no reading
 * receives, is compared with after once imported (the piece alone promises nothing).
 */
export function sourceRole(kind: TakeoffPreparation["sources"][number]["kind"]) {
  const role = planReadingRole(kind);
  if (role === "measured") return "Utilisé pour mesurer";
  if (role === "reference") return "Seule sa prescription technique est transmise au lecteur de plans.";
  return role === null && kind === "dpgf" ? "Utilisée après la mesure pour comparer, une fois importée. Non transmise au lecteur de plans." : null;
}

/** Under a reservation the reader of plans is not told (`planReadingReservationReach`), why. */
const RESERVATION_NOT_TOLD: Record<Exclude<PlanReadingReservationReach, "told">, string> = {
  piece_not_read: "Non transmise au lecteur de plans, réponse comprise : elle est rattachée à une pièce qu’aucune lecture ne reçoit (DPGF ou annexe), réservée à la comparaison ou au membre.",
  piece_missing: "Non transmise au lecteur de plans, réponse comprise : la pièce à laquelle elle est rattachée n’est plus dans la préparation.",
  content_withheld: "Non transmise au lecteur de plans, réponse comprise : elle est rattachée au CCTP, et sa question ou sa réponse porte une quantité, un prix ou un nombre que le lecteur ne reçoit pas.",
};

export type PreparationSourceOption = TakeoffPreparation["sources"][number] & {
  plan_set_id?: string | null;
  file_path?: string | null;
  page_count?: number | null;
};

type Props = {
  draft: TakeoffPreparation;
  onChange: (draft: TakeoffPreparation) => void;
  step: number;
  projectId: string;
  availableSources: PreparationSourceOption[];
  effectiveSources?: PreparationSourceOption[];
  orderedQuestionIds?: string[];
  showOptions?: boolean;
  estimateVersionId?: string | null;
  /** No version before the send: only « Analyse et revue uniquement » can be chosen. */
  analysisOnly?: boolean;
};

export function ListField({ label, values, onChange, multiline = false, placeholder = "Séparez les valeurs par une virgule" }: {
  label: string; values: string[]; onChange: (values: string[]) => void; multiline?: boolean; placeholder?: string;
}) {
  const id = useId();
  const [text, setText] = useState(values.join(", "));
  useEffect(() => {
    const parsed = text.split(",").map((value) => value.trim()).filter(Boolean);
    if (JSON.stringify(parsed) !== JSON.stringify(values)) setText(values.join(", "));
  }, [text, values]);
  const field = { id, value: text, onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setText(event.target.value); onChange(event.target.value.split(",").map((value) => value.trim()).filter(Boolean)); }, placeholder };
  return <label htmlFor={id} className="block space-y-1 text-sm font-medium">
    <span>{label}</span>
    {multiline ? <Textarea {...field} rows={3} /> : <Input {...field} />}
  </label>;
}

export function PagesField({ name, pages, onChange }: { name: string; pages: number[]; onChange: (pages: number[]) => void }) {
  const errorId = useId();
  const [text, setText] = useState(pages.join(", "));
  const parse = (value: string) => value.trim() === "" ? [] : value.split(",").map((part) => /^\s*[1-9]\d*\s*$/.test(part) ? Number(part) : -1);
  const invalid = parse(text).some((page) => page < 1);
  useEffect(() => { if (JSON.stringify(parse(text)) !== JSON.stringify(pages)) setText(pages.join(", ")); }, [pages, text]);
  return <label className="space-y-1 text-sm"><span>Pages</span><Input aria-label={`Pages de ${name}`} aria-invalid={invalid} aria-describedby={invalid ? errorId : undefined} value={text} placeholder="Toutes les pages" onChange={(event) => { setText(event.target.value); onChange(parse(event.target.value)); }} />{invalid && <span id={errorId} className="block text-xs text-danger">Indiquez des pages entières positives séparées par des virgules. Aucune page invalide ne sera ignorée.</span>}</label>;
}

export function PreparationConfirmation({ label, accessibleLabel, checked, onChange }: { label: string; accessibleLabel?: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="flex items-start gap-2 rounded-control border border-border bg-surface-subtle p-4 text-sm">
    <input type="checkbox" aria-label={accessibleLabel} className="mt-1 size-4" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    <span>{label}</span>
  </label>;
}

export function OptionalNumber({ label, value, onChange, min = 0 }: { label: string; value: number | null; min?: number; onChange: (value: number | null) => void }) {
  const id = useId();
  return <label htmlFor={id} className="block space-y-1 text-sm font-medium"><span>{label}</span>
    <Input id={id} type="number" step="any" min={min} value={value ?? ""} onChange={(event) => onChange(event.target.value === "" ? null : Number(event.target.value))} placeholder="Inconnu" />
  </label>;
}

/** A change to one source reopens its confirmation; `dropAlternate` lets an unticked copy stop standing for another. */
export function changePreparationSource(draft: TakeoffPreparation, documentId: string,
  patch: Partial<TakeoffPreparation["sources"][number]>, { dropAlternate = false }: { dropAlternate?: boolean } = {}): TakeoffPreparation {
  return { ...draft, sources: draft.sources.map((source) => source.document_id === documentId ? reconcileTakeoffPageTriageStatuses({
    ...source, ...patch,
    ...(dropAlternate && patch.active === false && { alternate_of: undefined }),
    ...(patch.pages ? { pages_before_deduplication: undefined } : {}), confirmed: false,
  }) : source) };
}

/**
 * A piece the dossier no longer holds (or a file uploaded for an earlier launch) can leave the preparation; the
 * version it set aside comes back, so nothing is left out unseen.
 */
export function removePreparationSource(draft: TakeoffPreparation, documentId: string): TakeoffPreparation {
  const calibration = draft.conventions.calibration?.document_id === documentId;
  return {
    ...draft,
    sources: draft.sources.filter((source) => source.document_id !== documentId).map((source) => {
      if (source.alternate_of !== documentId) return source;
      const restored = { ...source, active: true };
      delete restored.alternate_of;
      return restored;
    }),
    plan_revision_decisions: (draft.plan_revision_decisions ?? []).filter(({ left, right }) => left.document_id !== documentId && right.document_id !== documentId),
    conventions: calibration ? { ...draft.conventions, calibration: null, confirmed: false } : draft.conventions,
  };
}

/** True when the piece cannot be read for this preparation any more: it is offered for removal instead of a preview. */
export function isPreparationSourceOutOfDossier(draft: TakeoffPreparation, source: TakeoffPreparation["sources"][number], availableIds: ReadonlySet<string>) {
  return (Boolean(draft.provenance) && source.document_id.startsWith("upload:")) || (!source.document_id.startsWith("upload:") && !availableIds.has(source.document_id));
}

export function SourceOutOfDossier({ source, onRemove }: { source: TakeoffPreparation["sources"][number]; onRemove: () => void }) {
  return <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
    <p>{source.document_id.startsWith("upload:") ? "Fichier téléversé indisponible dans le dossier." : "Cette pièce n’est plus dans le dossier."}</p>
    <button type="button" className="font-medium text-primary underline" aria-label={`Retirer ${source.document_name} de la préparation`} onClick={onRemove}>Retirer de la préparation</button>
  </div>;
}

/** The title-block index differs from the retained one: the member keeps one or the other. */
export function RevisionReadingChoice({ source, onChange }: {
  source: TakeoffPreparation["sources"][number];
  onChange: (patch: Partial<TakeoffPreparation["sources"][number]>) => void;
}) {
  return <div className="space-y-1 rounded-control border border-warning p-2 text-sm">
    <p>Le cartouche indique l’indice {source.plan_identity?.revision}, la préparation retient l’indice {source.revision}.</p>
    <div className="flex flex-wrap gap-4">
      <button type="button" className="font-medium text-primary underline" onClick={() => onChange({ revision_reading_settled: source.plan_identity?.revision ?? undefined })}>Garder l’indice {source.revision}</button>
      <button type="button" className="font-medium text-primary underline" onClick={() => onChange({ revision: source.plan_identity?.revision ?? null, revision_reading_settled: source.plan_identity?.revision ?? undefined })}>Retenir l’indice {source.plan_identity?.revision}</button>
    </div>
  </div>;
}

/** The plans of a pair whose version is still to choose: their source cannot be ticked or unticked meanwhile. */
export function getUnresolvedPlanRevisionIds(draft: TakeoffPreparation) {
  const pairs = findPlanRevisionConflicts(getDeducedPlanCandidates(draft.sources), draft.plan_revision_decisions ?? []);
  return new Set(pairs.flatMap(([left, right]) => [left.document_id, right.document_id]));
}

/** « Quelle version retenir ? » for each pair of plans that may be two versions of one plan. */
export function PlanRevisionChoices({ draft, onChange, projectId }: { draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void; projectId: string }) {
  const candidates = getDeducedPlanCandidates(draft.sources);
  const revisionPairs = findPlanRevisionConflicts(candidates, []);
  const samePair = (decision: PlanRevisionDecision, left: PreparationSourceOption, right: PreparationSourceOption) =>
    decision.left.document_id === left.document_id && decision.right.document_id === right.document_id;
  const discards = (decision: PlanRevisionDecision, documentId: string) =>
    (decision.choice === "left" && decision.right.document_id === documentId) || (decision.choice === "right" && decision.left.document_id === documentId);
  const chooseRevision = (left: PreparationSourceOption, right: PreparationSourceOption, choice: PlanRevisionDecision["choice"]) => {
    if (!left.content_hash || !right.content_hash) return;
    const next: PlanRevisionDecision = {
      left: { document_id: left.document_id, content_hash: left.content_hash },
      right: { document_id: right.document_id, content_hash: right.content_hash }, choice,
    };
    let existing = (draft.plan_revision_decisions ?? []).filter((decision) => !samePair(decision, left, right) && !samePair(decision, right, left));
    // Choices that would discard every version of a plan: retaining this one reopens those that discarded it.
    const retained = choice === "left" ? left.document_id : choice === "right" ? right.document_id : null;
    if (retained && hasCyclicPlanRevisionDecisions(candidates, [...existing, next])) {
      existing = existing.filter((decision) => !discards(decision, retained));
    }
    onChange({ ...draft, plan_revision_decisions: [...existing, next],
      sources: draft.sources.map((source) => source.document_id === left.document_id || source.document_id === right.document_id
        ? { ...source, confirmed: false } : source) });
  };
  return <>{revisionPairs.map(([left, right]) => {
    const previous = draft.plan_revision_decisions?.find((decision) => samePair(decision, left, right) &&
      decision.left.content_hash === left.content_hash && decision.right.content_hash === right.content_hash)?.choice;
    return <fieldset key={`${left.document_id}:${right.document_id}`} className="space-y-4 rounded-control border border-warning p-4">
      <legend className="px-1 text-sm font-semibold">Quelle version retenir ?</legend>
      {[left, right].map((source) => <div key={source.document_id} className="space-y-1 text-sm">
        <p>{source.document_name}{source.revision ? ` · indice ${source.revision}` : " · indice inconnu"}</p>
        <TakeoffPreparationSourcePreview projectId={projectId} documentId={source.document_id} name={source.document_name} page={source.pages[0]} />
        <button type="button" aria-pressed={previous === (source === left ? "left" : "right")} className="font-medium text-primary underline" onClick={() => chooseRevision(left, right, source === left ? "left" : "right")}>Retenir {source.document_name}</button>
      </div>)}
      <button type="button" aria-pressed={previous === "distinct"} className="text-sm font-medium text-primary underline" onClick={() => chooseRevision(left, right, "distinct")}>Ce sont deux plans distincts</button>
    </fieldset>;
  })}</>;
}

/** The plan, page, reference length and span of a calibration, typed without pointing it. */
export function ManualCalibrationFields({ draft, onChange, onSourceChange }: {
  draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void; onSourceChange?: () => void;
}) {
  const id = useId();
  const calibration = draft.conventions.calibration;
  const changeCalibration = (patch: Partial<NonNullable<TakeoffPreparation["conventions"]["calibration"]>>) => onChange({ ...draft, conventions: { ...draft.conventions,
    calibration: { document_id: null, page: null, reference_length: null, reference_unit: null, measured_span: null, measured_span_unit: null, ...calibration, ...patch }, confirmed: false } });
  const changeCalibrationSource = (patch: { document_id: string | null } | { page: number | null }) => {
    onSourceChange?.();
    changeCalibration({ ...patch, ...(calibration?.reference_line ? { reference_line: undefined, measured_span: null, measured_span_unit: null } : {}) });
  };
  return <>
    <label htmlFor={`${id}-calibration-source`} className="block space-y-1 text-sm"><span>Plan de calibration</span><NativeSelect id={`${id}-calibration-source`} value={calibration?.document_id ?? ""} onChange={(event) => changeCalibrationSource({ document_id: event.target.value || null })}><option value="">Choisir une pièce active</option>{draft.sources.filter((source) => source.active && source.kind === "plan").map((source) => <option key={source.document_id} value={source.document_id}>{source.document_name}</option>)}</NativeSelect></label>
    <div className="grid gap-4 sm:grid-cols-2">
      <OptionalNumber label="Page de calibration" min={1} value={calibration?.page ?? null} onChange={(value) => changeCalibrationSource({ page: value })} />
      <OptionalNumber label="Longueur de référence" value={calibration?.reference_length ?? null} onChange={(value) => changeCalibration({ reference_length: value })} />
      <label className="block space-y-1 text-sm"><span>Unité de la référence</span><NativeSelect value={calibration?.reference_unit ?? ""} onChange={(event) => changeCalibration({ reference_unit: event.target.value as "m" | "cm" | "mm" || null })}><option value="">À préciser</option><option value="m">Mètres</option><option value="cm">Centimètres</option><option value="mm">Millimètres</option></NativeSelect></label>
      {!calibration?.reference_line && <>
        <label className="block space-y-1 text-sm"><span>Unité de portée sur le plan</span><NativeSelect value={calibration?.measured_span_unit ?? ""} onChange={(event) => changeCalibration({ measured_span_unit: event.target.value as "pdf_points" | "paper_mm" || null })}><option value="">À préciser</option><option value="pdf_points">Points PDF du document original</option><option value="paper_mm">Millimètres sur le plan à 100 %</option></NativeSelect></label>
        <OptionalNumber label={`Portée mesurée sur le plan${calibration?.measured_span_unit === "pdf_points" ? " (points PDF)" : calibration?.measured_span_unit === "paper_mm" ? " (mm à 100 %)" : ""}`} value={calibration?.measured_span ?? null} onChange={(value) => changeCalibration({ measured_span: value })} />
      </>}
    </div>
  </>;
}

/** Deductions, waste, rounding and packaging, required by purchase quantities. */
export function PurchaseConventionsFields({ draft, onChange, focusId }: { draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void; focusId?: string }) {
  const purchase = draft.conventions.purchase;
  const change = (patch: Partial<NonNullable<TakeoffPreparation["conventions"]["purchase"]>>) => onChange({ ...draft, conventions: { ...draft.conventions,
    purchase: { deductions: purchase?.deductions ?? "", waste_percent: purchase?.waste_percent ?? null, rounding: purchase?.rounding ?? "", packaging: purchase?.packaging ?? "", ...patch }, confirmed: false } });
  return <fieldset id={focusId} tabIndex={focusId ? -1 : undefined} className="space-y-4 rounded-control border border-border p-4 outline-none focus-visible:ring-2 focus-visible:ring-primary"><legend className="px-1 text-sm font-medium">Conventions d&apos;achat</legend>
    <label className="block space-y-1 text-sm"><span>Déductions</span><Input value={purchase?.deductions ?? ""} onChange={(event) => change({ deductions: event.target.value })} /></label>
    <OptionalNumber label="Pertes (%)" value={purchase?.waste_percent ?? null} onChange={(value) => change({ waste_percent: value })} />
    <label className="block space-y-1 text-sm"><span>Arrondi d&apos;achat</span><Input value={purchase?.rounding ?? ""} onChange={(event) => change({ rounding: event.target.value })} /></label>
    <label className="block space-y-1 text-sm"><span>Conditionnement</span><Input value={purchase?.packaging ?? ""} onChange={(event) => change({ packaging: event.target.value })} /></label>
  </fieldset>;
}

/** Each open question of the preparation with its answer, owner and decision. */
export function PreparationUnknownFields({ draft, onChange, projectId, availableSources, orderedQuestionIds, effectiveSources = draft.sources }: {
  draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void; projectId: string;
  availableSources: PreparationSourceOption[]; orderedQuestionIds: string[];
  /** The sources the launch sends: a piece kept out of them tells the reader nothing. */
  effectiveSources?: TakeoffPreparation["sources"];
}) {
  const update = (id: string, patch: Partial<TakeoffPreparation["unknowns"][number]>) =>
    onChange({ ...draft, unknowns: draft.unknowns.map((item) => item.id === id ? { ...item, ...patch } : item) });
  return <>{orderTakeoffPreparationQuestions(draft.unknowns, orderedQuestionIds).map((unknown) => <fieldset key={unknown.id} className="space-y-2 rounded-control border border-border p-4"><legend className="px-1 text-sm font-medium">{unknown.question}</legend>
    <p className="text-xs text-muted-foreground">{unknown.impact === "blocking" ? "Réponse requise pour l'objectif choisi." : "Une réserve motivée et attribuée peut être conservée."}{unknown.source_document_id ? ` Source : ${draft.sources.find((source) => source.document_id === unknown.source_document_id)?.document_name ?? unknown.source_document_id}${unknown.page ? `, page ${unknown.page}` : ""}.` : ""}</p>
    {(() => {
      const reach = planReadingReservationReach(effectiveSources, unknown);
      return reach === "told" ? null : <p className="text-xs text-warning">{RESERVATION_NOT_TOLD[reach]}</p>;
    })()}
    <label className="block space-y-1 text-sm"><span>Réponse à {unknown.question}</span><Textarea value={unknown.answer ?? ""} onChange={(event) => update(unknown.id, { answer: event.target.value || null, status: "open" })} /></label>
    <label className="block space-y-1 text-sm"><span>Responsable de {unknown.question}</span><Input value={unknown.responsible ?? ""} onChange={(event) => update(unknown.id, { responsible: event.target.value || null, status: "open" })} /></label>
    <label className="block space-y-1 text-sm"><span>Décision pour {unknown.question}</span><NativeSelect value={unknown.status} onChange={(event) => update(unknown.id, { status: event.target.value as typeof unknown.status })}><option value="open">À préciser</option><option value="answered">Réponse confirmée</option>{unknown.impact === "reservation" && <option value="accepted">Réserve acceptée</option>}<option value="excluded">Exclu explicitement du périmètre</option></NativeSelect></label>
    {unknown.source_document_id && availableSources.some((source) => source.document_id === unknown.source_document_id) && <TakeoffPreparationSourcePreview projectId={projectId} documentId={unknown.source_document_id} name={draft.sources.find((source) => source.document_id === unknown.source_document_id)?.document_name ?? "la pièce concernée"} page={unknown.page} />}
  </fieldset>)}</>;
}

const UNKNOWN_TAGS: Record<TakeoffPreparation["unknowns"][number]["status"], { label: string; variant: "warning" | "success" | "neutral" }> = {
  open: { label: "À trancher", variant: "warning" },
  answered: { label: "Répondu", variant: "success" },
  accepted: { label: "Réserve acceptée", variant: "neutral" },
  excluded: { label: "Exclu", variant: "neutral" },
};

/**
 * The points to clarify of the page, as numbered items: the question on one line with its state in words, why it
 * matters in one sentence, then its answer, owner and decision. Same fields and names as `PreparationUnknownFields`.
 */
export function PreparationUnknownItems({ draft, onChange, projectId, availableSources, orderedQuestionIds, effectiveSources = draft.sources }: {
  draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void; projectId: string;
  availableSources: PreparationSourceOption[]; orderedQuestionIds: string[];
  effectiveSources?: TakeoffPreparation["sources"];
}) {
  const update = (id: string, patch: Partial<TakeoffPreparation["unknowns"][number]>) =>
    onChange({ ...draft, unknowns: draft.unknowns.map((item) => item.id === id ? { ...item, ...patch } : item) });
  return <NumberedItems label="Points à préciser" items={orderTakeoffPreparationQuestions(draft.unknowns, orderedQuestionIds).map((unknown) => {
    const tag = UNKNOWN_TAGS[unknown.status];
    const sourceName = unknown.source_document_id
      ? draft.sources.find((source) => source.document_id === unknown.source_document_id)?.document_name ?? unknown.source_document_id : null;
    const reach = planReadingReservationReach(effectiveSources, unknown);
    return {
      id: unknown.id,
      title: unknown.question,
      tag: <Badge variant={tag.variant}>{tag.label}</Badge>,
      sentence: <>{unknown.impact === "blocking" ? "Réponse requise pour l'objectif choisi." : "Une réserve motivée et attribuée peut être conservée."}
        {sourceName ? ` Source : ${sourceName}${unknown.page ? `, page ${unknown.page}` : ""}.` : ""}
        {reach === "told" ? null : <span className="mt-1 block text-warning">{RESERVATION_NOT_TOLD[reach]}</span>}</>,
      action: <div className="mt-2 grid w-full gap-2 sm:grid-cols-2">
        <label className="block space-y-1 text-sm sm:col-span-2"><span className="sr-only">Réponse à {unknown.question}</span>
          <Textarea className="min-h-16" placeholder="Réponse" value={unknown.answer ?? ""} onChange={(event) => update(unknown.id, { answer: event.target.value || null, status: "open" })} /></label>
        <label className="block space-y-1 text-sm"><span className="sr-only">Responsable de {unknown.question}</span>
          <Input placeholder="Responsable" value={unknown.responsible ?? ""} onChange={(event) => update(unknown.id, { responsible: event.target.value || null, status: "open" })} /></label>
        <label className="block space-y-1 text-sm"><span className="sr-only">Décision pour {unknown.question}</span>
          <NativeSelect value={unknown.status} onChange={(event) => update(unknown.id, { status: event.target.value as typeof unknown.status })}>
            <option value="open">À préciser</option><option value="answered">Réponse confirmée</option>
            {unknown.impact === "reservation" && <option value="accepted">Réserve acceptée</option>}
            <option value="excluded">Exclu explicitement du périmètre</option>
          </NativeSelect></label>
        {unknown.source_document_id && availableSources.some((source) => source.document_id === unknown.source_document_id)
          && <div className="sm:col-span-2"><TakeoffPreparationSourcePreview projectId={projectId} documentId={unknown.source_document_id} name={sourceName ?? "la pièce concernée"} page={unknown.page} /></div>}
      </div>,
    };
  })} />;
}

/** The four steps of the preparation dialog (the affaire's page lays the preparation out in TakeoffPreparationPage). */
export function TakeoffPreparationFields({ draft, onChange, step, projectId, availableSources, effectiveSources = draft.sources, orderedQuestionIds = [], showOptions = true, estimateVersionId = null, analysisOnly = false }: Props) {
  const id = useId();
  const [pointingCalibration, setPointingCalibration] = useState(false);
  const changeSource = (documentId: string, patch: Partial<TakeoffPreparation["sources"][number]>) => onChange(changePreparationSource(draft, documentId, patch));
  const objectives = getTakeoffObjectives(draft.objective);
  const chooseObjective = (objective: TakeoffObjective) => onChange(changeTakeoffObjective(draft, objective));
  const changeScope = (key: "buildings" | "lots" | "networks" | "levels" | "zones" | "inclusions" | "exclusions", values: string[]) => {
    onChange({ ...draft, scope: { ...draft.scope, [key]: values, confirmed: false } });
  };
  const changeConventions = (patch: Partial<TakeoffPreparation["conventions"]>) => {
    onChange({ ...draft, conventions: { ...draft.conventions, ...patch, confirmed: false } });
  };

  const calibration = draft.conventions.calibration;
  const pinnedSource = draft.sources.find(source => source.active && source.kind === "plan" && source.document_id === calibration?.document_id);
  const calibrationPage = calibration?.page;
  const canPointCalibration = pinnedSource && !pinnedSource.document_id.startsWith("upload:") &&
    typeof calibrationPage === "number" && Number.isInteger(calibrationPage) && calibrationPage > 0;

  const availableIds = new Set(availableSources.map((source) => source.document_id));
  const retainedSources = effectiveSources.filter((source) => source.active);
  if (step === 0) {
    const unresolved = getUnresolvedPlanRevisionIds(draft);
    return <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Vous pouvez restreindre les documents et les pages à analyser.</p>
      <PlanRevisionChoices draft={draft} onChange={onChange} projectId={projectId} />
      {draft.sources.map((source) => <div key={source.document_id} className="space-y-4 rounded-control border border-border p-4">
        <label className="flex items-start gap-2 text-sm font-medium">
          <input type="checkbox" className="mt-1 size-4" checked={source.active} disabled={unresolved.has(source.document_id)} onChange={(event) => changeSource(source.document_id, { active: event.target.checked })} aria-label={`Utiliser ${source.document_name}`} />
          <span className="min-w-0 break-words">{source.document_name}{source.revision && <span className="ml-2 text-xs font-normal text-muted-foreground">Indice {source.revision}</span>}</span>
        </label>
        {source.active && sourceRole(source.kind) && <p className="pl-6 text-xs text-muted-foreground">{sourceRole(source.kind)}</p>}
        {draft.provenance && getUnresolvedRevisionReading(source) && <RevisionReadingChoice source={source} onChange={(patch) => changeSource(source.document_id, patch)} />}
        {source.active && <PagesField name={source.document_name} pages={source.pages_before_deduplication ?? source.pages} onChange={(pages) => changeSource(source.document_id, { pages })} />}
        {source.active && source.kind === "plan" && <label className="block space-y-1 text-sm"><span>Référence du plan (facultative)</span>
          <Input aria-label={`Référence du plan de ${source.document_name}`} value={getDeclaredPlanReference(source) ?? ""}
            placeholder="Référence commune à plusieurs indices" onChange={(event) => {
              const reference = event.target.value.trim() || null;
              changeSource(source.document_id, { declared_logical_document_id: reference, logical_document_id: reference, inferred_logical_reference: false });
            }} />
        </label>}
        {isPreparationSourceOutOfDossier(draft, source, availableIds)
          ? <SourceOutOfDossier source={source} onRemove={() => onChange(removePreparationSource(draft, source.document_id))} />
          : <TakeoffPreparationSourcePreview projectId={projectId} documentId={source.document_id} name={source.document_name} page={source.pages[0]} kind={source.kind} />}
      </div>)}
      {draft.sources.length === 0 && <p className="text-sm text-muted-foreground">Aucune pièce disponible. Ajoutez vos documents avant de poursuivre.</p>}
      {retainedSources.length > 0 && <PreparationConfirmation label="Je confirme les documents et les pages à analyser"
        checked={retainedSources.every((source) => source.confirmed)} onChange={(confirmed) => {
          const ids = new Set(retainedSources.map((source) => source.document_id));
          onChange({ ...draft, sources: draft.sources.map((source) => ids.has(source.document_id) ? { ...source, confirmed } : source) });
        }} />}
      <Link href={`/dashboard/affaires/${projectId}/plans`} className="text-sm text-primary underline">Consulter les plans du dossier</Link>
    </div>;
  }

  const { scope } = draft;
  const measureAll = draft.objective === "measure_all";
  const defaultScope = scope.inclusions.length === 1 && scope.inclusions[0] === DEFAULT_DOSSIER_SCOPE_INCLUSION;

  if (step === 1) return <div className="space-y-4">
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">Objectifs du métré</legend>
      <div className="flex flex-wrap gap-2">
        {(["measure_all", "estimate"] as const).map((value) => <div key={value}>
          <Button type="button" variant={draft.objective === value ? "secondary" : "outline"}
            size="sm"
            aria-pressed={draft.objective === value} aria-describedby={`${id}-objective-${value}-help`}
            className="h-auto min-h-8 whitespace-normal text-left aria-pressed:bg-primary/10"
            onClick={() => {
              if (draft.objective !== value) chooseObjective(value);
            }}>
            {TAKEOFF_PREPARATION_OBJECTIVES[value]}
          </Button>
          <span id={`${id}-objective-${value}-help`} className="sr-only">{TAKEOFF_OBJECTIVE_DETAILS[value]}</span>
        </div>)}
      </div>
      <div className="grid gap-x-4 sm:grid-cols-2">
        {TAKEOFF_SPECIFIC_OBJECTIVES.map((value) => {
          const checked = objectives.includes(value);
          const choiceId = `${id}-objective-${value}`;
          const qualification = TAKEOFF_OBJECTIVE_QUALIFICATIONS[value];
          return <label key={value} htmlFor={choiceId} className="flex cursor-pointer items-start gap-2 py-2 text-sm has-checked:font-medium">
            <input id={choiceId} type="checkbox" className="mt-1 size-4 shrink-0" checked={checked}
              aria-labelledby={`${choiceId}-label`} aria-describedby={`${choiceId}-help`}
              onChange={(event) => {
                const next = TAKEOFF_SPECIFIC_OBJECTIVES.filter((candidate) =>
                  candidate === value ? event.target.checked : objectives.includes(candidate));
                chooseObjective(next.length > 1 ? next : next[0] ?? null);
              }} />
            <span className="min-w-0 flex-1 space-y-1">
              <span id={`${choiceId}-label`} className="block font-medium">{TAKEOFF_PREPARATION_OBJECTIVES[value]}</span>
              <span id={`${choiceId}-help`} className="sr-only">
                <span className="block">{TAKEOFF_OBJECTIVE_DETAILS[value]}</span>
                {qualification && <span className="block font-medium">{qualification}</span>}
              </span>
              {checked && qualification && <span className="block text-xs font-normal text-muted-foreground" aria-hidden="true">{qualification}</span>}
            </span>
          </label>;
        })}
      </div>
      {measureAll && <p className="text-xs text-muted-foreground">Comptages à vérifier un par un. Longueurs et surfaces à relire.</p>}
    </fieldset>
    <div className="grid gap-4 sm:grid-cols-2">
      <ListField label="Réseaux" values={scope.networks} onChange={(values) => changeScope("networks", values)} placeholder="Ex. Eau froide, Eau chaude sanitaire" />
      <ListField label="Éléments à relever" values={defaultScope ? [] : scope.inclusions} onChange={(values) => changeScope("inclusions", values)} placeholder="Ex. Vannes d’arrêt, Conduites Ø 20" multiline />
    </div>
    <details className="text-sm">
      <summary className="min-h-8 cursor-pointer py-1 font-medium text-primary">
        <span>Préciser le périmètre</span>
        {[scope.levels, scope.zones, scope.exclusions, scope.lots, scope.buildings ?? []].some((values) => values.length > 0) &&
          <span className="font-normal text-muted-foreground"> · filtres renseignés</span>}
      </summary>
      <ScopeFilterFields scope={scope} onChange={changeScope} />
    </details>
    <div className="grid gap-2 sm:grid-cols-2">
      <PreparationConfirmation label={objectives.length > 1 ? "Je confirme ces objectifs" : "Je confirme cet objectif"} checked={draft.objective_confirmed} onChange={(checked) => onChange({ ...draft, objective_confirmed: checked })} />
      <PreparationConfirmation label="Je confirme ce périmètre" checked={scope.confirmed} onChange={(checked) => onChange({ ...draft, scope: { ...scope, confirmed: checked } })} />
    </div>
  </div>;

  if (step === 2) return <div className="space-y-4">
    {draft.conventions.unit_mode === "per_item" && <p className="text-sm text-muted-foreground">L’unité est déterminée par ouvrage à partir des preuves du dossier.</p>}
    {draft.objective !== "measure_all" && <div className="grid gap-4 sm:grid-cols-2">
      {draft.conventions.unit_mode !== "per_item" && <label htmlFor={`${id}-unit`} className="space-y-1 text-sm font-medium"><span>Unité de restitution</span><Input id={`${id}-unit`} value={draft.conventions.unit ?? ""} onChange={(event) => changeConventions({ unit: event.target.value || null })} placeholder="u, m, m²…" /></label>}
      <label htmlFor={`${id}-basis`} className="space-y-1 text-sm font-medium"><span>Base de mesure</span><NativeSelect id={`${id}-basis`} value={draft.conventions.measurement_basis} onChange={(event) => changeConventions({ measurement_basis: event.target.value as TakeoffPreparation["conventions"]["measurement_basis"], calibration: null })}>
        <option value="unknown">Inconnue</option><option value="documented">Quantités ou comptage documentaire</option><option value="dimensioned">Cotes explicites sur le plan</option><option value="calibrated">Échelle par calibration</option>
      </NativeSelect></label>
    </div>}
    {draft.conventions.measurement_basis === "calibrated" && <fieldset className="space-y-4 rounded-control border border-border p-4"><legend className="px-1 text-sm font-medium">Calibration du plan</legend>
      <ManualCalibrationFields draft={draft} onChange={onChange} onSourceChange={() => setPointingCalibration(false)} />
      {calibration?.reference_line && <p role="status" className="text-xs">Première cote pointée sur cette révision. Portée de {Number(calibration.measured_span).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} points PDF.</p>}
      {canPointCalibration && !pointingCalibration && <Button type="button" size="sm" variant="outline" onClick={() => setPointingCalibration(true)}>
        {calibration?.reference_line ? "Modifier le pointage de la première cote" : "Pointer la première cote"}
      </Button>}
      {canPointCalibration && pointingCalibration && <TakeoffCalibrationReferencePicker key={`${pinnedSource.document_id}:${calibrationPage}:${pinnedSource.content_hash}`}
        projectId={projectId} documentId={pinnedSource.document_id} page={calibrationPage}
        onUse={reference_line => {
          const base = { document_id: null, page: null, reference_length: null, reference_unit: null, measured_span: null, measured_span_unit: null, ...calibration };
          onChange({ ...draft, conventions: { ...draft.conventions, confirmed: false,
            calibration: { ...base, reference_line, measured_span: dimensionSpan(reference_line.points), measured_span_unit: "pdf_points" } } });
          setPointingCalibration(false);
        }} onClose={() => setPointingCalibration(false)} />}
      <p className="text-xs text-muted-foreground">Pointez la première cote sur le PDF pour l’identifier dans le lecteur de la revue. La calibration s’applique à cette page et à sa révision.</p>
    </fieldset>}
    {objectives.includes("prepare_purchase") && <PurchaseConventionsFields draft={draft} onChange={onChange} />}
    <TakeoffPreparationQuestionInput draft={draft} onChange={onChange} />
    <PreparationUnknownFields draft={draft} onChange={onChange} projectId={projectId} availableSources={availableSources} orderedQuestionIds={orderedQuestionIds} effectiveSources={effectiveSources} />
    <PreparationConfirmation label="Je confirme les conventions de mesure" checked={draft.conventions.confirmed} onChange={(checked) => onChange({ ...draft, conventions: { ...draft.conventions, confirmed: checked } })} />
  </div>;

  const summarizedObjectives = measureAll ? TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES : objectives;
  const scopeDetails = [...(scope.buildings ?? []), ...scope.lots, ...scope.networks, ...scope.levels, ...scope.zones];
  const scopeSummary = defaultScope
    ? scopeDetails.join(" · ") || "Tous les ouvrages des plans retenus"
    : [...scopeDetails, ...scope.inclusions].join(" · ") || "À préciser";

  return <div className="space-y-4">
    {showOptions && <DestinationField draft={draft} onChange={onChange} estimateVersionId={estimateVersionId} analysisOnly={analysisOnly} />}
    {analysisOnly && draft.destination.kind === "estimate_review" && <AnalysisOnlyDestinationNotice draft={draft} onChange={onChange} />}
    {draft.provenance && <p className="text-sm text-muted-foreground">Préparation déduite du dossier.</p>}
    <dl className="grid gap-4 rounded-control border border-border bg-surface-subtle p-4 text-sm sm:grid-cols-2">
      <div>
        <dt className="text-muted-foreground">Résultat attendu</dt>
        <dd className="mt-1">
          {measureAll && <p className="font-medium">{TAKEOFF_PREPARATION_OBJECTIVES.measure_all}</p>}
          {summarizedObjectives.length ? (
            <ul aria-label="Objectifs retenus" className={`space-y-1 ${measureAll ? "mt-1" : ""}`}>
              {summarizedObjectives.map((value) => (
                <li key={value}>
                  <span className="font-medium">{TAKEOFF_PREPARATION_OBJECTIVES[value]}</span>
                  {TAKEOFF_OBJECTIVE_QUALIFICATIONS[value] && (
                    <span className="block text-xs text-muted-foreground">{TAKEOFF_OBJECTIVE_QUALIFICATIONS[value]}</span>
                  )}
                </li>
              ))}
            </ul>
          ) : <p className="font-medium">À préciser</p>}
        </dd>
      </div>
      <div><dt className="text-muted-foreground">Sources actives</dt><dd className="mt-1">{effectiveSources.filter((source) => source.active).map((source) => `${source.document_name} · ${source.revision ?? "indice inconnu"}${source.pages.length ? ` · pages ${source.pages.join(", ")}` : " · toutes les pages"}${sourceRole(source.kind) ? ` · ${sourceRole(source.kind)}` : ""}`).join(" ; ") || "Aucune"}</dd></div>
      <div><dt className="text-muted-foreground">Périmètre</dt><dd className="mt-1">{scopeSummary}</dd></div>
      <div><dt className="text-muted-foreground">Exclusions</dt><dd className="mt-1">{draft.scope.exclusions.join(" · ") || "Aucune exclusion déclarée"}</dd></div>
      <div><dt className="text-muted-foreground">Conventions</dt><dd className="mt-1">{({ unknown: "Base inconnue", documented: "Comptage ou quantités documentaires", dimensioned: "Cotes explicites", calibrated: "Échelle par calibration", documentary_evidence: "Cotes et preuves du dossier" })[draft.conventions.measurement_basis]} · {draft.conventions.unit_mode === "per_item" ? "Unité par ouvrage" : draft.conventions.unit ?? "unité inconnue"}</dd></div>
      {draft.profile && <div><dt className="text-muted-foreground">Profil</dt><dd className="mt-1">{draft.profile.name} · version {draft.profile.version}</dd></div>}
    </dl>
    {showOptions && <><ReviewerField draft={draft} onChange={onChange} />
    <PreparationConfirmation label="Je confirme la destination et la revue des résultats" checked={draft.destination.confirmed} onChange={(checked) => onChange({ ...draft, destination: { ...draft.destination, confirmed: checked } })} /></>}
    <p className="text-sm text-muted-foreground">Le lancement transmet ce cadrage à l&apos;analyse. Les quantités produites restent à vérifier avant toute application au devis. Une estimation reste une hypothèse même après confirmation.</p>
  </div>;
}

type ScopeKey = "buildings" | "lots" | "networks" | "levels" | "zones" | "inclusions" | "exclusions";

/** Levels, zones, lots, buildings and exclusions: the filters that restrict the scope. */
export function ScopeFilterFields({ scope, onChange }: { scope: TakeoffPreparation["scope"]; onChange: (key: ScopeKey, values: string[]) => void }) {
  return <div className="grid gap-4 pt-2 sm:grid-cols-2">
    <ListField label="Niveaux" values={scope.levels} onChange={(values) => onChange("levels", values)} placeholder="Ex. RDC, R+1" />
    <ListField label="Zones" values={scope.zones} onChange={(values) => onChange("zones", values)} placeholder="Ex. Z2" />
    <ListField label="Lots" values={scope.lots} onChange={(values) => onChange("lots", values)} placeholder="Ex. Plomberie" />
    <ListField label="Bâtiments" values={scope.buildings ?? []} onChange={(values) => onChange("buildings", values)} placeholder="Ex. Bâtiment A" />
    <ListField label="Exclusions" values={scope.exclusions} onChange={(values) => onChange("exclusions", values)} placeholder="Ex. Bouclage ECS" multiline />
    <p className="text-xs text-muted-foreground sm:col-span-2">Un champ vide reste inconnu. Indiquez « Tous » pour couvrir tout le périmètre d’un champ.</p>
  </div>;
}

export function DestinationField({ draft, onChange, estimateVersionId, analysisOnly }: {
  draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void; estimateVersionId: string | null; analysisOnly: boolean;
}) {
  const id = useId();
  return <label htmlFor={`${id}-destination`} className="block space-y-1 text-sm font-medium"><span>Destination des résultats</span><NativeSelect id={`${id}-destination`} value={draft.destination.kind} onChange={(event) => onChange({ ...draft, destination: { ...draft.destination, kind: event.target.value as TakeoffPreparation["destination"]["kind"], estimate_version_id: event.target.value === "estimate_review" ? estimateVersionId : null, confirmed: false } })}><option value="analysis_only">Analyse et revue uniquement</option>{(!analysisOnly || draft.destination.kind === "estimate_review") && <option value="estimate_review" disabled={analysisOnly}>Propositions pour le devis après revue</option>}</NativeSelect></label>;
}

export function ReviewerField({ draft, onChange }: { draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void }) {
  const id = useId();
  return <label htmlFor={`${id}-reviewer`} className="block space-y-1 text-sm font-medium"><span>Responsable de la revue</span><Input id={`${id}-reviewer`} value={draft.destination.reviewer ?? ""} onChange={(event) => onChange({ ...draft, destination: { ...draft.destination, reviewer: event.target.value || null, confirmed: false } })} /></label>;
}

/** A preparation made for an estimate version, opened where the analysis has no version until its send. */
export function AnalysisOnlyDestinationNotice({ draft, onChange }: { draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void }) {
  return <div className="space-y-2 rounded-control border border-warning-border bg-warning-subtle p-4 text-sm"><p>Cette préparation visait une version de devis. L’analyse se fait désormais sans devis : la version qui reçoit les quantités se choisit à leur envoi.</p><button type="button" className="font-medium underline" onClick={() => onChange({ ...draft, destination: { ...draft.destination, kind: "analysis_only", estimate_version_id: null, confirmed: false } })}>Analyser sans devis</button></div>;
}
