"use client";

import { useEffect, useId, useState, type ChangeEvent } from "react";

import { TakeoffPreparationSourcePreview } from "@/components/takeoff/TakeoffPreparationSourcePreview";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { formatPageSelection, parsePageSelection } from "@/lib/takeoff/page-selection";
import { reconcileTakeoffPageTriageStatuses } from "@/lib/takeoff/page-triage";
import { findPlanRevisionConflicts, hasCyclicPlanRevisionDecisions, type PlanRevisionDecision } from "@/lib/takeoff/plan-revision-identity";
import { getDeducedPlanCandidates } from "@/lib/takeoff/preparation-from-dossier";
import type { TakeoffPreparation } from "@/lib/takeoff/preparation";
import { planReadingRole, type PlanReadingReservationReach } from "@/lib/takeoff/plan-reading-inputs";
import { hasUnsupportedReferenceFormat } from "@/lib/takeoff/preparation-reference-format";

/**
 * What a piece is for in the takeoff (TI-775), from the reading rule (M653-02): a piece a reading measures is used to
 * measure; of a reference (the CCTP) a reading receives the technical prescription alone; the DPGF, which no reading
 * receives, is compared with after once imported (the piece alone promises nothing).
 */
export function sourceRole(source: TakeoffPreparation["sources"][number]) {
  if (hasUnsupportedReferenceFormat(source)) {
    return source.active
      ? "Format non pris en charge pour la lecture des plans. Décochez cette pièce pour continuer."
      : "Format non pris en charge pour la lecture des plans. La pièce reste disponible dans le dossier.";
  }
  const { kind } = source;
  const role = planReadingRole(kind);
  if (role === "measured") return "Utilisé pour mesurer";
  if (role === "reference") return "Seule sa prescription technique est transmise au lecteur de plans.";
  return role === null && kind === "dpgf" ? "Utilisée après la mesure pour comparer, une fois importée. Non transmise au lecteur de plans." : null;
}

/** Under a reservation the reader of plans is not told (`planReadingReservationReach`), why. */
export const RESERVATION_NOT_TOLD: Record<Exclude<PlanReadingReservationReach, "told">, string> = {
  piece_not_read: "Non transmise, réponse comprise : sa pièce (DPGF ou annexe) n'est pas lue.",
  piece_missing: "Non transmise, réponse comprise : sa pièce n'est plus dans la préparation.",
  content_withheld: "Non transmise, réponse comprise : elle porte une quantité, un prix ou un nombre du CCTP.",
};

