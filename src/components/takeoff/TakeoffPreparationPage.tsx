"use client";

import { useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ChevronDown } from "lucide-react";

import {
  AnalysisOnlyDestinationNotice, changePreparationSource, DestinationField, ListField, ManualCalibrationFields, PagesField, PlanRevisionChoices,
  PreparationConfirmation, PreparationUnknownItems, PurchaseConventionsFields, ReviewerField, ScopeFilterFields, type PreparationSourceOption,
} from "@/components/takeoff/TakeoffPreparationFields";
import { TakeoffPreparationQuestionInput } from "@/components/takeoff/TakeoffPreparationQuestionInput";
import { TakeoffPreparationSourcesTable, type PreparationPlanChoice } from "@/components/takeoff/TakeoffPreparationSourcesTable";
import { TakeoffScaleDialog, TakeoffScalePreview } from "@/components/takeoff/TakeoffScaleDialog";
import { usePreparationHeaderSlot } from "@/components/takeoff/preparation-header-slot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { Steps, type Step } from "@/components/ui/steps";
import type { BriefPlanOption } from "@/lib/takeoff/brief-plan-choice";
import { checkBriefTakeoffScale, type BriefTakeoffCalibration } from "@/lib/takeoff/brief-takeoff-framing";
import { BatchSheetScales } from "./BatchSheetScales";
import { getDeclaredPlanReference } from "@/lib/takeoff/plan-revision-identity";
import {
  changeTakeoffObjective, getTakeoffObjectives, TAKEOFF_OBJECTIVE_DETAILS, TAKEOFF_OBJECTIVE_QUALIFICATIONS,
  TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES, TAKEOFF_PREPARATION_OBJECTIVES, TAKEOFF_SPECIFIC_OBJECTIVES,
  type TakeoffObjective, type TakeoffPreparation, type TakeoffPreparationIssue, type TakeoffSpecificObjective,
} from "@/lib/takeoff/preparation";
import { DEFAULT_DOSSIER_SCOPE_INCLUSION } from "@/lib/takeoff/preparation-from-dossier";
import { dimensionSpan, formatDenominator } from "@/lib/takeoff/vectors/scale";

import "./takeoff-preparation-page.css";

/** Where a missing piece is set: the launch list leads there, opening the step and the settings that hold it. */
export type TakeoffPageTarget = "plans" | "quantities" | "scope" | "unit" | "scale" | "questions" | "pages" | "purchase" | "destination" | "ai" | "payment"
  | "triage" | "conventions" | "launch";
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
const GEOMETRY_BASES = [
  { value: "documentary_evidence", label: "Preuves du dossier, par ouvrage", help: "Reprenez les mesures justifiées par les pièces du dossier. Les mesures sans preuve suffisante restent à vérifier." },
  { value: "dimensioned", label: "Cotes et échelles des feuilles", help: "Utilisez les cotes écrites sur les plans ou les rapports confirmés dans « Échelles de toutes les feuilles »." },
  { value: "calibrated", label: "Échelle calculée à partir d’une cote", help: "Pointez un segment de longueur connue sur le PDF ou saisissez ses deux mesures. La calibration s’applique à une seule page du métré." },
] as const;

const STEP_TITLES = ["Mes documents", "Ce que je veux mesurer", "Points à préciser", "Vérifier et lancer"] as const;
const LAUNCH_STEP = STEP_TITLES.length - 1;
/** The step that holds each target: the one place that says which step holds what. */
const STEP_OF: Record<TakeoffPageTarget, number> = {
  plans: 0, pages: 0, triage: 0, quantities: 1, scope: 1, unit: 1, scale: 1, purchase: 1, conventions: 1, questions: 2,
  destination: 3, ai: 3, payment: 3, launch: 3,
};
/** Where the assistance's proposed next step lands: the fields it talks about. */
const ASSISTANCE_TARGETS = { sources: "plans", scope: "scope", conventions: "conventions", questions: "questions", recap: "launch" } as const;
export type TakeoffAssistancePlace = keyof typeof ASSISTANCE_TARGETS;

