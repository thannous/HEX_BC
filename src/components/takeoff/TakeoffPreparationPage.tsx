"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import Link from "next/link";

import {
  AnalysisOnlyDestinationNotice, changePreparationSource, DestinationField, getUnresolvedPlanRevisionIds, isPreparationSourceOutOfDossier,
  ListField, ManualCalibrationFields, PagesField, PlanRevisionChoices, PreparationUnknownFields, PurchaseConventionsFields,
  removePreparationSource, ReviewerField, RevisionReadingChoice, ScopeFilterFields, SourceOutOfDossier, sourceRole, type PreparationSourceOption,
} from "@/components/takeoff/TakeoffPreparationFields";
import { TakeoffPreparationQuestionInput } from "@/components/takeoff/TakeoffPreparationQuestionInput";
import { TakeoffPreparationSourcePreview } from "@/components/takeoff/TakeoffPreparationSourcePreview";
import { TakeoffScaleDialog } from "@/components/takeoff/TakeoffScaleDialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import type { BriefPlanOption } from "@/lib/takeoff/brief-plan-choice";
import { checkBriefTakeoffScale, type BriefTakeoffCalibration } from "@/lib/takeoff/brief-takeoff-framing";
import { getDeclaredPlanReference } from "@/lib/takeoff/plan-revision-identity";
import {
  changeTakeoffObjective, getTakeoffObjectives, getUnresolvedRevisionReading, TAKEOFF_OBJECTIVE_DETAILS, TAKEOFF_OBJECTIVE_QUALIFICATIONS,
  TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES, TAKEOFF_PREPARATION_OBJECTIVES, TAKEOFF_SPECIFIC_OBJECTIVES,
  type TakeoffObjective, type TakeoffPreparation, type TakeoffPreparationIssue, type TakeoffSpecificObjective,
} from "@/lib/takeoff/preparation";
import { DEFAULT_DOSSIER_SCOPE_INCLUSION } from "@/lib/takeoff/preparation-from-dossier";
import { dimensionSpan, formatDenominator } from "@/lib/takeoff/vectors/scale";

/** Where a missing piece is set: the launch bar leads there, opening what holds it. */
export type TakeoffPageTarget = "plans" | "quantities" | "scope" | "unit" | "scale" | "questions" | "pages" | "purchase" | "destination" | "ai" | "payment";
export type TakeoffPageMissing = { key: string; message: string; target: TakeoffPageTarget };

const MEASURES = ["count", "measure_length", "measure_area", "extract_quantities"] as const satisfies readonly TakeoffSpecificObjective[];
const USAGES = ["compare_dpgf", "prepare_purchase"] as const satisfies readonly TakeoffSpecificObjective[];
const OPERATIONS: Record<TakeoffSpecificObjective, { label: string; note: string }> = {
  count: { label: "Compter les équipements", note: TAKEOFF_OBJECTIVE_QUALIFICATIONS.count ?? "" },
  measure_length: { label: "Mesurer les longueurs", note: TAKEOFF_OBJECTIVE_QUALIFICATIONS.measure_length ?? "" },
  measure_area: { label: "Mesurer les surfaces", note: TAKEOFF_OBJECTIVE_QUALIFICATIONS.measure_area ?? "" },
  extract_quantities: { label: "Reprendre les quantités écrites", note: "Les quantités déjà indiquées sur les pièces, dans leur unité" },
  compare_dpgf: { label: "Comparer les quantités à la DPGF", note: TAKEOFF_OBJECTIVE_DETAILS.compare_dpgf },
  prepare_purchase: { label: "Préparer les quantités d’achat", note: TAKEOFF_OBJECTIVE_DETAILS.prepare_purchase },
};
const MEASUREMENT_UNITS: Partial<Record<TakeoffSpecificObjective, string>> = { count: "u", measure_length: "m", measure_area: "m²" };
const SHORT_MEASURES: Partial<Record<string, string>> = {
  count: "comptages", measure_length: "longueurs", measure_area: "surfaces", extract_quantities: "quantités écrites",
  compare_dpgf: "comparaison à la DPGF", prepare_purchase: "quantités d’achat",
};
const KIND_LABELS: Record<TakeoffPreparation["sources"][number]["kind"], string> = { plan: "Plan", dpgf: "DPGF", cctp: "CCTP", other: "Autre pièce" };
const BRIEF_READING_LABELS: Record<BriefPlanOption["state"], string> = {
  analysed: "Déjà analysé", in_progress: "Analyse en cours", not_analysed: "Non analysé", unverified: "Comparé aux lectures précédentes au lancement",
};
const ADVANCED_TARGETS = new Set<TakeoffPageTarget>(["pages", "purchase", "destination", "ai"]);

