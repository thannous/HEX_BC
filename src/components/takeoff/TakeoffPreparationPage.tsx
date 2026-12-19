"use client";

import { preparationMethod } from "@/lib/takeoff/preparation-method";

import { useEffect, useId, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { ArrowRight, ArrowUp, ChevronDown, Scan, SlidersHorizontal } from "lucide-react";

import {
  AnalysisOnlyDestinationNotice, changePreparationSource, DestinationField, ListField, ManualCalibrationFields, PagesField, PlanRevisionChoices,
  PurchaseConventionsFields, ReviewerField, ScopeFilterFields, type PreparationPageEntry, type PreparationSourceOption,
} from "@/components/takeoff/TakeoffPreparationFields";
import { proposalSelection } from "@/lib/takeoff/dossier-item-proposal";
import { describePreparationItemList, TakeoffPreparationItemList } from "@/components/takeoff/TakeoffPreparationItemList";
import { describePreparationPoints, PreparationPoints } from "@/components/takeoff/TakeoffPreparationPoints";
import { TakeoffPreparationQuestionInput } from "@/components/takeoff/TakeoffPreparationQuestionInput";
import { confirmPreparation, isPreparationConfirmed, TakeoffPreparationRecap, type RecapRow } from "@/components/takeoff/TakeoffPreparationRecap";
import { TakeoffPreparationSourcesTable, type PreparationPlanChoice } from "@/components/takeoff/TakeoffPreparationSourcesTable";
import { scaleBook, zoneBookSchema, type ZoneSheet } from "@/lib/takeoff/sheet-zones";
import { MAX_TAKEOFF_PLAN_AREAS, type TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { canOutlinePage, measurementPages } from "@/lib/takeoff/scope-restrictions";
import { changePlanAreas } from "@/lib/takeoff/plan-scope";
import { describePlanSource, planViews, retainedContour } from "./preparation-scope";
import { TakeoffScopePreview } from "./TakeoffScopePreview";
import { PlanAreaDialog, TakeoffPlanAreas } from "@/components/takeoff/TakeoffPlanAreas";
import { usePreparationHeaderSlot } from "@/components/takeoff/preparation-header-slot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { DefinitionList } from "@/components/ui/definition-list";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { StateSign } from "@/components/ui/state-sign";
import { Steps, type Step } from "@/components/ui/steps";
import type { BriefPlanOption } from "@/lib/takeoff/brief-plan-choice";
import { checkBriefTakeoffScale, type BriefTakeoffCalibration } from "@/lib/takeoff/brief-takeoff-framing";
import { BatchSheetScales, SheetScalesRecap } from "./BatchSheetScales";
import { calibrationOrigin, type SheetScales } from "@/lib/takeoff/sheet-scale-retained";
import { TakeoffBuildingLevels } from "./TakeoffBuildingLevels";
import { plural } from "@/lib/text/plural";
import { getDeclaredPlanReference } from "@/lib/takeoff/plan-revision-identity";
import {
  changeTakeoffObjective, getTakeoffObjectives, TAKEOFF_OBJECTIVE_DETAILS, TAKEOFF_OBJECTIVE_QUALIFICATIONS,
  TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES, TAKEOFF_PREPARATION_OBJECTIVES, TAKEOFF_SPECIFIC_OBJECTIVES,
  takeoffProposalBlocker, type TakeoffObjective, type TakeoffPreparation, type TakeoffPreparationIssue, type TakeoffSpecificObjective,
} from "@/lib/takeoff/preparation";
import { DEFAULT_DOSSIER_SCOPE_INCLUSION } from "@/lib/takeoff/preparation-from-dossier";
import type { PreparationItemList } from "@/lib/takeoff/preparation-item-list-server";
import { dimensionSpan, formatDenominator } from "@/lib/takeoff/vectors/scale";

import "./takeoff-preparation-page.css";

/** Where a missing piece is set: the launch list leads there, opening the step and the settings that hold it. */
export type TakeoffPageTarget = "plans" | "quantities" | "scope" | "unit" | "scale" | "postes" | "questions" | "pages" | "purchase" | "destination"
  | "ai" | "payment" | "triage" | "conventions" | "confirm" | "launch";
export type TakeoffPageMissing = { key: string; message: string; target: TakeoffPageTarget; documentId?: string; issue?: TakeoffPreparationIssue };

const MEASURES = ["count", "measure_length", "measure_area", "extract_quantities"] as const satisfies readonly TakeoffSpecificObjective[];
const USAGES = ["compare_dpgf", "prepare_purchase"] as const satisfies readonly TakeoffSpecificObjective[];
const OPERATIONS: Record<TakeoffSpecificObjective, { label: string; note: string }> = {
  count: { label: "Compter les équipements", note: TAKEOFF_OBJECTIVE_QUALIFICATIONS.count ?? "" },
  measure_length: { label: "Mesurer les longueurs", note: TAKEOFF_OBJECTIVE_QUALIFICATIONS.measure_length ?? "" },
  measure_area: { label: "Mesurer les surfaces", note: TAKEOFF_OBJECTIVE_QUALIFICATIONS.measure_area ?? "" },
  extract_quantities: { label: "Reprendre les quantités écrites", note: "Les quantités gardent leur unité. Avec un comptage ou une mesure, MergeOne les compare au plan et vous laisse valider les écarts." },
  compare_dpgf: { label: "Comparer les quantités à la DPGF", note: TAKEOFF_OBJECTIVE_DETAILS.compare_dpgf },
  prepare_purchase: { label: "Préparer les quantités d’achat", note: TAKEOFF_OBJECTIVE_DETAILS.prepare_purchase },
};
const MEASUREMENT_UNITS: Partial<Record<TakeoffSpecificObjective, string>> = { count: "u", measure_length: "m", measure_area: "m²" };
const SHORT_MEASURES: Partial<Record<string, string>> = {
  count: "comptages", measure_length: "longueurs", measure_area: "surfaces", extract_quantities: "quantités écrites",
  compare_dpgf: "comparaison à la DPGF", prepare_purchase: "quantités d’achat",
};
const GEOMETRY_BASES = [
  { value: "documentary_evidence", label: "Preuves du dossier, par ouvrage", help: "Mesures reprises des pièces du dossier." },
  { value: "dimensioned", label: "Cotes et échelles des feuilles", help: "Échelle lue sur chaque feuille, à vérifier." },
  { value: "calibrated", label: "Échelle calculée à partir d’une cote", help: "Une cote connue, pointée sur une seule page." },
] as const;

/** Stable URLs also accept the two former steps as destinations within the second step. */
export const TAKEOFF_PAGE_STEPS = ["plans", "quantities", "launch"] as const;
export type TakeoffPageStep = (typeof TAKEOFF_PAGE_STEPS)[number];
export const TAKEOFF_PAGE_STEP_PARAM = "metreEtape";
const STEP_TITLES: Record<TakeoffPageStep, string> = {
  plans: "Plans et périmètre", quantities: "Postes et mesures", launch: "Vérifier et lancer",
};
const STEP_OF: Record<TakeoffPageTarget, TakeoffPageStep> = {
  plans: "plans", pages: "plans", triage: "plans", scope: "plans",
  quantities: "quantities", unit: "quantities", scale: "quantities", purchase: "quantities",
  conventions: "quantities", postes: "quantities", questions: "quantities",
  destination: "launch", ai: "launch", payment: "launch", confirm: "launch", launch: "launch",
};
/** The confirmations the launch asks for: all given by the one « Je confirme ce récapitulatif » of the last step. */
const CONFIRMATIONS = new Set(["source_confirmation_required", "objective_confirmation_required", "scope_confirmation_required",
  "conventions_confirmation_required", "destination_confirmation_required"]);
/** The step an address names (`metreEtape`), read once when the page opens. */
function requestedStep(): TakeoffPageStep | "perimetre" | "postes" | "questions" | null {
  if (typeof window === "undefined") return null;
  const value = new URLSearchParams(window.location.search).get(TAKEOFF_PAGE_STEP_PARAM);
  if (value === "perimetre" || value === "postes" || value === "questions") return value;
  return (TAKEOFF_PAGE_STEPS as readonly string[]).includes(value ?? "") ? value as TakeoffPageStep : null;
}
/** Where the assistance's proposed next step lands: the fields it talks about. */
const ASSISTANCE_TARGETS = { sources: "plans", scope: "scope", conventions: "conventions", questions: "questions", recap: "launch" } as const;
export type TakeoffAssistancePlace = keyof typeof ASSISTANCE_TARGETS;

function targetOf(issue: TakeoffPreparationIssue): TakeoffPageTarget {
  if (CONFIRMATIONS.has(issue.code)) return "confirm";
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
  savedAreas?: readonly TakeoffPlanArea[];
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
  /** Page entries refused by their field, by piece (the panel holds the launch while one is left). */
  pageEntries: Readonly<Record<string, PreparationPageEntry>>;
  onPageEntry: (documentId: string, entry: PreparationPageEntry | null) => void;
  launchDisabled: boolean;
  /** The AI settings need the member's attention (unreadable, stale): they open with the advanced settings. */
  aiAttention: boolean;
  plansNotices: ReactNode;
  /** The assistance leads to the place it proposes, opened and in view. */
  documentFraming?: ReactNode;
  assistance: (goTo: (place: TakeoffAssistancePlace) => void) => ReactNode;
  profiles: ReactNode;
  triage: ReactNode;
  aiSettings: ReactNode;
  newAnalysis: ReactNode;
  /** How many launches the server refused: each brings the focus back to the plans. */
  refusals?: number;
  /**
   * The list of items a launch reads, for « Postes à mesurer »: undefined while it is read (`itemListExpected`), null
   * where no launch reads one (the step does not show).
   */
  itemList?: PreparationItemList | null;
  itemListExpected?: boolean;
  /** The plan set the preparation reads: the proposal from the plans starts on it. */
  planSetId?: string | null;
  launch: {
    summary: string; payer: ReactNode; button: ReactNode; notices: ReactNode; errors: ReactNode;
    /** « Mesurer ce plan à la main », apart from the launch: the confirmed plans the member may open without a reading. */
    byHand?: ReactNode;
    /** Why the launch is held when no field of the page can lift it (another analysis, the brief): said from every step. */
    held?: string | null;
    /** Where the results go when it is an estimate version: never only inside the collapsed settings. */
    destination?: ReactNode;
    /** The AI settings a spending launch must show before its click (API key ceiling, payment to connect). */
    payment?: ReactNode;
    /**
     * A métré already launched that has not started: the state named on the last step (« Déjà lancé ») and, above the
     * launch, why it waits: the list of items to choose here, or the request's own reason.
     */
    waiting?: {
      label: string; itemList: boolean; reason: string | null;
      /** « Annuler ce lancement », for a member who may cancel it: said beside why the launch is held. */
      cancel?: ReactNode;
      /**
       * The métré launched runs: said above the steps with since when and on how many plans, with « Arrêter le reste du
       * métré » beside it for a member who may stop it; the launch row then says it runs instead of a held button.
       */
      running?: { progress: string | null; stop?: ReactNode };
    } | null;
  };
};

/** The whole preparation may still need saving even though the original contour was restored. */
function SaveStatus({ saveState, unsaved, onSaveNow, locked }: Readonly<{ saveState: string; unsaved: boolean; onSaveNow?: () => void; locked: boolean }>) {
  if (saveState === "loading") return null;
  const failed = saveState === "error";
  const label = failed ? "Échec de l’enregistrement" : unsaved ? "Préparation à enregistrer"
    : saveState === "saved" ? "Préparation enregistrée" : "Enregistrement…";
  return <span className="takeoff-prep-save" role="status">
    <span className={failed ? "typo-data text-danger" : "typo-data text-muted-foreground"}>{label}</span>
    {(failed || unsaved) && onSaveNow ? <Button type="button" variant="link" size="sm" className="h-auto! min-h-11 px-0 sm:min-h-0"
      disabled={locked || saveState === "saving"} onClick={onSaveNow}>Enregistrer maintenant</Button> : null}
  </span>;
}

/** Keep the three panels mounted so switching views never discards an unfinished field. */
export function TakeoffPreparationPage({
  projectId, draft, sources, availableSources, onChange, locked, analysisOnly, estimateVersionId, orderedQuestionIds, saveState, savedAreas = [], unsaved = false,
  onSaveNow, briefPlans, documentControls, destinationControls, planChoice, blockers, extraMissing, pageEntries, onPageEntry, launchDisabled, aiAttention, plansNotices,
  documentFraming, assistance, profiles, triage, aiSettings, newAnalysis, launch, refusals = 0, itemList, itemListExpected = false, planSetId = null,
}: TakeoffPreparationPageProps) {
  const id = useId();
  const ids = {
    plans: `${id}-plans`, quantities: `${id}-quantities`, scope: `${id}-scope`, unit: `${id}-unit`, scale: `${id}-scale`,
    questions: `${id}-questions`, pages: `${id}-pages`, purchase: `${id}-purchase`, destination: `${id}-destination`, ai: `${id}-ai`, payment: `${id}-payment`,
    triage: `${id}-triage`, conventions: `${id}-conventions`, launch: `${id}-launch`, postes: `${id}-postes`, confirm: `${id}-recap-confirm`,
  } satisfies Record<TakeoffPageTarget, string>;
  const [address] = useState(requestedStep);
  const fromBrief = address === "perimetre";
  const requested = fromBrief ? "scope" : address;
  // A métré already launched that waits on its list: the step that sets it is shown from the start.
  const waiting = launchDisabled ? launch.waiting : null;
  const running = waiting?.running ?? null;
  const method = preparationMethod(itemList, draft.measurement_method, waiting?.itemList);
  // While the list is read, its step shows only for an address that opens on it or a launch waiting on it; once read,
  // wherever a launch reads one.
  const postesShown = Boolean(itemList)
    || (itemList === undefined && itemListExpected && (requested === "postes" || Boolean(waiting?.itemList)));
  const headerSlot = usePreparationHeaderSlot();
  const objectives = getTakeoffObjectives(draft.objective);
  const estimate = draft.objective === "estimate";
  const mode = draft.objective === "measure_all" ? "measure_all" : estimate ? "estimate" : "pick";
  const canSetUncertainty = objectives.some(value => value !== "measure_all" && value !== "estimate");
  const hasGeometry = objectives.includes("measure_length") || objectives.includes("measure_area");
  const usageChosen = objectives.some((value) => (USAGES as readonly string[]).includes(value));

  // The confirmations are one, the last step's: one entry leads to it, whatever is left to confirm.
  const pending: TakeoffPageMissing[] = [
    ...extraMissing,
    ...blockers.flatMap((issue, index) => CONFIRMATIONS.has(issue.code) ? [] :
      [{ key: `${issue.code}-${index}`, message: issue.message, target: targetOf(issue), documentId: issue.source_document_id ?? undefined, issue }]),
    ...(blockers.some(({ code }) => CONFIRMATIONS.has(code))
      ? [{ key: "confirmation", message: "Cochez « Je confirme ce récapitulatif » avant de lancer.", target: "confirm" as const }] : []),
  ];
  // A brief awaiting confirmation still allows drawing, including after closing the plan.
  const missing = launchDisabled && !briefPlans ? pending.filter(item => !locked && item.target === "scope") : pending;
  const destinationMismatch = !analysisOnly && draft.destination.kind === "estimate_review" && Boolean(estimateVersionId)
    && draft.destination.estimate_version_id !== estimateVersionId;
  const advancedTarget = (target: TakeoffPageTarget) => target === "purchase" || target === "destination"
    || target === "ai" || target === "conventions" || (target === "unit" && !estimate);
  // A page triage proposed and not answered yet: no blocker, as before, but nobody launches every page without seeing it.
  const pendingTriage = draft.sources.some((source) => source.active && source.page_triage && !source.page_triage.accepted);
  // What the member must see in a step's advanced settings: they open by themselves, and close only on the member's click.
  const advancedNeeded: Record<TakeoffPageStep, boolean> = {
    plans: blockers.some(({ code }) => code === "source_duplicate"),
    quantities: missing.some(({ target }) => target === "purchase" || (target === "unit" && !estimate)) || usageChosen
      || draft.conventions.uncertainty_policy === "allow_estimates",
    launch: missing.some(({ target }) => target === "destination" || target === "ai") || destinationMismatch || aiAttention
      || (analysisOnly && draft.destination.kind === "estimate_review"),
  };
  const [advancedOpen, setAdvancedOpen] = useState(advancedNeeded);
  const [advancedWasNeeded, setAdvancedWasNeeded] = useState(advancedNeeded);
  if (TAKEOFF_PAGE_STEPS.some((key) => advancedNeeded[key] !== advancedWasNeeded[key])) {
    setAdvancedWasNeeded(advancedNeeded);
    setAdvancedOpen((open) => Object.fromEntries(TAKEOFF_PAGE_STEPS.map((key) =>
      [key, open[key] || (advancedNeeded[key] && !advancedWasNeeded[key])])) as Record<TakeoffPageStep, boolean>);
  }
  const openAdvanced = (step: TakeoffPageStep, open: boolean) => setAdvancedOpen((current) => ({ ...current, [step]: open }));

  // Start with the synthesis, except for a deep link or a running order waiting on its list.
  const [openedOn] = useState<TakeoffPageStep>(() => requested ? STEP_OF[requested] : waiting?.itemList ? "quantities" : "plans");
  const [step, setStep] = useState<TakeoffPageStep>(openedOn);
  const [correction, setCorrection] = useState<TakeoffPageTarget | null>(null);
  const [openedForTriage] = useState(pendingTriage && !requested && openedOn === STEP_OF.triage);
  useEffect(() => {
    // Opened for the proposal: it is brought into view, without taking the focus from where the page was opened.
    if (openedForTriage) document.getElementById(ids.triage)?.scrollIntoView?.({ block: "nearest" });
  }, [openedForTriage, ids.triage]);
  const { scope } = draft;
  const defaultInclusion = scope.inclusions.length === 1 && scope.inclusions[0] === DEFAULT_DOSSIER_SCOPE_INCLUSION;
  const [scopeOpen, setScopeOpen] = useState(fromBrief);
  const scopeId = id + "-retained";
  const [scopeAbove, setScopeAbove] = useState(false);
  useEffect(() => {
    const section = document.getElementById(scopeId);
    if (!section || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      setScopeAbove(!entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    observer.observe(section);
    return () => observer.disconnect();
  }, [scopeId]);

  // An address that names a step brings its heading into view and the focus to it, as a click on the step would.
  const [focus, setFocus] = useState<{ id: string; count: number } | null>(() => requested ? { id: fromBrief ? ids.scope : ids[requested], count: 1 } : null);
  const [seenRefusals, setSeenRefusals] = useState(refusals);
  if (refusals !== seenRefusals) {
    setSeenRefusals(refusals);
    setStep("plans");
    setCorrection(null);
    setFocus((previous) => ({ id: ids.plans, count: (previous?.count ?? 0) + 1 }));
  }
  useEffect(() => {
    if (!focus) return;
    const element = document.getElementById(focus.id) ?? document.getElementById(ids.quantities);
    element?.scrollIntoView?.({ block: "center" });
    element?.focus({ preventScroll: true });
  }, [focus, ids.quantities]);
  const moveFocus = (target: string) => setFocus((previous) => ({ id: target, count: (previous?.count ?? 0) + 1 }));
  const [openPages, setOpenPages] = useState<Record<string, boolean>>({});
  const pageId = (documentId: string) => `${ids.pages}-${encodeURIComponent(documentId)}`;
  function goTo(target: TakeoffPageTarget, inRecap = false, documentId?: string) {
    const holder = STEP_OF[target];
    const inline = inRecap && holder !== "launch";
    setCorrection(inline ? target : null);
    setStep(inline ? "launch" : holder);
    if (advancedTarget(target)) openAdvanced(holder, true);
    if (target === "scope") setScopeOpen(true);
    if (target === "pages") {
      const selected = documentId ?? scaleSource?.document_id ?? retained[0]?.document_id;
      if (selected) {
        setOpenPages(current => ({ ...current, [selected]: true }));
        return moveFocus(pageId(selected));
      }
    }
    moveFocus(ids[target]);
  }
  function goToStep(next: TakeoffPageStep) {
    setCorrection(null);
    setStep(next);
    moveFocus(next === "quantities" && postesShown ? ids.postes : ids[next]);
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
  const measurePlans = retainedPlans.filter(plan => measurementPages(plan).length > 0);
  // Only the scale controls see the filtered list. The original selection also keeps the supporting views.
  // A mixed file can start with a schematic. Discover later sheets before ruling it out.
  const scalePlans = retainedPlans.filter(plan => measurePlans.includes(plan) ||
    (plan.plan_scope !== "reference" && !plan.pages.length && !(plan.sealed_page_count ?? plan.page_count)
      && !!plan.drawing_view?.pages?.length && canOutlinePage(plan, 2))).map(plan => {
    const pages = measurementPages(plan);
    const count = plan.pages.length || (plan.sealed_page_count ?? plan.page_count);
    return count && pages.length < count ? { ...plan, pages } : plan;
  });
  const drawable = measurePlans.filter(plan => !plan.saved_plan_areas?.length
    && (plan.mime_type === "application/pdf" || /\.pdf$/i.test(plan.document_name)));
  const areas = scope.plan_areas ?? [];
  const selectedAreas = areas.filter(area => drawable.some(plan => retainedContour(plan, area)));
  const includedCount = selectedAreas.filter(area => area.mode === "include").length;
  const previewArea = selectedAreas.find(area => area.mode === "include") ?? selectedAreas[0];
  const previewPlan = previewArea && drawable.find(plan => plan.document_id === previewArea.document_id);
  const [drawing, setDrawing] = useState<{ area: TakeoffPlanArea | null; document_id: string; page: number; mode?: TakeoffPlanArea["mode"] } | null>(null);
  const canAdd = !locked && areas.length < MAX_TAKEOFF_PLAN_AREAS;
  const decisions = missing.map((item) => {
    const issue = item.issue?.outline_page ? item.issue : undefined;
    const plan = issue && drawable.find(source => source.document_id === issue.source_document_id);
    const outline = plan && issue?.outline_page ? { document_id: plan.document_id, page: issue.outline_page } : undefined;
    return { ...item, outline, message: plan && outline ? `${plan.document_name} · p. ${outline.page}` : item.message };
  });
  const plansToRead = planChoice ? planChoice.chosen.length : retainedPlans.length;
  const openPoints = draft.unknowns.filter((unknown) => unknown.status === "open").length;
  // A shortcut through the navigation only. A stale list, a DPGF, an explicit
  // choice or a view requiring scale review keeps the detailed route.
  const [scaleWarning, setScaleWarning] = useState<string | null>(null);
  const scaleAlert = (hasGeometry || mode === "measure_all") && scaleWarning;
  const compact = !scaleAlert && step !== "quantities" && !waiting && method.automatic && !itemList?.current
    && draft.objective === "measure_all" && draft.conventions.measurement_basis === "documentary_evidence"
    && !advancedNeeded.quantities && !openPoints && !pendingTriage && measurePlans.length > 0
    && !pending.some(item => STEP_OF[item.target] === "quantities" || item.key === "postes-read")
    && !retained.some(source => source.kind === "dpgf")
    && !measurePlans.some(plan => plan.view_scales || plan.sheet_scales || plan.drawing_view?.scaleSheets
      || plan.drawing_view?.kind === "mixte" || planViews(plan).some(view => view.kind === "mixte"));
  const shownSteps: readonly TakeoffPageStep[] = compact ? ["plans", "launch"] : TAKEOFF_PAGE_STEPS;
  const scaleSource = scalePlans.length === 1 && measurePlans.length ? scalePlans[0] : null;
  const scaleTarget = scaleSource && (scaleSource.pages.length === 1 || (scaleSource.pages.length === 0 && measurementPages(scaleSource)[0] === 1 && (scaleSource.sealed_page_count ?? scaleSource.page_count ?? 1) === 1))
    ? { documentId: scaleSource.document_id, name: scaleSource.document_name, page: scaleSource.pages[0] ?? 1, requireSinglePagePdf: scaleSource.pages.length === 0 }
    : null;
  const calibration = draft.conventions.calibration;
  const basisOption = GEOMETRY_BASES.find(({ value }) => value === draft.conventions.measurement_basis);
  const basisHelp = basisOption?.help;
  const pointedScale: BriefTakeoffCalibration | undefined = calibration?.document_id && calibration.page
    && calibration.reference_line && calibration.reference_length && calibration.reference_unit
    && scalePlans.some(s => s.document_id === calibration.document_id && (!s.pages.length || s.pages.includes(calibration.page!)))
    ? { documentId: calibration.document_id, page: calibration.page, referenceLine: calibration.reference_line,
      referenceLength: calibration.reference_length, referenceUnit: calibration.reference_unit }
    : undefined;
  const measuredScale = pointedScale && scalePlans.some(plan => calibrationOrigin(plan, calibration)) ? checkBriefTakeoffScale(pointedScale) : null;
  // The collapsed scope says everything the launch confirms, its exclusions included.
  const measureSummary = scope.instruction && draft.objective === "measure_all" ? "Toutes les mesures du périmètre" : describeMeasures(draft.objective);
  const scopeFilters = [[...(scope.buildings ?? []), ...scope.lots, ...scope.networks, ...scope.levels, ...scope.zones,
    ...(defaultInclusion ? [] : scope.inclusions)].join(" · ") || (scope.instruction || selectedAreas.some(area => area.mode === "include")
      ? "" : "Tous les ouvrages des plans retenus"),
    scope.exclusions.length ? `sauf ${scope.exclusions.join(" · ")}` : "",
  ].filter(Boolean).join(", ");
  const scopeSummary = [scope.instruction?.text, scopeFilters, ...selectedAreas.map((area) =>
    `${area.mode === "include" ? "à mesurer" : "à exclure"} : ${area.label} (${retainedPlans.find(plan => plan.document_id === area.document_id)?.document_name}, p. ${area.page})`),
  ].filter(Boolean).join(", ");
  const calibrated = draft.conventions.measurement_basis === "calibrated";
  const explicitMeasures = () => mode === "measure_all" ? changeTakeoffObjective(draft, [...TAKEOFF_PLAN_MEASUREMENT_OBJECTIVES]) : draft;

  const retainSheetScales = (values: Map<string, SheetScales>) => {
    const retaining = [...values.values()].some((group) => group.pages.length > 0);
    const prepared = retaining ? explicitMeasures() : draft;
    const replacesCote = calibration && values.get(calibration.document_id ?? "")?.pages.some(p => p.page === calibration.page);
    onChange({ ...prepared,
      sources: prepared.sources.map((source) => {
        const scales = values.get(source.document_id);
        return scales ? { ...source, sheet_scales: scales.pages.length ? scales : undefined, confirmed: false } : source;
      }),
      conventions: { ...prepared.conventions, confirmed: false,
        ...(replacesCote && { calibration: null }),
        measurement_basis: !retaining ? prepared.conventions.measurement_basis : calibrated && !replacesCote ? "calibrated" : "dimensioned" } });
  };

  function retainViews(documentId: string, sha256: string, sheet: ZoneSheet) {
    const prepared = explicitMeasures();
    const source = prepared.sources.find(s => s.document_id === documentId);
    if (!source || (source.view_scales && source.view_scales.sha256 !== sha256)) return "La version de ce plan a changé.";
    const sheets = (source.view_scales?.sheets ?? []).filter(s => s.page !== sheet.page);
    const view_scales = { sha256, sheets: [...sheets, sheet].sort((a, b) => a.page - b.page) };
    const updated = { ...source, confirmed: false, view_scales };
    if (!zoneBookSchema.safeParse(scaleBook(updated)).success) return "Vérifiez les cadres et la limite de 100 feuilles par plan.";
    if (source.sheet_scales) {
      const pages = source.sheet_scales.pages.filter(p => p.page !== sheet.page);
      if (pages.length) updated.sheet_scales = { ...source.sheet_scales, pages };
      else delete updated.sheet_scales;
    }
    const replacesCote = calibration?.document_id === documentId && calibration.page === sheet.page;
    onChange({ ...prepared, sources: prepared.sources.map(s => s === source ? updated : s),
      conventions: { ...prepared.conventions, confirmed: false,
        ...(replacesCote && { calibration: null }),
        measurement_basis: calibrated && !replacesCote ? "calibrated" : "dimensioned" } });
  }
  function removeViews(documentId: string, page: number) {
    const sources = draft.sources.map(source => {
      if (source.document_id !== documentId || !source.view_scales) return source;
      const updated = { ...source, confirmed: false };
      const sheets = source.view_scales.sheets.filter(sheet => sheet.page !== page);
      if (sheets.length) updated.view_scales = { ...source.view_scales, sheets };
      else delete updated.view_scales;
      return updated;
    });
    onChange({ ...draft, sources, conventions: { ...draft.conventions, confirmed: false } });
  }
  function applyCalibration(reference: BriefTakeoffCalibration) {
    if (!scaleTarget) return;
    const prepared = explicitMeasures();
    const sourcesWithPage = scaleTarget.requireSinglePagePdf && scaleSource?.page_count == null
      ? prepared.sources.map(source => source.document_id === reference.documentId ? { ...source, pages: [reference.page], confirmed: false } : source)
      : prepared.sources;
    onChange({ ...prepared, sources: sourcesWithPage, conventions: { ...prepared.conventions, measurement_basis: "calibrated", confirmed: false,
      uncertainty_policy: prepared.conventions.uncertainty_policy ?? "report_missing",
      calibration: { document_id: reference.documentId, page: reference.page, reference_length: reference.referenceLength,
        reference_unit: reference.referenceUnit, measured_span: dimensionSpan(reference.referenceLine.points),
        measured_span_unit: "pdf_points", reference_line: reference.referenceLine } } });
  }
  const unitField = (
    <label className="takeoff-prep-field"><span>Unité de restitution</span>
      <Input id={ids.unit} className="h-10" value={draft.conventions.unit ?? ""} onChange={(event) => changeConventions({ unit: event.target.value || null })} placeholder="u, m, m²…" />
    </label>
  );

  const heading = (key: TakeoffPageTarget, text: string) =>
    <h3 id={ids[key]} tabIndex={-1} className="takeoff-prep-heading">{text}</h3>;
  // Locked, every step still opens and reads: what only reads or chooses where to look (a plan's preview, the plan set,
  // « Voir le tri proposé », the notices) stays usable, as before the steps; the fields that change what the launch
  // confirms are each in a disabled fieldset (`edits`), or disable themselves (the sources table, the AI settings).
  const body = (children: ReactNode) => <div className="takeoff-prep-step-body">{children}</div>;
  const edits = (children: ReactNode) => <fieldset disabled={locked} className="min-w-0 space-y-4">{children}</fieldset>;
  const advanced = (key: TakeoffPageStep, children: ReactNode, focusId?: string) => <details open={advancedOpen[key]} className="takeoff-prep-advanced"
    onToggle={(event) => { const open = event.currentTarget.open; if (open !== advancedOpen[key]) openAdvanced(key, open); }}>
    <summary><span>Réglages avancés</span><ChevronDown aria-hidden="true" className="size-3.5" /></summary>
    <fieldset id={focusId} tabIndex={focusId ? -1 : undefined} disabled={locked} className="takeoff-prep-advanced-body outline-none">{children}</fieldset>
  </details>;
  const foot = (key: TakeoffPageStep) => {
    if (correction) return <div className="takeoff-prep-foot">
      <Button type="button" variant="outline" onClick={() => goTo("launch")}>Revenir au récapitulatif</Button>
    </div>;
    const index = shownSteps.indexOf(key);
    return <div className="takeoff-prep-foot">
      {compact ? <Button type="button" variant="link" onClick={() => goToStep("quantities")}>Détailler les postes et mesures</Button>
        : index > 0 ? <Button type="button" variant="ghost" className="h-10" onClick={() => goToStep(shownSteps[index - 1])}>Retour</Button> : <span />}
      <Button type="button" className="h-10" onClick={() => goToStep(shownSteps[index + 1])}>
        {compact ? "Voir le récapitulatif" : "Continuer"}
      </Button>
    </div>;
  };

  function perimeter() {
    return (
      <details open={scopeOpen} onToggle={(event) => setScopeOpen(event.currentTarget.open)} className="takeoff-prep-scope-fields text-sm">
        <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 py-2 sm:min-h-0">
          <ChevronDown aria-hidden className="size-4" /> Filtres, zones et exclusions
        </summary>
        <fieldset id={ids.scope} tabIndex={-1} disabled={locked} className="min-w-0 space-y-4 pt-2 outline-none">
          <legend className="sr-only">Périmètre</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <ListField label="Réseaux" values={scope.networks} onChange={(values) => changeScope("networks", values)} placeholder="Ex. Eau froide, Eau chaude sanitaire" />
            <ListField label="Éléments à relever" values={defaultInclusion ? [] : scope.inclusions} multiline placeholder="Ex. Vannes d’arrêt, Conduites Ø 20"
              onChange={(values) => changeScope("inclusions", values.length || !draft.provenance ? values : [DEFAULT_DOSSIER_SCOPE_INCLUSION])} />
          </div>
          <ScopeFilterFields scope={scope} onChange={changeScope} />
          <TakeoffPlanAreas projectId={projectId} openOnMount={fromBrief} instruction={scope.instruction}
            plans={drawable} sources={sources}
            areas={scope.plan_areas ?? []} disabled={locked}
            onChange={(plan_areas) => onChange(changePlanAreas(draft, plan_areas))} />
        </fieldset>
      </details>
    );
  }

  function pageField(source: TakeoffPreparation["sources"][number]) {
    const documentId = source.document_id;
    const entry = pageEntries[documentId] ?? null;
    const invalid = entry || blockers.some(issue => issue.code === "source_pages_invalid" && issue.source_document_id === documentId);
    return <Disclosure label={<>Choisir les pages <span className="sr-only">de {source.document_name}</span></>}
      open={openPages[documentId] ?? Boolean(invalid)}
      onOpenChange={open => setOpenPages(current => ({ ...current, [documentId]: open }))}
      className="takeoff-page-choice" contentClassName="pt-2">
      <fieldset id={pageId(documentId)} tabIndex={-1} disabled={locked} className="max-w-lg">
        <PagesField name={source.document_name} pages={source.pages_before_deduplication ?? source.pages} pageCount={source.page_count ?? null}
          entry={entry} onEntry={(value) => onPageEntry(documentId, value)}
          onChange={(pages) => changeSource(documentId, { pages })} />
      </fieldset>
    </Disclosure>;
  }

  function documentsStep() {
    return <>
      {body(<>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {heading("plans", planChoice?.relaunch ? "Plans à relancer" : "Plans à lire")}
          <Link href={`/dashboard/affaires/${projectId}/plans`} className="inline-flex min-h-8 items-center gap-1 text-xs font-medium text-primary hover:underline">
            Gérer les plans du dossier <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
        {documentControls}
        {documentFraming}
        {plansNotices}
        {/* While a launch saves and seals the preparation, nothing here may change the sources it confirms. */}
        {edits(<PlanRevisionChoices draft={draft} onChange={onChange} projectId={projectId} />)}
        {draft.sources.length > 0 ? <TakeoffPreparationSourcesTable projectId={projectId} draft={draft} onChange={onChange} availableSources={availableSources}
          onDraw={(document_id, page, mode) => setDrawing({ document_id, page, mode, area: null })}
          onEditArea={editArea} pageField={pageField}
          areas={selectedAreas} savedAreas={savedAreas} saveState={saveState}
          retainedIds={retainedIds} retainedSources={retained} locked={locked} planChoice={planChoice} briefPlans={briefPlans} labelledBy={ids.plans} />
          : <p className="takeoff-prep-note">Aucune pièce disponible. Ajoutez vos documents avant de poursuivre.</p>}
        {edits(<div id={ids.triage} tabIndex={-1} className="min-w-0 scroll-mt-24 outline-none">{triage}</div>)}
      </>)}

      {retainedPlans.length > 0 ? advanced("plans", <div className="space-y-4">
        <h4 className="text-sm font-semibold">Références communes à plusieurs indices</h4>
        {retainedPlans.map((source) => <div key={source.document_id} className="space-y-2">
          <OneLine as="p" className="text-sm font-medium">{source.document_name}</OneLine>
          <div>
            <label className="block space-y-1 text-sm"><span>Référence du plan (facultative)</span>
              <Input aria-label={`Référence du plan de ${source.document_name}`} value={getDeclaredPlanReference(source) ?? ""}
                placeholder="Commune à plusieurs indices" onChange={(event) => {
                  const reference = event.target.value.trim() || null;
                  changeSource(source.document_id, { declared_logical_document_id: reference, logical_document_id: reference, inferred_logical_reference: false });
                }} />
            </label>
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
      {body(<>
      {heading("quantities", "Quantités à relever")}
      <fieldset disabled={locked} className="min-w-0">
        <div role="radiogroup" aria-labelledby={ids.quantities} className="takeoff-prep-choices">
          {choiceRow(<input type="radio" name={`${id}-objective`} className="size-4 shrink-0" checked={mode === "measure_all"}
            onChange={() => chooseObjective("measure_all")} aria-describedby={`${id}-all-help`} />,
          scope.instruction ? "Toutes les mesures dans le périmètre défini" : TAKEOFF_PREPARATION_OBJECTIVES.measure_all,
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

      {!hasGeometry && mode !== "measure_all" && retainedPlans.map((plan) => plan.sheet_scales?.pages.length ? (
        <div key={plan.document_id} className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 [overflow-wrap:anywhere]">{plan.document_name} · Échelles enregistrées</span>
          <Button type="button" variant="outline" disabled={locked} aria-label={`Retirer les échelles de ${plan.document_name}`}
            onClick={() => retainSheetScales(new Map([[plan.document_id, { sha256: plan.sheet_scales!.sha256, pages: [] }]]))}>
            Retirer les échelles
          </Button>
        </div>
      ) : null)}
      {(hasGeometry || mode === "measure_all") && <fieldset id={ids.scale} tabIndex={-1} disabled={locked} className="takeoff-prep-scale">
        <legend className="sr-only">Échelles des plans</legend>
        <BatchSheetScales
          projectId={projectId} sources={scalePlans} retainedSources={retained} areas={selectedAreas} target={scaleTarget}
          onWarning={setScaleWarning} calibration={calibrated ? pointedScale : undefined} onCalibrate={applyCalibration}
          onApply={retainSheetScales} onRetainZones={retainViews} onRemoveZones={removeViews} />
        <Disclosure className="border-t border-border-subtle" contentClassName="space-y-4" defaultOpen={calibrated && !measuredScale}
          label={<span className="flex flex-wrap items-baseline gap-x-4"><span>Méthode de mesure</span>
            <span className="text-xs text-muted-foreground">{basisOption?.label ?? (mode === "measure_all" ? "Toutes les mesures" : "À choisir")}</span>
          </span>}>
          <div className="takeoff-prep-field">
          <label className="grid gap-1"><span className="sr-only">Base de mesure</span>
          <NativeSelect className="h-10" value={draft.conventions.measurement_basis} aria-describedby={basisHelp ? `${id}-scale-basis-help` : undefined} onChange={(event) => {
            const basis = event.target.value as TakeoffPreparation["conventions"]["measurement_basis"];
            const prepared = explicitMeasures();
            onChange({ ...prepared, conventions: { ...prepared.conventions, confirmed: false, measurement_basis: basis, calibration: null,
              ...(basis === "documentary_evidence" && { uncertainty_policy: draft.conventions.uncertainty_policy ?? "report_missing" }) } });

          }}>
            {draft.conventions.measurement_basis === "unknown" && <option value="unknown">À choisir</option>}
            {draft.conventions.measurement_basis === "documented" && <option value="documented">Quantités ou comptage documentaire</option>}
            {GEOMETRY_BASES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </NativeSelect></label>
          {basisHelp && <p id={`${id}-scale-basis-help`} className="takeoff-prep-note font-normal">{basisHelp}</p>}
          </div>
          {calibrated && !scaleTarget && <Button type="button" size="sm" variant="outline" onClick={() => goTo(scaleSource ? "pages" : "plans")}>
            {scaleSource ? "Choisir la page à calibrer" : "Choisir le plan à calibrer"}
          </Button>}
          {calibrated && scaleTarget && <details className="space-y-2">
            <summary className="cursor-pointer">Saisir une référence déjà mesurée</summary>
            <p className="takeoff-prep-note">Indiquez la longueur réelle et la longueur du même segment sur la feuille à 100 %.</p>
            <ManualCalibrationFields draft={draft} onChange={onChange} />
          </details>}
        </Disclosure>
      </fieldset>}

      {/* Saved on its own, outside the preparation: it never changes what the launch needs. */}
      <TakeoffBuildingLevels projectId={projectId} disabled={locked} />
      </>)}

      {advanced("quantities", <>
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
        {canSetUncertainty && <label className="block max-w-sm space-y-1 text-sm font-medium"><span>Si une quantité est incertaine</span>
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

  function postesStep() {
    const issue = takeoffProposalBlocker(blockers);
    const proposalHold = issue?.message ?? (retainedPlans.length === 0 ? "Sélectionnez un plan à mesurer."
      : retainedPlans.length > 20 ? "Retenez au maximum 20 plans."
      : retainedPlans.some(p => pageEntries[p.document_id]) ? "Vérifiez les pages retenues."
      : saveState === "error" || unsaved ? "Enregistrez la préparation avant de proposer les postes."
      : saveState !== "saved" ? "Enregistrement du périmètre…" : null);
    return <>
      {body(<>
        {heading("postes", method.offered ? "Méthode de métré" : "Postes à mesurer")}
        {/* A métré already launched waits on this list: launchDisabled leaves it usable, only the launch is held. */}
        {itemList ? edits(<TakeoffPreparationItemList projectId={projectId} state={itemList}
          automatic={method.automatic}
          onChoose={method.offered ? (automatic) => onChange({ ...draft,
            measurement_method: { kind: automatic ? "automatic" : "item_list", list_revision: itemList.revision },
            conventions: { ...draft.conventions, confirmed: false },
          }) : undefined}
          planSetId={planSetId ?? draft.provenance?.plan_set_id ?? retainedPlans[0]?.plan_set_id}
          selection={proposalSelection(scope, retainedPlans)} proposalHold={proposalHold}
          save={unsaved || saveState === "error" ? onSaveNow : undefined} />)
          : <p role="status" className="takeoff-prep-note">Lecture de la liste des postes…</p>}
      </>)}

    </>;
  }

  function questionsStep() {
    return <>
      {body(<>
        {heading("questions", "Points à préciser")}
        <p className="takeoff-prep-note">Ce que les plans ne disent pas. Chaque réponse est transmise à la lecture des plans ; une réserve est rappelée à l’envoi au devis.</p>
        {edits(<>
          {draft.unknowns.length > 0 ? <PreparationPoints draft={draft} onChange={onChange} projectId={projectId} availableSources={availableSources}
            orderedQuestionIds={orderedQuestionIds} effectiveSources={sources} />
            : <p className="takeoff-prep-note">Aucun point ouvert.</p>}
          <TakeoffPreparationQuestionInput draft={draft} onChange={onChange} />
        </>)}
      </>)}

    </>;
  }

  const destinationShown = !analysisOnly || draft.destination.kind === "estimate_review" || Boolean(destinationControls);
  const scaleLabel = {
    documentary_evidence: "Preuves du dossier",
    dimensioned: <SheetScalesRecap plans={scalePlans} />,
    calibrated: measuredScale ? `Cote pointée 1:${formatDenominator(measuredScale.denominator)}, page ${pointedScale?.page}`
      : calibration ? <SheetScalesRecap plans={scalePlans} calibration={calibration} /> : "Cote à pointer",
    documented: "Quantités du dossier",
    unknown: "À choisir",
  }[draft.conventions.measurement_basis];
  const purchase = draft.conventions.purchase;
  const perItem = draft.objective === "measure_all" || draft.conventions.unit_mode === "per_item";
  const edit = (target: TakeoffPageTarget) => () => goTo(target, true);
  // A launch on a version links the analysis to it; a launch request links none.
  const linkedToEstimate = !analysisOnly && Boolean(estimateVersionId);
  const recap: RecapRow[] = [
    { term: "Plans", value: <>{plural(plansToRead, "plan", "plans")}
      <ul className="mt-1 space-y-1 text-sm">{retainedPlans.map(plan =>
        <li key={plan.document_id}>{describePlanSource(plan, scope)}</li>)}</ul></>, onEdit: edit("plans") },
    { term: "Quantités", value: `${measureSummary}${perItem ? ", dans l’unité de chaque ouvrage"
      : draft.conventions.unit ? ` · ${draft.conventions.unit}` : ""}`, onEdit: edit("quantities") },
    ...(hasGeometry || mode === "measure_all" ? [{ term: "Échelle", value: scaleLabel, onEdit: edit("scale") }] : []),
    { term: "Si incertain", value: estimate || draft.conventions.uncertainty_policy === "allow_estimates" ? "Estimée, avec son hypothèse à vérifier"
      : "Signalée pour vérification, sans chiffre", onEdit: canSetUncertainty ? edit("conventions") : undefined },
    ...(objectives.includes("prepare_purchase") ? [{ term: "Achats", onEdit: edit("purchase"), value: purchase
      ? [`Déductions : ${purchase.deductions || "à préciser"}`, `pertes ${purchase.waste_percent ?? "à préciser"} %`,
        `arrondi : ${purchase.rounding || "à préciser"}`, `conditionnement : ${purchase.packaging || "à préciser"}`].join(" · ")
      : "À préciser" }] : []),
    { term: "Périmètre", value: scopeSummary.charAt(0).toLocaleUpperCase("fr") + scopeSummary.slice(1), onEdit: edit("scope") },
    ...(postesShown ? [{ term: method.automatic ? "Méthode" : "Postes", value: itemList ? describePreparationItemList(itemList, method.automatic) : "À choisir", onEdit: edit("postes") }] : []),
    { term: "Points", value: describePreparationPoints(draft.unknowns), onEdit: edit("questions") },
    // The estimate, said once (TI-854): the version the analysis is linked to, then the one that receives the quantities,
    // chosen at their send. That nothing is written before is the recap's own sentence, under its confirmation.
    { term: "Devis", value: `${linkedToEstimate ? "Lié au lancement · destinataire confirmé à l’envoi" : "Aucun lié · destinataire choisi à l’envoi"}${
      draft.destination.kind === "estimate_review" && draft.destination.reviewer ? ` · relu par ${draft.destination.reviewer}` : ""}`,
    ...(destinationShown && { onEdit: edit("destination") }) },
  ];

  function launchStep() {
    return <>
      {body(<>
      {heading("launch", "Vérifier et lancer")}
      {showDecisionsInRecap && renderDecisions()}
      {scaleAlert && <div className="flex flex-wrap items-center gap-2 text-sm text-warning" role="status">
        <StateSign kind="proposed" />{scaleAlert}
        <Button variant="link" size="sm" type="button" onClick={edit("scale")}>Vérifier les échelles</Button>
      </div>}
      {compact && <p className="text-sm">Sans liste de postes, le métré automatique recherche les ouvrages dans le périmètre retenu.
        Vous pourrez contrôler chaque quantité avant le chiffrage.</p>}
      <section aria-label="Lancement" className="takeoff-prep-launch">
        {pendingTriage && <p className="takeoff-prep-sign-line">
          <StateSign kind="proposed" />
          <span>Un tri des pages proposé attend votre réponse : sans elle, le métré lit toutes les pages retenues.{" "}
            <Button type="button" variant="link" className="h-auto! min-h-11 px-0 align-baseline sm:min-h-0" onClick={edit("triage")}>Voir le tri proposé</Button></span>
        </p>}
        {waiting?.itemList ? <p className="takeoff-prep-sign-line">
          <StateSign kind="blocking" />
          <span>{postesShown ? "Le métré lancé attend la liste des postes : choisissez-la à l’étape Postes et mesures. "
            : "Le métré lancé attend la liste des postes."}
            {postesShown && <Button type="button" variant="link" className="h-auto! min-h-11 px-0 align-baseline sm:min-h-0"
              onClick={() => goTo("postes")}>Choisir les postes</Button>}</span>
        </p> : waiting?.reason && waiting.reason !== launch.held ? <p className="takeoff-prep-sign-line"><StateSign kind="blocking" /><span>{waiting.reason}</span></p> : null}
        {running && <p className="takeoff-prep-sign-line"><StateSign kind="proposed" />
          <span>Un métré est en cours : vous pourrez relancer quand il sera terminé ou arrêté. Ce récapitulatif servira au prochain lancement.</span></p>}
        {launch.notices}
        {launch.payment && <div id={ids.payment} tabIndex={-1} className="space-y-4 outline-none">{launch.payment}</div>}
        <TakeoffPreparationRecap id={`${id}-recap`} rows={recap} locked={locked || (itemListExpected && itemList === undefined)}
          confirmed={!method.needsConfirmation && isPreparationConfirmed(draft, retainedIds)}
          onConfirm={(confirmed) => onChange(confirmPreparation(
            confirmed && method.method ? { ...draft, measurement_method: method.method } : draft, retainedIds, confirmed))} />
        <div className="takeoff-prep-launch-row">
          <div className="min-w-0 text-sm">
            <p className="font-medium">{launch.summary}</p>
            {launch.destination && <div className="text-muted-foreground">{launch.destination}</div>}
            {launch.payer && <div className="text-muted-foreground">{launch.payer}</div>}
          </div>
          <div className="takeoff-prep-launch-button">{running ? <Badge variant="info" size="md">Métré en cours</Badge> : launch.button}</div>
        </div>
        {launch.byHand}
        {estimate && <p className="takeoff-prep-note">Une estimation reste une hypothèse.</p>}
      </section>
      </>)}
      {advanced("launch", <>
        {destinationShown && <div id={ids.destination} tabIndex={-1} className="space-y-4 outline-none">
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

  const descriptions: Record<TakeoffPageStep, string> = {
    plans: plural(plansToRead, planChoice?.relaunch ? "plan à relancer" : "plan à lire", planChoice?.relaunch ? "plans à relancer" : "plans à lire"),
    quantities: [measureSummary, postesShown && (itemList ? describePreparationItemList(itemList, method.automatic) : "Lecture de la liste…"),
      openPoints ? `${plural(openPoints, "point ouvert", "points ouverts")} sur ${draft.unknowns.length}` : null].filter(Boolean).join(" · "),
    launch: linkedToEstimate ? "Devis lié, non modifié" : "Sans devis lié",
  };
  // Keep the same fields mounted, including refused page entries and unfinished
  // questions. Editing a row exposes only its controls above the live recap.
  const content: Record<TakeoffPageStep, () => ReactNode> = {
    plans: () => <>
      <div hidden={!!correction && correction !== "scope"}>{perimeter()}</div>
      <div hidden={correction === "scope"} className="space-y-4">{documentsStep()}</div>
      {foot("plans")}
    </>,
    quantities: () => <>
      {postesShown && <div hidden={!!correction && correction !== "postes"}>{postesStep()}</div>}
      <div hidden={correction === "postes" || correction === "questions"} className="space-y-4">{quantitiesStep()}</div>
      <div hidden={!!correction && correction !== "questions"}>{questionsStep()}</div>
      {foot("quantities")}
    </>,
    launch: launchStep,
  };
  const steps: Step[] = shownSteps.map((key) => {
    const last = key === "launch";
    const ready = last ? !launchDisabled && pending.length === 0 : !pending.some(({ target }) => STEP_OF[target] === key);
    const toVerify = pendingTriage && key === STEP_OF.triage;
    return {
      id: key, title: STEP_TITLES[key], description: <span className="sr-only">{descriptions[key]}</span>,
      state: key === step ? "current" : !last && ready && !toVerify ? "done" : "upcoming",
      end: last && launchDisabled ? <Badge variant={running ? "info" : "neutral"}>{waiting?.label ?? "En attente"}</Badge>
        : ready && toVerify ? <Badge variant="warning"><StateSign kind="proposed" className="text-current" />À vérifier</Badge>
        : <Badge variant={ready ? "success" : "warning"}>{ready ? "Prêt" : "À compléter"}</Badge>,
    };
  });
  // A held launch is said above the steps, so its « En attente » is never read without its reason.
  const held = !launchDisabled || (briefPlans && !waiting && !launch.held) ? null : running
    ? `Métré en cours${running.progress ? ` · ${running.progress}` : ""}. Les changements faits ici serviront au prochain lancement.`
    : launch.held || "Le lancement n’est pas disponible pour le moment.";
  const heldCancel = held ? waiting?.cancel ?? running?.stop ?? null : null;

  const showDecisionsInRecap = step === "launch" && decisions.some(item => item.target !== "confirm");
  function renderDecisions() {
    return (
      <section className="takeoff-prep-decisions" aria-live="polite">
        <h3 id={`${id}-missing`} className="takeoff-prep-heading">À finaliser
          {!decisions.length && launchDisabled ? <Badge variant="neutral">En attente</Badge>
            : <Badge variant={decisions.length ? "warning" : "success"}>{decisions.length}</Badge>}
        </h3>
        {decisions.length ? <ul aria-label="Pour lancer le métré">
          {decisions.map(({ key, message, target, outline, documentId, issue }) => <li key={key}>
            <Button type="button" variant="ghost" className="takeoff-decision h-auto whitespace-normal font-normal px-0" disabled={Boolean(outline && locked)}
              onClick={() => {
                if (outline && canAdd) setDrawing({ ...outline, area: null });
                else goTo(target, step === "launch" && !waiting, documentId);
              }}>
              <span>{outline ? <><strong>{canAdd ? "Délimiter sur le plan" : "Vérifier le périmètre"}</strong>
                <small>{message}</small></> : issue?.code === "scope_instruction_conflict"
                ? <><strong>Vérifier le périmètre</strong><small>{message}</small></> : message}</span>
              <ArrowRight aria-hidden className="size-4 shrink-0" />
            </Button>
          </li>)}
        </ul> : !launchDisabled && <Button variant="link" type="button" onClick={() => goTo("launch")}>Consulter le récapitulatif</Button>}
      </section>
    );
  }

  const editArea = (area: TakeoffPlanArea) => setDrawing({ area, document_id: area.document_id, page: area.page });
  const saveStatus = <SaveStatus saveState={saveState} unsaved={unsaved} onSaveNow={onSaveNow} locked={locked} />;
  return <div className="takeoff-prep" data-save-state={saveState}>
    {headerSlot ? createPortal(saveStatus, headerSlot) : <div className="takeoff-prep-save-row">{saveStatus}</div>}
    <div className="takeoff-prep-card">
      {/* A launch that waits can be canceled from beside why it waits: the options then launch again. */}
      <div className={heldCancel ? "takeoff-prep-held-row" : undefined}>
        <div role="status">{held && <p className="takeoff-prep-sign-line takeoff-prep-held">
          <StateSign kind={running ? "proposed" : "blocking"} /><span>{held}</span>
        </p>}</div>
        {heldCancel}
      </div>
      {scopeAbove && <div className="takeoff-scope-return">
        <Button type="button" variant="outline" className="w-full justify-between" onClick={() => moveFocus(scopeId)}>
          <span className="truncate">Périmètre · {scope.instruction?.text ?? (previewArea?.mode === "exclude" ? `Sauf ${previewArea.label}` : previewArea?.label ?? scopeFilters)}</span>
          <ArrowUp className="size-4" aria-hidden />
        </Button>
      </div>}
      <section id={scopeId} tabIndex={-1} className="takeoff-prep-scope" aria-labelledby={`${id}-scope-title`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id={`${id}-scope-title`} className="flex items-center gap-2 text-sm font-semibold text-primary">
            <Scan className="size-4" aria-hidden />Périmètre retenu
          </h3>
          <Button type="button" variant="link" size="sm" onClick={() => goTo("scope", step === "launch")}>Modifier le périmètre</Button>
        </div>
        {scope.instruction && <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">Consigne prioritaire du brief</h4>
          <p className="whitespace-pre-line wrap-anywhere font-medium">{scope.instruction.text}</p>
        </div>}
        {scopeFilters && <p className="wrap-anywhere">{scopeFilters}</p>}
        {retainedPlans.length > 0 && <p className="text-xs text-muted-foreground">
          Chaque page de mesure sans contour est prise en entier. Les légendes et les références servent au contrôle, sans comptage.
        </p>}
        {previewArea && previewPlan && step === "plans" &&
          <TakeoffScopePreview key={`${previewArea.document_id}:${previewArea.page}:${previewArea.source_sha256}`}
            projectId={projectId} area={previewArea} areas={selectedAreas} name={previewPlan.document_name}
            onOpen={locked ? undefined : () => editArea(previewArea)} />}
        {selectedAreas.length > 0 && <Disclosure folds={selectedAreas.length > 1}
          label={`${plural(includedCount, "zone à mesurer", "zones à mesurer")} · ${plural(selectedAreas.length - includedCount, "exclusion", "exclusions")}`}>
          <ul aria-label="Contours retenus">
            {selectedAreas.map(area => <li key={area.id} className="takeoff-retained-area">
              <span className="wrap-anywhere"><strong>{area.label}</strong> · {area.mode === "include" ? "À mesurer" : "À exclure"}
                <small className="block text-muted-foreground">{drawable.find(plan => plan.document_id === area.document_id)?.document_name} · p. {area.page}</small>
              </span>
              <Button type="button" variant="outline" size="sm" disabled={locked} onClick={() => editArea(area)}
                aria-label={`Voir le tracé de ${area.label}, page ${area.page}`}>Voir le tracé</Button>
            </li>)}
          </ul>
        </Disclosure>}
        {areas.length > selectedAreas.length && <Button type="button" size="sm" variant="link" onClick={() => goTo("scope", step === "launch")}>
          Vérifier les autres contours ({areas.length - selectedAreas.length})
        </Button>}
      </section>
      {drawing && !locked && <PlanAreaDialog projectId={projectId} plans={drawable.filter(plan => plan.document_id === drawing.document_id)} instruction={scope.instruction}
        include={drawing.mode !== "exclude"} area={drawing.area} areas={areas} initialTarget={drawing} onClose={() => setDrawing(null)}
        onSave={(area) => {
          setDrawing(null);
          const plan_areas = drawing.area ? areas.map(previous => previous.id === area.id ? area : previous) : [...areas, area];
          onChange(changePlanAreas(draft, plan_areas));
        }} />}
      <Steps mode="select" navigation className="takeoff-prep-nav" label="Étapes de préparation du métré"
        steps={steps} onSelect={(next) => goToStep(next as TakeoffPageStep)} />
      {TAKEOFF_PAGE_STEPS.map(key => {
        const editing = correction && STEP_OF[correction] === key;
        const index = shownSteps.indexOf(key);
        const label = editing ? `Modifier · ${STEP_TITLES[key]}` : index < 0 ? STEP_TITLES[key] : `${index + 1}. ${STEP_TITLES[key]}`;
        return <section key={key} aria-label={label} hidden={step !== key && !editing}
          className={editing ? "takeoff-prep-correction" : "mt-4"}>
          <div className="takeoff-prep-step">{content[key]()}</div>
        </section>;
      })}
    </div>
    <aside className="takeoff-prep-aside" aria-label="Ce métré">
      {!showDecisionsInRecap && renderDecisions()}
      {launch.errors}
      <section className="takeoff-prep-settings">
        <h3 className="takeoff-prep-heading flex items-center gap-2"><SlidersHorizontal className="size-4" aria-hidden />Réglages du métré</h3>
        <DefinitionList items={[
          { term: planChoice?.relaunch ? "Plans à relancer" : "Plans à lire", value: plansToRead },
          { term: "Mesures", value: measureSummary, mono: false },
          { term: "Questions du métré", value: openPoints, tone: openPoints ? "warning" : "default" },
        ]} />
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => goTo("quantities")}>Quantités</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => goTo("questions")}>Points à préciser</Button>
          {(hasGeometry || mode === "measure_all") && <Button type="button" size="sm" variant="outline" onClick={() => goTo("scale")}>Échelle</Button>}
        </div>
      </section>
      <Disclosure className="takeoff-prep-help" label="Ouvrir l’assistant">
        {assistance(goToPlace)}
      </Disclosure>
    </aside>
  </div>;
}

/** « 2 plans · Longueurs, surfaces » : what the launch will read and measure. */
export function describeTakeoffPageLaunch(planCount: number, objective: TakeoffObjective) {
  return `${plural(planCount, "plan", "plans")} · ${objective ? describeMeasures(objective) : "mesures à choisir"}`;
}