function targetOf(issue: TakeoffPreparationIssue): TakeoffPageTarget {
  if (issue.code === "source_pages_invalid") return "pages";
  if (issue.path.startsWith("sources")) return "plans";
  if (issue.path.startsWith("scope")) return "scope";
  if (issue.code === "conventions_confirmation_required") return "questions";
  if (issue.path.startsWith("unknowns")) return "questions";
  if (issue.code === "destination_confirmation_required") return "launch";
  if (issue.path.startsWith("destination")) return "destination";
  if (issue.path === "conventions.purchase") return "purchase";
  if (issue.path === "conventions.unit") return "unit";
  if (issue.path.startsWith("conventions.measurement_basis") || issue.path.startsWith("conventions.calibration")) return "scale";
  return "quantities";
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count > 1 ? many : one}`;
}

/** « Longueurs, surfaces », « Tout mesurer »: what the launch measures, without its plans. */
function describeMeasures(objective: TakeoffObjective) {
  if (!objective) return "À choisir";
  if (objective === "measure_all" || objective === "estimate") return TAKEOFF_PREPARATION_OBJECTIVES[objective];
  const measures = getTakeoffObjectives(objective).map((value) => SHORT_MEASURES[value]).filter(Boolean).join(", ");
  return measures.charAt(0).toLocaleUpperCase("fr") + measures.slice(1);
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
  /** The preparation shown is the dossier's, never saved yet: the page offers to save it now. */
  unsaved?: boolean;
  onSaveNow?: () => void;
  briefPlans?: BriefPlanOption[];
  documentControls?: ReactNode;
  destinationControls?: ReactNode;
  /** The plans to read are chosen one by one (a request read plan by plan, a relaunch). */
  planChoice?: PreparationPlanChoice;
  /** What stops the launch on the current draft. */
  blockers: TakeoffPreparationIssue[];
  extraMissing: TakeoffPageMissing[];
  launchDisabled: boolean;
  /** The AI settings need the member's attention (unreadable, stale): they open with the advanced settings. */
  aiAttention: boolean;
  plansNotices: ReactNode;
  /** The assistance leads to the place it proposes, opened and in view. */
  assistance: (goTo: (place: TakeoffAssistancePlace) => void) => ReactNode;
  profiles: ReactNode;
  triage: ReactNode;
  aiSettings: ReactNode;
  newAnalysis: ReactNode;
  /** How many launches the server refused: each brings the focus back to the plans. */
  refusals?: number;
  launch: {
    summary: string; payer: ReactNode; button: ReactNode; notices: ReactNode; errors: ReactNode;
    /** Why the launch is held when no field of the page can lift it (another analysis, the brief): said from every step. */
    held?: string | null;
    /** Where the results go when it is an estimate version: never only inside the collapsed settings. */
    destination?: ReactNode;
    /** The AI settings a spending launch must show before its click (API key ceiling, payment to connect). */
    payment?: ReactNode;
  };
};

/** « Enregistré », « Enregistrement… », « Non enregistré »: the preparation's save state, beside the zone's title. */
function SaveStatus({ saveState, unsaved, onSaveNow, locked }: Readonly<{ saveState: string; unsaved: boolean; onSaveNow?: () => void; locked: boolean }>) {
  if (saveState === "loading") return null;
  const failed = saveState === "error";
  const label = failed || unsaved ? "Non enregistré" : saveState === "saved" ? "Enregistré" : "Enregistrement…";
  return <span className="takeoff-prep-save" role="status">
    <span className={failed ? "typo-data text-danger" : "typo-data text-muted-foreground"}>{label}</span>
    {(failed || unsaved) && onSaveNow ? <Button type="button" variant="link" size="sm" className="h-auto! min-h-11 px-0 sm:min-h-0"
      disabled={locked || saveState === "saving"} onClick={onSaveNow}>Enregistrer maintenant</Button> : null}
  </span>;
}

/**
 * « Préparer le métré » on the affaire, in four numbered steps: the pieces to read, what to measure, the points to
 * clarify, then the check and the launch. One step is shown at a time, the others kept as typed; each ends with its
 * « Continuer » and, folded, its own advanced settings. Beside the steps, « Ce métré » says what the launch will do and
 * what still stops it; what holds the launch beyond any field is said above the steps, whatever the step.
 */
export function TakeoffPreparationPage({
  projectId, draft, sources, availableSources, onChange, locked, analysisOnly, estimateVersionId, orderedQuestionIds, saveState, unsaved = false,
  onSaveNow, briefPlans, documentControls, destinationControls, planChoice, blockers, extraMissing, launchDisabled, aiAttention, plansNotices,
  assistance, profiles, triage, aiSettings, newAnalysis, launch, refusals = 0,
}: TakeoffPreparationPageProps) {
  const id = useId();
  const ids = {
    plans: `${id}-plans`, quantities: `${id}-quantities`, scope: `${id}-scope`, unit: `${id}-unit`, scale: `${id}-scale`,
    questions: `${id}-questions`, pages: `${id}-pages`, purchase: `${id}-purchase`, destination: `${id}-destination`, ai: `${id}-ai`, payment: `${id}-payment`,
    triage: `${id}-triage`, conventions: `${id}-conventions`, launch: `${id}-launch`,
  } satisfies Record<TakeoffPageTarget, string>;
  const headings = [ids.plans, ids.quantities, ids.questions, ids.launch];
  const headerSlot = usePreparationHeaderSlot();
  const objectives = getTakeoffObjectives(draft.objective);
  const estimate = draft.objective === "estimate";
  const mode = draft.objective === "measure_all" ? "measure_all" : estimate ? "estimate" : "pick";
  const hasGeometry = objectives.includes("measure_length") || objectives.includes("measure_area");
  const usageChosen = objectives.some((value) => (USAGES as readonly string[]).includes(value));

  const pending: TakeoffPageMissing[] = [
    ...extraMissing,
    ...(blockers.some(({ code }) => code === "source_confirmation_required")
      ? [{ key: "source-confirmation", message: "Confirmez les documents et les pages à analyser.", target: "plans" as const }] : []),
    ...blockers.filter(({ code }) => code !== "source_confirmation_required")
      .map((issue, index) => ({ key: `${issue.code}-${index}`, message: issue.message, target: targetOf(issue) })),
  ];
  // While another analysis holds the launch, the list says nothing: the notice beside the button says why.
  const missing = launchDisabled ? [] : pending;
  const destinationMismatch = !analysisOnly && draft.destination.kind === "estimate_review" && Boolean(estimateVersionId)
    && draft.destination.estimate_version_id !== estimateVersionId;
  const advancedTarget = (target: TakeoffPageTarget) => target === "pages" || target === "purchase" || target === "destination"
    || target === "ai" || target === "conventions" || (target === "unit" && !estimate);
  // A page triage proposed and not answered yet: no blocker, as before, but nobody launches every page without seeing it.
  const pendingTriage = draft.sources.some((source) => source.active && source.page_triage && !source.page_triage.accepted);
  // What the member must see in a step's advanced settings: they open by themselves, and close only on the member's click.
  const advancedNeeded = [
    missing.some(({ target }) => target === "pages") || blockers.some(({ code }) => code === "source_duplicate"),
    missing.some(({ target }) => target === "purchase" || (target === "unit" && !estimate)) || usageChosen
      || draft.conventions.uncertainty_policy === "allow_estimates",
    false,
    missing.some(({ target }) => target === "destination" || target === "ai") || destinationMismatch || aiAttention
      || (analysisOnly && draft.destination.kind === "estimate_review"),
  ];
  const [advancedOpen, setAdvancedOpen] = useState(advancedNeeded);
  const [advancedWasNeeded, setAdvancedWasNeeded] = useState(advancedNeeded);
  if (advancedNeeded.some((needed, index) => needed !== advancedWasNeeded[index])) {
    setAdvancedWasNeeded(advancedNeeded);
    setAdvancedOpen((open) => open.map((value, index) => value || (advancedNeeded[index] && !advancedWasNeeded[index])));
  }
  const openAdvanced = (step: number, open: boolean) => setAdvancedOpen((current) => current.map((value, index) => index === step ? open : value));

  // Open the first step that still needs the member, including unanswered page triage.
  const [openedOn] = useState(() => Math.min(LAUNCH_STEP, ...pending.map(({ target }) => STEP_OF[target]), ...(pendingTriage ? [STEP_OF.triage] : [])));
  const [step, setStep] = useState(openedOn);
  const [openedForTriage] = useState(pendingTriage && openedOn === STEP_OF.triage);
  useEffect(() => {
    // Opened for the proposal: it is brought into view, without taking the focus from where the page was opened.
    if (openedForTriage) document.getElementById(ids.triage)?.scrollIntoView?.({ block: "nearest" });
  }, [openedForTriage, ids.triage]);
  const { scope } = draft;
  const defaultInclusion = scope.inclusions.length === 1 && scope.inclusions[0] === DEFAULT_DOSSIER_SCOPE_INCLUSION;
  const filtered = [scope.networks, scope.levels, scope.zones, scope.lots, scope.buildings ?? [], scope.exclusions].some((values) => values.length > 0)
    || (!defaultInclusion && scope.inclusions.length > 0);
  const [scopeOpen, setScopeOpen] = useState(filtered);

  const [focus, setFocus] = useState<{ id: string; count: number } | null>(null);
  const [seenRefusals, setSeenRefusals] = useState(refusals);
  if (refusals !== seenRefusals) {
    setSeenRefusals(refusals);
    setStep(0);
    setFocus((previous) => ({ id: ids.plans, count: (previous?.count ?? 0) + 1 }));
  }
  useEffect(() => {
    if (!focus) return;
    const element = document.getElementById(focus.id) ?? document.getElementById(ids.quantities);
    element?.scrollIntoView?.({ block: "center" });
    element?.focus({ preventScroll: true });
  }, [focus, ids.quantities]);
  const moveFocus = (target: string) => setFocus((previous) => ({ id: target, count: (previous?.count ?? 0) + 1 }));
  function goTo(target: TakeoffPageTarget) {
    const holder = STEP_OF[target];
    setStep(holder);
    if (advancedTarget(target)) openAdvanced(holder, true);
    if (target === "scope") setScopeOpen(true);
    moveFocus(ids[target]);
  }
  function goToStep(next: number) {
    setStep(next);
    moveFocus(headings[next]);
  }
  const goToPlace = (place: TakeoffAssistancePlace) => goTo(ASSISTANCE_TARGETS[place]);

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

  const retained = sources.filter((source) => source.active);
  const retainedIds = new Set(retained.map((source) => source.document_id));
  const retainedPlans = retained.filter((source) => source.kind === "plan");
  const plansToRead = planChoice ? planChoice.chosen.length : retainedPlans.length;
  const openPoints = draft.unknowns.filter((unknown) => unknown.status === "open").length;
  const scaleSource = retainedPlans.length === 1 ? retainedPlans[0] : null;
  const scaleTarget = scaleSource && (scaleSource.pages.length === 1 || (scaleSource.pages.length === 0 && (scaleSource.page_count ?? 1) === 1))
    ? { documentId: scaleSource.document_id, name: scaleSource.document_name, page: scaleSource.pages[0] ?? 1, requireSinglePagePdf: scaleSource.pages.length === 0 }
    : null;
  const calibration = draft.conventions.calibration;
  const basisHelp = GEOMETRY_BASES.find(({ value }) => value === draft.conventions.measurement_basis)?.help;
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
  const unitField = (
    <label className="takeoff-prep-field"><span>Unité de restitution</span>
      <Input id={ids.unit} className="h-10" value={draft.conventions.unit ?? ""} onChange={(event) => changeConventions({ unit: event.target.value || null })} placeholder="u, m, m²…" />
    </label>
  );

  const heading = (index: number, text: string) =>
    <h3 id={headings[index]} tabIndex={-1} className="takeoff-prep-heading">{text}</h3>;
  // Locked, every step still opens and reads: what only reads or chooses where to look (a plan's preview, the plan set,
  // « Voir le tri proposé », the notices) stays usable, as before the steps; the fields that change what the launch
  // confirms are each in a disabled fieldset (`edits`), or disable themselves (the sources table, the AI settings).
  const body = (index: number, children: ReactNode) => <div className="takeoff-prep-step-body">{children}</div>;
  const edits = (children: ReactNode) => <fieldset disabled={locked} className="min-w-0 space-y-4">{children}</fieldset>;
  const advanced = (index: number, children: ReactNode, focusId?: string) => <details open={advancedOpen[index]} className="takeoff-prep-advanced"
    onToggle={(event) => { const open = event.currentTarget.open; if (open !== advancedOpen[index]) openAdvanced(index, open); }}>
    <summary><span>Réglages avancés</span><ChevronDown aria-hidden="true" className="size-3.5" /></summary>
    <fieldset id={focusId} tabIndex={focusId ? -1 : undefined} disabled={locked} className="takeoff-prep-advanced-body outline-none">{children}</fieldset>
  </details>;
  const foot = (index: number) => <div className="takeoff-prep-foot">
    {index > 0 ? <Button type="button" variant="ghost" className="h-10" onClick={() => goToStep(index - 1)}>Retour</Button> : <span />}
    <Button type="button" className="h-10" onClick={() => goToStep(index + 1)}>Continuer</Button>
  </div>;

  function documentsStep() {
    return <>
      {body(0, <>
        {heading(0, planChoice?.relaunch ? "Plans à relancer" : "Plans à lire")}
        {documentControls}
        {plansNotices}
        {/* While a launch saves and seals the preparation, nothing here may change the sources it confirms. */}
        {edits(<PlanRevisionChoices draft={draft} onChange={onChange} projectId={projectId} />)}
        {draft.sources.length > 0 ? <TakeoffPreparationSourcesTable projectId={projectId} draft={draft} onChange={onChange} availableSources={availableSources}
          retainedIds={retainedIds} locked={locked} planChoice={planChoice} briefPlans={briefPlans} labelledBy={ids.plans} />
          : <p className="takeoff-prep-note">Aucune pièce disponible. Ajoutez vos documents avant de poursuivre.</p>}
        <p className="takeoff-prep-note">Un plan manque ? <Link href={`/dashboard/affaires/${projectId}/plans`} className="text-primary underline">Gérer les plans du dossier</Link></p>
        {edits(<div id={ids.triage} tabIndex={-1} className="min-w-0 scroll-mt-24 outline-none">{triage}</div>)}
        {retained.length > 0 && edits(<PreparationConfirmation label="Je confirme les documents et les pages à analyser"
          checked={retained.every((source) => source.confirmed)} onChange={(confirmed) => onChange({ ...draft,
            sources: draft.sources.map((source) => retainedIds.has(source.document_id) ? { ...source, confirmed } : source),
          })} />)}
      </>)}
      {foot(0)}
      {retained.length > 0 ? advanced(0, <div id={ids.pages} tabIndex={-1} className="space-y-4 outline-none">
        <h4 className="text-sm font-semibold">Pages et référence des plans</h4>
        {retained.map((source) => <div key={source.document_id} className="space-y-2">
          <OneLine as="p" className="text-sm font-medium">{source.document_name}</OneLine>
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
      </div>) : null}
    </>;
  }

  function choiceRow(input: ReactNode, title: string, help: string, helpId: string) {
    return <label className="takeoff-prep-choice">
      {input}
      <span className="takeoff-prep-choice-text">
        <span className="font-medium">{title}</span>
        <span id={helpId} className="takeoff-prep-choice-help">{help}</span>
      </span>
    </label>;
  }

  function quantitiesStep() {
    return <>
      {body(1, <>
      {heading(1, "Quantités à relever")}
      <fieldset disabled={locked} className="min-w-0">
        <div role="radiogroup" aria-labelledby={ids.quantities} className="takeoff-prep-choices">
          {choiceRow(<input type="radio" name={`${id}-objective`} className="size-4 shrink-0" checked={mode === "measure_all"}
            onChange={() => chooseObjective("measure_all")} aria-describedby={`${id}-all-help`} />,
          TAKEOFF_PREPARATION_OBJECTIVES.measure_all,
          "Comptages, longueurs et surfaces, dans l’unité de chaque ouvrage. Comptages à vérifier un par un, longueurs et surfaces à relire.", `${id}-all-help`)}
          <div>
            {choiceRow(<input type="radio" name={`${id}-objective`} className="size-4 shrink-0" checked={mode === "pick"}
              onChange={() => chooseObjective(null)} aria-describedby={`${id}-pick-help`} />,
            "Choisir les mesures", "Limiter le relevé à certains types de quantités.", `${id}-pick-help`)}
            {mode === "pick" && <div role="group" aria-label="Mesures à relever" className="takeoff-prep-measures">
              {MEASURES.map((value) => <label key={value} className="takeoff-prep-choice">
                <input type="checkbox" className="size-4 shrink-0" checked={objectives.includes(value)}
                  aria-labelledby={`${id}-${value}-label`} aria-describedby={`${id}-${value}-note`} onChange={(event) => toggleObjective(value, event.target.checked)} />
                <span className="takeoff-prep-choice-text"><span id={`${id}-${value}-label`} className="font-medium">{OPERATIONS[value].label}</span>
                  <span id={`${id}-${value}-note`} className="takeoff-prep-choice-help">{OPERATIONS[value].note}</span></span>
              </label>)}
            </div>}
          </div>
          <div>
            {choiceRow(<input type="radio" name={`${id}-objective`} className="size-4 shrink-0" checked={mode === "estimate"}
              onChange={() => chooseObjective("estimate")} aria-describedby={`${id}-estimate-help`} />,
            TAKEOFF_PREPARATION_OBJECTIVES.estimate, "Quantités indicatives, chacune avec son hypothèse à valider.", `${id}-estimate-help`)}
            {estimate && <div className="takeoff-prep-measures">{unitField}</div>}
          </div>
        </div>
      </fieldset>

      {(hasGeometry || mode === "measure_all") && <fieldset id={ids.scale} tabIndex={-1} disabled={locked} className="takeoff-prep-scale">
        <legend>Échelle du plan</legend>
        {measuredScale && <p className="text-sm" role="status">Échelle calculée · 1:{formatDenominator(measuredScale.denominator)} · page {scaleTarget?.page}</p>}
        <div className="takeoff-prep-scale-row">
          {hasGeometry && <label className="takeoff-prep-field"><span>Base de mesure</span>
            <NativeSelect className="h-10" value={draft.conventions.measurement_basis} aria-describedby={basisHelp ? `${id}-scale-basis-help` : undefined} onChange={(event) => {
              const basis = event.target.value as TakeoffPreparation["conventions"]["measurement_basis"];
              changeConventions({ measurement_basis: basis, calibration: null,
                ...(basis === "documentary_evidence" && { uncertainty_policy: draft.conventions.uncertainty_policy ?? "report_missing" }) });
            }}>
              {draft.conventions.measurement_basis === "unknown" && <option value="unknown">À choisir</option>}
              {draft.conventions.measurement_basis === "documented" && <option value="documented">Quantités ou comptage documentaire</option>}
              {GEOMETRY_BASES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </NativeSelect>
          </label>}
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
            }} /> : null}
        </div>
        {hasGeometry && basisHelp && <p id={`${id}-scale-basis-help`} className="takeoff-prep-note">{basisHelp}</p>}
        {(!scaleTarget || (scaleTarget.requireSinglePagePdf && scaleSource?.page_count == null)) &&
          <TakeoffScalePreview projectId={projectId} plans={retainedPlans} />}
        {scaleTarget ? <p className="takeoff-prep-note">Pour calibrer l’échelle, pointez les deux extrémités d’une cote connue et indiquez sa longueur réelle. Si la page comporte plusieurs échelles, utilisez les cotes de chaque vue.</p>
          : <div className="space-y-1">
              <p className="takeoff-prep-note">Pour appliquer le pointage au métré, retenez uniquement le plan et la page à calibrer, puis revenez à « Ce que je veux mesurer ».</p>
              <Button type="button" size="sm" variant="outline" onClick={() => goTo(scaleSource ? "pages" : "plans")}>
                {scaleSource ? "Choisir la page à calibrer" : "Choisir le plan à calibrer"}
              </Button>
            </div>}
        {draft.conventions.measurement_basis === "calibrated" && <details className="space-y-4 text-sm">
          <summary className="min-h-11 cursor-pointer py-2 font-medium sm:min-h-0">Saisir une référence déjà mesurée</summary>
          <div className="space-y-4 pt-1">
            <p className="takeoff-prep-note">Choisissez le plan et le numéro de page du PDF, en commençant à 1. Saisissez deux mesures du même segment.</p>
            <ul className="takeoff-prep-note list-disc space-y-1 ps-4">
              <li><strong>Longueur de référence</strong> — la longueur réelle indiquée par la cote, par exemple 5 m.</li>
              <li><strong>Portée mesurée sur le plan</strong> — la longueur du segment sur la feuille à 100 %, par exemple 100 mm pour cette cote au 1/50. Vous pouvez aussi la renseigner en points du PDF d’origine.</li>
            </ul>
            <ManualCalibrationFields draft={draft} onChange={onChange} />
          </div>
        </details>}
        <BatchSheetScales projectId={projectId} sources={draft.sources} onApply={values=>{
          const prepared=mode==="measure_all"?changeTakeoffObjective(draft,[...TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES]):draft;
          onChange({...prepared,sources:prepared.sources.map(s=>values.has(s.document_id)?{...s,sheet_scales:values.get(s.document_id),confirmed:false}:s),
            conventions:{...prepared.conventions,measurement_basis:prepared.conventions.measurement_basis==="calibrated"?"calibrated":"dimensioned",confirmed:false}});
        }}/>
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
      {edits(<div className="space-y-2">
        <PreparationConfirmation label={objectives.length > 1 ? "Je confirme ces objectifs" : "Je confirme cet objectif"}
          checked={draft.objective_confirmed} onChange={(confirmed) => onChange({ ...draft, objective_confirmed: confirmed })} />
        <PreparationConfirmation label="Je confirme ce périmètre" checked={scope.confirmed}
          onChange={(confirmed) => onChange({ ...draft, scope: { ...scope, confirmed } })} />
      </div>)}
      </>)}
      {foot(1)}
      {advanced(1, <>
        {!estimate && draft.objective !== "measure_all" && draft.conventions.unit_mode !== "per_item" && unitField}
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
        {profiles}
      </>, ids.conventions)}
    </>;
  }

  function questionsStep() {
    return <>
      {body(2, <>
        {heading(2, "Points à préciser")}
        {edits(<>
          {draft.unknowns.length > 0 ? <PreparationUnknownItems draft={draft} onChange={onChange} projectId={projectId} availableSources={availableSources}
            orderedQuestionIds={orderedQuestionIds} effectiveSources={sources} />
            : <p className="takeoff-prep-note">Aucun point à préciser : le dossier répond à tout ce que le métré demande.</p>}
          <TakeoffPreparationQuestionInput draft={draft} onChange={onChange} />
          <PreparationConfirmation label="Je confirme les conventions de mesure" checked={draft.conventions.confirmed}
            onChange={(confirmed) => onChange({ ...draft, conventions: { ...draft.conventions, confirmed } })} />
        </>)}
      </>)}
      {foot(2)}
    </>;
  }

  function launchStep() {
    return <>
      {body(3, <>
      {heading(3, "Vérifier et lancer")}
      <section aria-label="Lancement" className="takeoff-prep-launch">
        {pendingTriage && <p className="takeoff-prep-sign-line">
          <StateSign kind="proposed" />
          <span>Un tri des pages proposé attend votre réponse : sans elle, le métré lit toutes les pages retenues.{" "}
            <Button type="button" variant="link" className="h-auto! min-h-11 px-0 align-baseline sm:min-h-0" onClick={() => goTo("triage")}>Voir le tri proposé</Button></span>
        </p>}
        {launch.notices}
        {launch.payment && <div id={ids.payment} tabIndex={-1} className="space-y-4 outline-none">{launch.payment}</div>}
        {edits(<PreparationConfirmation label="Je confirme la destination et la revue des résultats" checked={draft.destination.confirmed}
          onChange={(confirmed) => onChange({ ...draft, destination: { ...draft.destination, confirmed } })} />)}
        <div className="takeoff-prep-launch-row">
          <div className="min-w-0 text-sm">
            <p className="font-medium">{launch.summary}</p>
            {launch.destination && <div className="text-muted-foreground">{launch.destination}</div>}
            {launch.payer && <div className="text-muted-foreground">{launch.payer}</div>}
          </div>
          <div className="takeoff-prep-launch-button">{launch.button}</div>
        </div>
        <p className="takeoff-prep-note">{analysisOnly
          ? "Les quantités relevées restent à vérifier dans la revue avant tout envoi au devis."
          : "Les quantités relevées restent à vérifier dans la revue avant toute application au devis."}{estimate ? " Une estimation reste une hypothèse." : ""}</p>
      </section>
      </>)}
      {advanced(3, <>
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
      </>)}
    </>;
  }

  const stepMissing = STEP_TITLES.map((_, index) => pending.some(({ target }) => STEP_OF[target] === index));
  const descriptions = [
    plural(plansToRead, planChoice?.relaunch ? "plan à relancer" : "plan à lire", planChoice?.relaunch ? "plans à relancer" : "plans à lire"),
    `${describeMeasures(draft.objective)} · ${scopeSummary}`,
    draft.unknowns.length ? `${plural(openPoints, "point ouvert", "points ouverts")} sur ${draft.unknowns.length}` : "Aucun point à préciser",
    // Not the launch's own summary: the open step would say it twice.
    draft.destination.kind === "estimate_review" ? "Résultats en revue du devis" : "Résultats en analyse sans devis",
  ];
  const content = [documentsStep, quantitiesStep, questionsStep, launchStep];
  const toVerify = STEP_TITLES.map((_, index) => pendingTriage && index === STEP_OF.triage);
  const steps: Step[] = STEP_TITLES.map((title, index) => {
    const ready = index === LAUNCH_STEP ? !launchDisabled && pending.length === 0 : !stepMissing[index];
    return {
      id: String(index), title, description: descriptions[index],
      state: index === step ? "current" : index < LAUNCH_STEP && ready && !toVerify[index] ? "done" : "upcoming",
      end: index === LAUNCH_STEP && launchDisabled ? <Badge variant="neutral">En attente</Badge>
        : ready && toVerify[index] ? <Badge variant="warning"><StateSign kind="proposed" className="text-current" />À vérifier</Badge>
        : <Badge variant={ready ? "success" : "warning"}>{ready ? "Prêt" : "À compléter"}</Badge>,
      // Every step stays mounted: what was typed in one survives a change of step.
      content: <div className="takeoff-prep-step">{content[index]()}</div>,
    };
  });
  // A held launch is said above the steps, so its « En attente » is never read without its reason.
  const held = launchDisabled ? launch.held || "Le lancement n’est pas disponible pour le moment." : null;

  const saveStatus = <SaveStatus saveState={saveState} unsaved={unsaved} onSaveNow={onSaveNow} locked={locked} />;
  return <div className="takeoff-prep" data-save-state={saveState}>
    {headerSlot ? createPortal(saveStatus, headerSlot) : <div className="takeoff-prep-save-row">{saveStatus}</div>}
    <div className="takeoff-prep-card">
      <div role="status">{held && <p className="takeoff-prep-sign-line takeoff-prep-held">
        <StateSign kind="blocking" /><span>{held}</span>
      </p>}</div>
      <Steps mode="select" navigation keepContentMounted label="Étapes de préparation du métré" steps={steps} onSelect={(next) => goToStep(Number(next))} />
      <div className="takeoff-prep-assist">{assistance(goToPlace)}</div>
    </div>
    <aside className="takeoff-prep-aside" aria-labelledby={`${id}-summary`}>
      <h3 id={`${id}-summary`} className="takeoff-prep-aside-title">Ce métré</h3>
      <DefinitionList items={[
        { term: planChoice?.relaunch ? "Plans à relancer" : "Plans à lire", value: plansToRead },
        { term: "Mesures", value: describeMeasures(draft.objective), mono: false },
        { term: "Points ouverts", value: openPoints, tone: openPoints ? "warning" : "default" },
        { term: "Destination", value: draft.destination.kind === "estimate_review" ? "Revue du devis" : "Analyse sans devis", mono: false },
      ]} />
      <div aria-live="polite">
        {missing.length > 0 && <div className="takeoff-prep-missing">
          <p id={`${id}-missing`} className="text-sm font-medium">Pour lancer le métré</p>
          <ul aria-labelledby={`${id}-missing`} className="space-y-1">
            {missing.map((item) => <li key={item.key}>
              <Button type="button" variant="link" className="h-auto! min-h-11 whitespace-normal px-0 text-left text-sm font-normal sm:min-h-0" onClick={() => goTo(item.target)}>{item.message}</Button>
            </li>)}
          </ul>
        </div>}
      </div>
      {launch.errors}
    </aside>
  </div>;
}

/** « 2 plans · Longueurs, surfaces » : what the launch will read and measure. */
export function describeTakeoffPageLaunch(planCount: number, objective: TakeoffObjective) {
  return `${plural(planCount, "plan", "plans")} · ${objective ? describeMeasures(objective) : "mesures à choisir"}`;
}