function targetOf(issue: TakeoffPreparationIssue): TakeoffPageTarget {
  if (issue.code === "source_pages_invalid") return "pages";
  if (issue.path.startsWith("sources")) return "plans";
  if (issue.path.startsWith("scope")) return "scope";
  if (issue.path.startsWith("unknowns")) return "questions";
  if (issue.path.startsWith("destination")) return "destination";
  if (issue.path === "conventions.purchase") return "purchase";
  if (issue.path === "conventions.unit") return "unit";
  if (issue.path.startsWith("conventions.measurement_basis") || issue.path.startsWith("conventions.calibration")) return "scale";
  return "quantities";
}

export type TakeoffPreparationPageProps = {
  projectId: string;
  /** The draft as saved, and the sources as the launch reads them (versions resolved, the launch's selection applied). */
  draft: TakeoffPreparation;
  sources: PreparationSourceOption[];
  availableSources: PreparationSourceOption[];
  onChange: (draft: TakeoffPreparation) => void;
  locked: boolean;
  analysisOnly: boolean;
  estimateVersionId: string | null;
  orderedQuestionIds: string[];
  saveState: string;
  briefPlans?: BriefPlanOption[];
  documentControls?: ReactNode;
  destinationControls?: ReactNode;
  /** The plans to read are chosen one by one (a request read plan by plan, a relaunch). */
  planChoice?: {
    relaunch: boolean;
    planIds: readonly string[];
    chosen: readonly string[];
    describe: (id: string) => string | null;
    unavailable: (id: string) => boolean;
    onChoose: (id: string, checked: boolean) => void;
  };
  /** What stops the launch, on the draft as the launch confirms it, and the other reasons the panel knows. */
  blockers: TakeoffPreparationIssue[];
  extraMissing: TakeoffPageMissing[];
  launchDisabled: boolean;
  /** The AI settings need the member's attention (unreadable, stale): they open with the advanced settings. */
  aiAttention: boolean;
  plansNotices: ReactNode;
  assistance: (goToStep: (step: number) => void) => ReactNode;
  profiles: ReactNode;
  triage: ReactNode;
  aiSettings: ReactNode;
  newAnalysis: ReactNode;
  /** How many launches the server refused: each brings the focus back to the plans. */
  refusals?: number;
  launch: {
    summary: string; payer: ReactNode; button: ReactNode; notices: ReactNode; errors: ReactNode;
    /** Where the results go when it is an estimate version: never only inside the collapsed settings. */
    destination?: ReactNode;
    /** The AI settings a spending launch must show before its click (API key ceiling, payment to connect). */
    payment?: ReactNode;
  };
};