export type PreparationSourceOption = TakeoffPreparation["sources"][number] & {
  plan_set_id?: string | null;
  file_path?: string | null;
  page_count?: number | null;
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

/** A page entry the preparation refused: the text typed and why it names no pages. */
export type PreparationPageEntry = { text: string; message: string };

/**
 * The pages of one piece. An entry that names pages (« 1-3, 5 ») changes them; one that names none stays in the field
 * with its reason and goes to `onEntry`, never to the preparation: its owner holds the launch until it is corrected,
 * and gives it back as `entry` when the field shows again.
 */
export function PagesField({ name, pages, pageCount = null, entry, onChange, onEntry }: {
  name: string; pages: number[]; pageCount?: number | null; entry: PreparationPageEntry | null;
  onChange: (pages: number[]) => void; onEntry: (entry: PreparationPageEntry | null) => void;
}) {
  const errorId = useId();
  const hintId = useId();
  const [text, setText] = useState(entry?.text ?? formatPageSelection(pages));
  // Pages changed elsewhere (a triage, a deduplication) show here, unless the field holds an entry still to correct. A
  // held entry that names pages now (the piece's page count known since) is retained as typed, and holds no more.
  useEffect(() => {
    const shown = parsePageSelection(text, pageCount);
    if (!("pages" in shown)) return;
    const same = shown.pages.join() === [...pages].sort((a, b) => a - b).join();
    if (entry) {
      onEntry(null);
      if (!same) onChange(shown.pages);
    } else if (!same) setText(formatPageSelection(pages));
  }, [entry, onChange, onEntry, pages, pageCount, text]);
  const shown = parsePageSelection(text, pageCount);
  const error = "error" in shown ? shown.error : null;
  return <label className="space-y-1 text-sm"><span>Pages</span>
    <Input aria-label={`Pages de ${name}`} aria-invalid={error !== null} aria-describedby={error ? `${errorId} ${hintId}` : hintId}
      value={text} placeholder="Toutes les pages" onChange={(event) => {
        const value = event.target.value;
        setText(value);
        const next = parsePageSelection(value, pageCount);
        if ("error" in next) { onEntry({ text: value, message: next.error }); return; }
        onEntry(null);
        if (next.pages.join() !== [...pages].sort((a, b) => a - b).join()) onChange(next.pages);
      }} />
    {error && <span id={errorId} className="block text-xs text-danger">{error} Corrigez la saisie pour lancer le métré.</span>}
    <span id={hintId} className="block text-xs text-muted-foreground">Vide : toutes les pages. Exemple : 1-3, 5.</span>
  </label>;
}

function OptionalNumber({ label, value, onChange, min = 0 }: { label: string; value: number | null; min?: number; onChange: (value: number | null) => void }) {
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
    <p>{source.document_id.startsWith("upload:") ? "Fichier téléversé indisponible dans le dossier." : "Cette pièce n'est plus dans le dossier."}</p>
    <button type="button" className="font-medium text-primary underline" aria-label={`Retirer ${source.document_name} de la préparation`} onClick={onRemove}>Retirer de la préparation</button>
  </div>;
}

/** The title-block index differs from the retained one: the member keeps one or the other. */
export function RevisionReadingChoice({ source, onChange }: {
  source: TakeoffPreparation["sources"][number];
  onChange: (patch: Partial<TakeoffPreparation["sources"][number]>) => void;
}) {
  return <div className="space-y-1 rounded-control border border-warning p-2 text-sm">
    <p>Le cartouche indique l&apos;indice {source.plan_identity?.revision}, la préparation retient l&apos;indice {source.revision}.</p>
    <div className="flex flex-wrap gap-4">
      <button type="button" className="font-medium text-primary underline" onClick={() => onChange({ revision_reading_settled: source.plan_identity?.revision ?? undefined })}>Garder l&apos;indice {source.revision}</button>
      <button type="button" className="font-medium text-primary underline" onClick={() => onChange({ revision: source.plan_identity?.revision ?? null, revision_reading_settled: source.plan_identity?.revision ?? undefined })}>Retenir l&apos;indice {source.plan_identity?.revision}</button>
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
        <p>{source.document_name}{source.revision ? ` - indice ${source.revision}` : " - indice inconnu"}</p>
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

type ScopeKey = "buildings" | "lots" | "networks" | "levels" | "zones" | "inclusions" | "exclusions";

/** Levels, zones, lots, buildings and exclusions: the filters that restrict the scope. */
export function ScopeFilterFields({ scope, onChange }: { scope: TakeoffPreparation["scope"]; onChange: (key: ScopeKey, values: string[]) => void }) {
  return <div className="grid gap-4 pt-2 sm:grid-cols-2">
    <ListField label="Niveaux" values={scope.levels} onChange={(values) => onChange("levels", values)} placeholder="Ex. RDC, R+1" />
    <ListField label="Zones" values={scope.zones} onChange={(values) => onChange("zones", values)} placeholder="Ex. Z2" />
    <ListField label="Lots" values={scope.lots} onChange={(values) => onChange("lots", values)} placeholder="Ex. Plomberie" />
    <ListField label="Bâtiments" values={scope.buildings ?? []} onChange={(values) => onChange("buildings", values)} placeholder="Ex. Bâtiment A" />
    <ListField label="Exclusions" values={scope.exclusions} onChange={(values) => onChange("exclusions", values)} placeholder="Ex. Bouclage ECS" multiline />
    <p className="text-xs text-muted-foreground sm:col-span-2">Vide : inconnu. « Tous » : tout le périmètre du champ.</p>
  </div>;
}

/** A preparation made for an estimate version, opened where the analysis has no version until its send. */
export function AnalysisOnlyDestinationNotice({ draft, onChange }: { draft: TakeoffPreparation; onChange: (draft: TakeoffPreparation) => void }) {
  return <Alert variant="warning" action={<Button type="button" size="sm" variant="outline" onClick={() => onChange({ ...draft, destination: { ...draft.destination, kind: "analysis_only", estimate_version_id: null, confirmed: false } })}>Analyser sans devis</Button>}>
    Préparation faite pour une version de devis. Cette version se choisit désormais à l&apos;envoi des quantités.
  </Alert>;
}