export function TakeoffPreparationPage({
  projectId, draft, sources, availableSources, onChange, locked, analysisOnly, estimateVersionId, orderedQuestionIds, saveState, briefPlans,
  documentControls, destinationControls, planChoice, blockers, extraMissing, launchDisabled, aiAttention, plansNotices, assistance, profiles,
  triage, aiSettings, newAnalysis, launch, refusals = 0,
}: TakeoffPreparationPageProps) {
  const id = useId();
  const ids = {
    plans: `${id}-plans`, quantities: `${id}-quantities`, scope: `${id}-scope`, unit: `${id}-unit`, scale: `${id}-scale`,
    questions: `${id}-questions`, pages: `${id}-pages`, purchase: `${id}-purchase`, destination: `${id}-destination`, ai: `${id}-ai`, payment: `${id}-payment`,
  } satisfies Record<TakeoffPageTarget, string>;
  const objectives = getTakeoffObjectives(draft.objective);
  const estimate = draft.objective === "estimate";
  const mode = draft.objective === "measure_all" ? "measure_all" : estimate ? "estimate" : "pick";
  const hasGeometry = objectives.includes("measure_length") || objectives.includes("measure_area");
  const usageChosen = objectives.some((value) => (USAGES as readonly string[]).includes(value));

  const missing: TakeoffPageMissing[] = launchDisabled ? [] : [
    ...extraMissing,
    ...blockers.map((issue, index) => ({ key: `${issue.code}-${index}`, message: issue.message, target: targetOf(issue) })),
  ];
  const destinationMismatch = !analysisOnly && draft.destination.kind === "estimate_review" && Boolean(estimateVersionId)
    && draft.destination.estimate_version_id !== estimateVersionId;
  const pendingTriage = draft.sources.some((source) => source.active && source.page_triage && !source.page_triage.accepted);
  // What the member must see in the advanced settings: they open by themselves, and close only on the member's click.
  const advancedNeeded = missing.some(({ target }) => ADVANCED_TARGETS.has(target) || (target === "unit" && !estimate))
    || blockers.some(({ code }) => code === "source_duplicate") || usageChosen || draft.conventions.uncertainty_policy === "allow_estimates"
    || destinationMismatch || aiAttention || pendingTriage || (analysisOnly && draft.destination.kind === "estimate_review");
  const [advancedOpen, setAdvancedOpen] = useState(advancedNeeded);
  const [advancedWasNeeded, setAdvancedWasNeeded] = useState(advancedNeeded);
  if (advancedNeeded !== advancedWasNeeded) {
    setAdvancedWasNeeded(advancedNeeded);
    if (advancedNeeded) setAdvancedOpen(true);
  }
  const { scope } = draft;
  const defaultInclusion = scope.inclusions.length === 1 && scope.inclusions[0] === DEFAULT_DOSSIER_SCOPE_INCLUSION;
  const filtered = [scope.networks, scope.levels, scope.zones, scope.lots, scope.buildings ?? [], scope.exclusions].some((values) => values.length > 0)
    || (!defaultInclusion && scope.inclusions.length > 0);
  const [scopeOpen, setScopeOpen] = useState(filtered);

  const [focus, setFocus] = useState<{ id: string; count: number } | null>(null);
  const [seenRefusals, setSeenRefusals] = useState(refusals);
  if (refusals !== seenRefusals) {
    setSeenRefusals(refusals);
    setFocus((previous) => ({ id: ids.plans, count: (previous?.count ?? 0) + 1 }));
  }
  useEffect(() => {
    if (!focus) return;
    const element = document.getElementById(focus.id) ?? document.getElementById(ids.quantities);
    element?.scrollIntoView?.({ block: "center" });
    element?.focus({ preventScroll: true });
  }, [focus, ids.quantities]);
  function goTo(target: TakeoffPageTarget) {
    if (ADVANCED_TARGETS.has(target) || (target === "unit" && !estimate)) setAdvancedOpen(true);
    if (target === "scope") setScopeOpen(true);
    setFocus((previous) => ({ id: ids[target], count: (previous?.count ?? 0) + 1 }));
  }
  const goToStep = (step: number) => goTo(step === 0 ? "plans" : step === 1 ? "quantities" : step === 2 ? (draft.unknowns.length ? "questions" : "pages") : "ai");

  function chooseObjective(objective: TakeoffObjective) {
    const next = changeTakeoffObjective(draft, objective);
    const conventions = next.conventions;
    if (objective === "estimate") delete conventions.unit_mode;
    if (objective && objective !== "measure_all" && objective !== "estimate") {
      const geometry = getTakeoffObjectives(objective).some((value) => value === "measure_length" || value === "measure_area");
      conventions.uncertainty_policy = draft.conventions.uncertainty_policy ?? "report_missing";
      if (!Array.isArray(objective)) {
        const unit = MEASUREMENT_UNITS[objective];
        conventions.unit = unit ?? null;
        if (!unit) conventions.unit_mode = "per_item";
      }
      if (!geometry) {
        conventions.measurement_basis = "documented";
        conventions.calibration = null;
      } else if (conventions.measurement_basis === "unknown" || conventions.measurement_basis === "documented") {
        conventions.measurement_basis = "documentary_evidence";
      }
    }
    onChange(next);
  }
  function toggleObjective(value: TakeoffSpecificObjective, checked: boolean) {
    const base: readonly string[] = draft.objective === "measure_all" ? TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES : estimate ? [] : objectives;
    const next = TAKEOFF_SPECIFIC_OBJECTIVES.filter((candidate) => candidate === value ? checked : base.includes(candidate));
    chooseObjective(next.length > 1 ? next : next[0] ?? null);
  }
  const changeScope = (key: "buildings" | "lots" | "networks" | "levels" | "zones" | "inclusions" | "exclusions", values: string[]) =>
    onChange({ ...draft, scope: { ...scope, [key]: values, confirmed: false } });
  const changeConventions = (patch: Partial<TakeoffPreparation["conventions"]>) =>
    onChange({ ...draft, conventions: { ...draft.conventions, ...patch, confirmed: false } });
  const changeSource = (documentId: string, patch: Partial<TakeoffPreparation["sources"][number]>) =>
    onChange(changePreparationSource(draft, documentId, patch, { dropAlternate: true }));

  const availableIds = new Set(availableSources.map((source) => source.document_id));
  const retained = sources.filter((source) => source.active);
  const retainedIds = new Set(retained.map((source) => source.document_id));
  const unresolved = getUnresolvedPlanRevisionIds(draft);
  const retainedPlans = retained.filter((source) => source.kind === "plan");
  const scaleSource = retainedPlans.length === 1 ? retainedPlans[0] : null;
  const scaleTarget = scaleSource && (scaleSource.pages.length === 1 || (scaleSource.pages.length === 0 && (scaleSource.page_count ?? 1) === 1))
    ? { documentId: scaleSource.document_id, name: scaleSource.document_name, page: scaleSource.pages[0] ?? 1, requireSinglePagePdf: scaleSource.pages.length === 0 }
    : null;
  const calibration = draft.conventions.calibration;
  const pointedScale: BriefTakeoffCalibration | undefined = scaleTarget && calibration?.document_id === scaleTarget.documentId
    && calibration.page === scaleTarget.page && calibration.reference_line && calibration.reference_length && calibration.reference_unit
    ? { documentId: scaleTarget.documentId, page: scaleTarget.page, referenceLine: calibration.reference_line,
      referenceLength: calibration.reference_length, referenceUnit: calibration.reference_unit }
    : undefined;
  const measuredScale = pointedScale ? checkBriefTakeoffScale(pointedScale) : null;
  // The collapsed scope says everything the launch confirms, its exclusions included.
  const scopeSummary = [[...(scope.buildings ?? []), ...scope.lots, ...scope.networks, ...scope.levels, ...scope.zones,
    ...(defaultInclusion ? [] : scope.inclusions)].join(" · ") || "tous les ouvrages des plans retenus",
  scope.exclusions.length ? `sauf ${scope.exclusions.join(" · ")}` : ""].filter(Boolean).join(", ");
  const sectionClass = "space-y-4";
  const headingClass = "scroll-mt-24 text-base font-semibold outline-none";
  const choiceBase = "flex min-h-11 cursor-pointer items-start gap-4 px-4 py-4 text-sm has-disabled:cursor-not-allowed";
  const unitField = (
    <label className="block max-w-xs space-y-1 text-sm font-medium"><span>Unité de restitution</span>
      <Input id={ids.unit} value={draft.conventions.unit ?? ""} onChange={(event) => changeConventions({ unit: event.target.value || null })} placeholder="u, m, m²…" />
    </label>
  );

  function sourceMeta(source: TakeoffPreparation["sources"][number]) {
    const plan = source.kind === "plan";
    const brief = briefPlans?.find(({ id: planId }) => planId === source.document_id);
    const pages = source.pages.length ? `page${source.pages.length > 1 ? "s" : ""} ${source.pages.join(", ")}`
      : source.page_count ? `${source.page_count} page${source.page_count > 1 ? "s" : ""}` : null;
    const state = planChoice?.planIds.includes(source.document_id) ? planChoice.describe(source.document_id)
      : brief ? BRIEF_READING_LABELS[brief.state]
        : briefPlans && plan ? "Indisponible pour un lancement avec le brief" : null;
    // The reading state stays its own text, apart from the plan's identity.
    return { identity: [plan ? (source.revision ? `Indice ${source.revision}` : "Indice inconnu") : KIND_LABELS[source.kind], pages].filter(Boolean).join(" · "), state };
  }

  return <div className="space-y-8" data-save-state={saveState}>
    <section aria-labelledby={ids.plans} className={sectionClass}>
      <h3 id={ids.plans} tabIndex={-1} className={headingClass}>{planChoice?.relaunch ? "Plans à relancer" : "Plans à lire"}</h3>
      {documentControls}
      {plansNotices}
      {/* While a launch saves and seals the preparation, nothing here may change the sources it confirms. */}
      <fieldset disabled={locked} className="min-w-0"><PlanRevisionChoices draft={draft} onChange={onChange} projectId={projectId} /></fieldset>
      {draft.sources.length > 0 ? <ul className="divide-y divide-border rounded-control border border-border bg-surface">
        {draft.sources.map((source) => {
          const choice = planChoice?.planIds.includes(source.document_id) ? planChoice : null;
          const brief = briefPlans?.find(({ id: planId }) => planId === source.document_id);
          const briefUnavailable = Boolean(briefPlans && source.kind === "plan" && (!brief || brief.state === "analysed" || brief.state === "in_progress"));
          const checked = choice ? choice.chosen.includes(source.document_id)
            : !briefUnavailable && (source.active || (source.alternate_of !== undefined && retainedIds.has(source.document_id)));
          const disabled = locked || (choice ? choice.unavailable(source.document_id) : briefUnavailable || unresolved.has(source.document_id));
          const meta = sourceMeta(source);
          return <li key={source.document_id} className="space-y-2 px-4 py-2 sm:px-4">
            <div className="flex flex-wrap items-start gap-x-4">
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-start gap-4 py-2 has-disabled:cursor-not-allowed">
                <input type="checkbox" className="mt-1 size-4 shrink-0" checked={checked} disabled={disabled}
                  aria-label={choice ? [source.document_name, choice.describe(source.document_id)].filter(Boolean).join(" ") : `Utiliser ${source.document_name}`}
                  onChange={(event) => {
                    if (choice) choice.onChoose(source.document_id, event.target.checked);
                    else {
                      changeSource(source.document_id, { active: event.target.checked });
                      // A plan made active joins the plans to choose: it is chosen by the same click.
                      if (planChoice && source.kind === "plan") planChoice.onChoose(source.document_id, event.target.checked);
                    }
                  }} />
                <span className="min-w-0">
                  <span className="block text-sm font-medium wrap-anywhere">{source.document_name}</span>
                  <span className="block text-sm text-muted-foreground">{meta.identity}{meta.state && <> · <span>{meta.state}</span></>}</span>
                  {/* A plan is read to measure; only a piece read otherwise (CCTP, DPGF) says its role (TI-775). */}
                  {checked && source.kind !== "plan" && sourceRole(source.kind) && <span className="block text-sm text-muted-foreground">{sourceRole(source.kind)}</span>}
                </span>
              </label>
              {isPreparationSourceOutOfDossier(draft, source, availableIds) ? null : <div className="py-1 max-sm:[&_button]:min-h-11">
                <TakeoffPreparationSourcePreview projectId={projectId} documentId={source.document_id} name={source.document_name} page={source.pages[0]} kind={source.kind} />
              </div>}
            </div>
            {draft.provenance && getUnresolvedRevisionReading(source) && <fieldset disabled={locked} className="min-w-0">
              <RevisionReadingChoice source={source} onChange={(patch) => changeSource(source.document_id, patch)} />
            </fieldset>}
            {isPreparationSourceOutOfDossier(draft, source, availableIds) && <fieldset disabled={locked} className="min-w-0">
              <SourceOutOfDossier source={source} onRemove={() => onChange(removePreparationSource(draft, source.document_id))} />
            </fieldset>}
          </li>;
        })}
      </ul> : <p className="text-sm text-muted-foreground">Aucune pièce disponible. Ajoutez vos documents avant de poursuivre.</p>}
      <p className="text-sm text-muted-foreground">Un plan manque ? <Link href={`/dashboard/affaires/${projectId}/plans`} className="text-primary underline">Gérer les plans du dossier</Link></p>
    </section>

    <section aria-labelledby={ids.quantities} className={sectionClass}>
      <h3 id={ids.quantities} tabIndex={-1} className={headingClass}>Quantités à relever</h3>
      <fieldset disabled={locked} className="min-w-0">
        <div role="radiogroup" aria-labelledby={ids.quantities} className="divide-y divide-border rounded-control border border-border bg-surface">
          <label className={`${choiceBase} has-checked:bg-surface-subtle`}>
            <input type="radio" name={`${id}-objective`} className="mt-1 size-4 shrink-0" checked={mode === "measure_all"}
              onChange={() => chooseObjective("measure_all")} aria-describedby={`${id}-all-help`} />
            <span className="min-w-0">
              <span className="block font-medium">{TAKEOFF_PREPARATION_OBJECTIVES.measure_all}</span>
              <span id={`${id}-all-help`} className="block text-muted-foreground">Comptages, longueurs et surfaces, dans l’unité de chaque ouvrage. Comptages à vérifier un par un, longueurs et surfaces à relire.</span>
            </span>
          </label>
          <div className="has-checked:bg-surface-subtle">
            <label className={choiceBase}>
              <input type="radio" name={`${id}-objective`} className="mt-1 size-4 shrink-0" checked={mode === "pick"}
                onChange={() => chooseObjective(null)} aria-describedby={`${id}-pick-help`} />
              <span className="min-w-0">
                <span className="block font-medium">Choisir les mesures</span>
                <span id={`${id}-pick-help`} className="block text-muted-foreground">Limiter le relevé à certains types de quantités.</span>
              </span>
            </label>
            {mode === "pick" && <div role="group" aria-label="Mesures à relever" className="grid gap-1 px-4 pb-4 pl-12 sm:grid-cols-2">
              {MEASURES.map((value) => <label key={value} className="flex min-h-11 cursor-pointer items-start gap-2 py-2 text-sm">
                <input type="checkbox" className="mt-1 size-4 shrink-0" checked={objectives.includes(value)}
                  aria-labelledby={`${id}-${value}-label`} aria-describedby={`${id}-${value}-note`} onChange={(event) => toggleObjective(value, event.target.checked)} />
                <span className="min-w-0"><span id={`${id}-${value}-label`} className="block font-medium">{OPERATIONS[value].label}</span>
                  <span id={`${id}-${value}-note`} className="block text-xs text-muted-foreground">{OPERATIONS[value].note}</span></span>
              </label>)}
            </div>}
          </div>
          <div className="has-checked:bg-surface-subtle">
            <label className={choiceBase}>
              <input type="radio" name={`${id}-objective`} className="mt-1 size-4 shrink-0" checked={mode === "estimate"}
                onChange={() => chooseObjective("estimate")} aria-describedby={`${id}-estimate-help`} />
              <span className="min-w-0">
                <span className="block font-medium">{TAKEOFF_PREPARATION_OBJECTIVES.estimate}</span>
                <span id={`${id}-estimate-help`} className="block text-muted-foreground">Quantités indicatives, chacune avec son hypothèse à valider.</span>
              </span>
            </label>
            {estimate && <div className="px-4 pb-4 pl-12">{unitField}</div>}
          </div>
        </div>
      </fieldset>

      {(hasGeometry || mode === "measure_all") && <fieldset id={ids.scale} tabIndex={-1} disabled={locked}
        className="min-w-0 space-y-4 rounded-control border border-border p-4 outline-none focus-visible:ring-2 focus-visible:ring-primary sm:p-4">
        <legend className="px-1 text-sm font-medium">Échelle du plan</legend>
        {measuredScale && <p className="text-sm" role="status">Échelle calculée · 1:{formatDenominator(measuredScale.denominator)} · page {scaleTarget?.page}</p>}
        {hasGeometry && <label className="block max-w-sm space-y-1 text-sm font-medium"><span>Base de mesure</span>
          <NativeSelect value={draft.conventions.measurement_basis} onChange={(event) => {
            const basis = event.target.value as TakeoffPreparation["conventions"]["measurement_basis"];
            changeConventions({ measurement_basis: basis, calibration: null,
              ...(basis === "documentary_evidence" && { uncertainty_policy: draft.conventions.uncertainty_policy ?? "report_missing" }) });
          }}>
            {draft.conventions.measurement_basis === "unknown" && <option value="unknown">À choisir</option>}
            {draft.conventions.measurement_basis === "documented" && <option value="documented">Quantités ou comptage documentaire</option>}
            <option value="documentary_evidence">Cotes et preuves du dossier</option>
            <option value="dimensioned">Cotes explicites sur le plan</option>
            <option value="calibrated">Échelle par calibration</option>
          </NativeSelect>
        </label>}
        <p className="text-sm text-muted-foreground">{!hasGeometry ? "Facultatif : pointez une distance connue pour mesurer les longueurs et les surfaces à l’échelle."
          : draft.conventions.measurement_basis === "documentary_evidence"
          ? "Les longueurs se lisent sur les cotes du dossier. Pointez une distance connue pour mesurer à l’échelle."
          : "Pointez une distance connue sur le plan. Si la page porte plusieurs échelles, utilisez les cotes des vues concernées."}</p>
        {scaleTarget ? <TakeoffScaleDialog key={`${scaleTarget.documentId}:${scaleTarget.page}:${scaleSource?.content_hash}`}
          projectId={projectId} target={scaleTarget} calibration={pointedScale} onApply={(reference) => {
            // A scale holds only for explicit measures: « Tout mesurer » becomes counts, lengths and areas.
            const prepared = mode === "measure_all" ? changeTakeoffObjective(draft, [...TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES]) : draft;
            const sourcesWithPage = scaleTarget.requireSinglePagePdf && scaleSource?.page_count == null
              ? prepared.sources.map((source) => source.document_id === reference.documentId ? { ...source, pages: [reference.page], confirmed: false } : source)
              : prepared.sources;
            onChange({ ...prepared, sources: sourcesWithPage, conventions: { ...prepared.conventions, measurement_basis: "calibrated", confirmed: false,
              uncertainty_policy: prepared.conventions.uncertainty_policy ?? "report_missing",
              calibration: { document_id: reference.documentId, page: reference.page, reference_length: reference.referenceLength,
                reference_unit: reference.referenceUnit, measured_span: dimensionSpan(reference.referenceLine.points),
                measured_span_unit: "pdf_points", reference_line: reference.referenceLine } } });
          }} /> : <p className="text-sm text-muted-foreground">Pour pointer l’échelle, ne retenez qu’un plan et une page.</p>}
        {draft.conventions.measurement_basis === "calibrated" && <details className="space-y-4 text-sm">
          <summary className="min-h-11 cursor-pointer py-2 font-medium sm:min-h-0">Saisir une référence déjà mesurée</summary>
          <div className="space-y-4 pt-1"><ManualCalibrationFields draft={draft} onChange={onChange} /></div>
        </details>}
      </fieldset>}

      <details open={scopeOpen} onToggle={(event) => setScopeOpen(event.currentTarget.open)} className="text-sm">
        <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 py-2 sm:min-h-0">
          <span className="text-muted-foreground">Périmètre : {scopeSummary}</span>
          <span className="font-medium text-primary underline underline-offset-4">Restreindre</span>
        </summary>
        <fieldset id={ids.scope} tabIndex={-1} disabled={locked} className="min-w-0 space-y-4 pt-2 outline-none">
          <legend className="sr-only">Périmètre</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <ListField label="Réseaux" values={scope.networks} onChange={(values) => changeScope("networks", values)} placeholder="Ex. Eau froide, Eau chaude sanitaire" />
            <ListField label="Éléments à relever" values={defaultInclusion ? [] : scope.inclusions} multiline placeholder="Ex. Vannes d’arrêt, Conduites Ø 20"
              onChange={(values) => changeScope("inclusions", values.length || !draft.provenance ? values : [DEFAULT_DOSSIER_SCOPE_INCLUSION])} />
          </div>
          <ScopeFilterFields scope={scope} onChange={changeScope} />
        </fieldset>
      </details>
    </section>

    {draft.unknowns.length > 0 && <section aria-labelledby={ids.questions} className={sectionClass}>
      <h3 id={ids.questions} tabIndex={-1} className={headingClass}>Points à préciser</h3>
      <fieldset disabled={locked} className="min-w-0 space-y-4">
        <PreparationUnknownFields draft={draft} onChange={onChange} projectId={projectId} availableSources={availableSources} orderedQuestionIds={orderedQuestionIds} effectiveSources={sources} />
      </fieldset>
    </section>}

    <details open={advancedOpen} onToggle={(event) => setAdvancedOpen(event.currentTarget.open)} className="border-t border-border pt-4">
      <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-muted-foreground sm:min-h-0">Réglages avancés</summary>
      <fieldset disabled={locked} className="mt-4 min-w-0 space-y-6">
        {retained.length > 0 && <div id={ids.pages} tabIndex={-1} className="space-y-4 outline-none">
          <h4 className="text-sm font-semibold">Pages et référence des plans</h4>
          {retained.map((source) => <div key={source.document_id} className="space-y-2">
            <p className="text-sm font-medium wrap-anywhere">{source.document_name}</p>
            <div className="grid gap-4 sm:grid-cols-2">
              <PagesField name={source.document_name} pages={source.pages_before_deduplication ?? source.pages} onChange={(pages) => changeSource(source.document_id, { pages })} />
              {source.kind === "plan" && <label className="block space-y-1 text-sm"><span>Référence du plan (facultative)</span>
                <Input aria-label={`Référence du plan de ${source.document_name}`} value={getDeclaredPlanReference(source) ?? ""}
                  placeholder="Commune à plusieurs indices" onChange={(event) => {
                    const reference = event.target.value.trim() || null;
                    changeSource(source.document_id, { declared_logical_document_id: reference, logical_document_id: reference, inferred_logical_reference: false });
                  }} />
              </label>}
            </div>
          </div>)}
        </div>}
        {!estimate && draft.objective !== "measure_all" && draft.conventions.unit_mode !== "per_item" && unitField}
        {triage}
        <div className="space-y-4">
          <h4 className="text-sm font-semibold">Usages des quantités</h4>
          {USAGES.map((value) => <div key={value} className="space-y-4">
            <label className="flex min-h-11 cursor-pointer items-start gap-2 text-sm has-disabled:cursor-not-allowed">
              <input type="checkbox" className="mt-1 size-4 shrink-0" checked={objectives.includes(value)} disabled={estimate}
                aria-labelledby={`${id}-${value}-label`} aria-describedby={`${id}-${value}-note`} onChange={(event) => toggleObjective(value, event.target.checked)} />
              <span className="min-w-0"><span id={`${id}-${value}-label`} className="block font-medium">{OPERATIONS[value].label}</span>
                <span id={`${id}-${value}-note`} className="block text-xs text-muted-foreground">{estimate ? "Indisponible avec une estimation." : OPERATIONS[value].note}</span></span>
            </label>
            {value === "prepare_purchase" && objectives.includes(value) && <PurchaseConventionsFields draft={draft} onChange={onChange} focusId={ids.purchase} />}
          </div>)}
        </div>
        {objectives.some((value) => value !== "measure_all" && value !== "estimate") && <label className="block max-w-sm space-y-1 text-sm font-medium"><span>Si une quantité est incertaine</span>
          <NativeSelect value={draft.conventions.uncertainty_policy ?? "report_missing"}
            onChange={(event) => changeConventions({ uncertainty_policy: event.target.value === "allow_estimates" ? "allow_estimates" : "report_missing" })}>
            <option value="report_missing">Relever les quantités justifiées</option>
            <option value="allow_estimates">Estimer aussi les quantités incertaines</option>
          </NativeSelect>
          <small className="block font-normal text-muted-foreground">{draft.conventions.uncertainty_policy === "allow_estimates"
            ? "Chaque quantité déduite porte son hypothèse à vérifier." : "Une quantité impossible à établir est signalée pour vérification."}</small>
        </label>}
        {assistance(goToStep)}
        {profiles}
        <TakeoffPreparationQuestionInput draft={draft} onChange={onChange} />
        {(!analysisOnly || draft.destination.kind === "estimate_review" || destinationControls) && <div id={ids.destination} tabIndex={-1} className="space-y-4 outline-none">
          <h4 className="text-sm font-semibold">Destination des résultats</h4>
          {destinationControls}
          {destinationMismatch && <div className="space-y-2 rounded-control border border-border bg-surface-subtle p-4">
            <p className="text-sm text-muted-foreground">La destination de la préparation diffère de la version cible sélectionnée.</p>
            <Button type="button" variant="outline" size="sm" onClick={() => onChange({ ...draft, destination: { ...draft.destination, estimate_version_id: estimateVersionId, confirmed: false } })}>Utiliser la version cible sélectionnée</Button>
          </div>}
          {analysisOnly ? draft.destination.kind === "estimate_review" && <AnalysisOnlyDestinationNotice draft={draft} onChange={onChange} />
            : <><DestinationField draft={draft} onChange={onChange} estimateVersionId={estimateVersionId} analysisOnly={false} />
              <ReviewerField draft={draft} onChange={onChange} /></>}
        </div>}
        <div id={ids.ai} tabIndex={-1} className="space-y-4 outline-none">
          <h4 className="text-sm font-semibold">Réglages IA</h4>
          {aiSettings}
        </div>
        {newAnalysis}
      </fieldset>
    </details>

    <section aria-label="Lancement" className="space-y-4 rounded-card border border-border bg-surface p-4 sm:p-6">
      <div aria-live="polite">
        {missing.length > 0 && <div className="space-y-2">
          <p id={`${id}-missing`} className="text-sm font-medium">Pour lancer le métré</p>
          <ul aria-labelledby={`${id}-missing`} className="space-y-1">
            {missing.map((item) => <li key={item.key}>
              <Button type="button" variant="link" className="h-auto! min-h-11 whitespace-normal text-left text-sm font-normal sm:min-h-0" onClick={() => goTo(item.target)}>{item.message}</Button>
            </li>)}
          </ul>
        </div>}
      </div>
      {launch.notices}
      {launch.payment && <div id={ids.payment} tabIndex={-1} className="space-y-4 outline-none">{launch.payment}</div>}
      {launch.errors}
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 text-sm">
          <p className="font-medium">{launch.summary}</p>
          {launch.destination && <div className="text-muted-foreground">{launch.destination}</div>}
          {launch.payer && <div className="text-muted-foreground">{launch.payer}</div>}
        </div>
        <div className="max-sm:w-full [&>button]:min-h-11 [&>button]:max-sm:w-full">{launch.button}</div>
      </div>
      <p className="text-xs text-muted-foreground">{analysisOnly
        ? "Les quantités relevées restent à vérifier dans la revue avant tout envoi au devis."
        : "Les quantités relevées restent à vérifier dans la revue avant toute application au devis."}{estimate ? " Une estimation reste une hypothèse." : ""}</p>
    </section>
  </div>;
}

/** « 2 plans · Longueurs, surfaces » : what the launch will read and measure. */
export function describeTakeoffPageLaunch(planCount: number, objective: TakeoffObjective) {
  const plans = `${planCount} plan${planCount > 1 ? "s" : ""}`;
  if (!objective) return `${plans} · mesures à choisir`;
  if (objective === "measure_all" || objective === "estimate") return `${plans} · ${TAKEOFF_PREPARATION_OBJECTIVES[objective]}`;
  const measures = getTakeoffObjectives(objective).map((value) => SHORT_MEASURES[value]).filter(Boolean).join(", ");
  return `${plans} · ${measures.charAt(0).toLocaleUpperCase("fr") + measures.slice(1)}`;
}
