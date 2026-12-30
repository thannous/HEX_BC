import type { ReactNode } from "react";
import type { BriefPlanOption } from "@/lib/takeoff/brief-plan-choice";
import type { BriefTakeoffCalibration, BriefTakeoffCalibrationTarget } from "@/lib/takeoff/brief-takeoff-framing";
import type { RelaunchPlanState } from "@/lib/takeoff/relaunch-plan-choice-server";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { canDrawPlan, isPdfPlan, measurablePlan, planScopeChoice } from "@/lib/takeoff/plan-scope";
import { readPlanFilenameRevision } from "@/lib/takeoff/plan-revision-identity";
import { getUnresolvedRevisionReading, type TakeoffPreparation, type TakeoffPreparationSource as Plan } from "@/lib/takeoff/preparation";
import { takeoffSourceRetainedPages } from "@/lib/takeoff/page-triage";
import { readLevelLabels } from "@/lib/takeoff/level-altitudes";
import { comparePlanOrder, planSheetOrder } from "@/lib/takeoff/plan-sheet";
import { scaleBook, type ZoneSheet } from "@/lib/takeoff/sheet-zones";
import type { SheetScales } from "@/lib/takeoff/sheet-scale-retained";
import { formatSheetScaleRatio } from "@/lib/takeoff/sheet-scale-input";
import {
  getUnresolvedPlanRevisionIds, isPreparationSourceOutOfDossier, type PreparationPageEntry, type PreparationSourceOption,
} from "./TakeoffPreparationFields";
import { reviewPageExtent, viewKey, type ViewIssue, type ReportHint, type PageHint, pageType } from "./TakeoffViewReview";
import type { PlanWorkspace } from "./TakeoffCalibrationReferencePicker";

export type ReviewTool = PlanWorkspace["tool"];
export type PreparationPlanChoice = {
  relaunch: boolean;
  states?: Readonly<Record<string, RelaunchPlanState>>;
  planIds: readonly string[];
  chosen: readonly string[];
  describe: (id: string) => string | null;
  unavailable: (id: string) => boolean;
  onChoose: (ids: string[], checked: boolean) => void;
  // Restoring an implicit default as an explicit re-read would bypass the check for a concurrent analysis.
  restoreChoices: () => void;
};
export type SourcesProps = {
  projectId: string;
  draft: TakeoffPreparation;
  onChange: (draft: TakeoffPreparation) => void;
  availableSources: PreparationSourceOption[];
  validatedPlanIds?: readonly string[];
  effectiveSources: Plan[];
  areas: readonly TakeoffPlanArea[];
  savedAreas: readonly TakeoffPlanArea[];
  saveState: string;
  reviewPages: ReadonlyMap<string, ViewIssue[]>;
  hints: ReadonlyMap<string, PageHint>;
  onPreview: ReportHint;
  onReview: (id: string, hash: string, sheet: ZoneSheet) => string | void;
  onRemoveViews: (documentId: string, page: number) => void;
  calibration?: BriefTakeoffCalibration;
  target: BriefTakeoffCalibrationTarget | null;
  onApply: (value: BriefTakeoffCalibration) => void;
  onScales: (values: Map<string, SheetScales>) => void;
  replacesCalibration: (documentId: string, page: number) => boolean;
  pageEntries?: Readonly<Record<string, PreparationPageEntry>>;
  pageField: (source: Plan) => ReactNode;
  pageTriage?: (source: Plan) => ReactNode;
  framing?: import("./BriefDocumentFraming").FramingOptions;
  focusPlan?: { id: string };
  locked: boolean;
  planChoice?: PreparationPlanChoice;
  briefPlans?: BriefPlanOption[];
  labelledBy: string;
};

const briefLabels = { analysed: "Déjà analysé", in_progress: "Analyse en cours", not_analysed: "Non analysé",
  unverified: "Comparé aux lectures précédentes au lancement" };

// File codes only help display and order this list. They never assign a level to a measurement.
function levelLabels(text: string) {
  const name = text.replaceAll("_", " ").replace(/\bTOI\b/giu, "TOITURE").replace(/\bN(\d{1,2})\b/giu,
    (_, n: string) => Number(n) ? "R+" + Number(n) : "RDC");
  return readLevelLabels(name).map(match => match.level);
}

function planLocation(plan: Plan) {
  const triage = plan.page_triage;
  const retained = triage?.accepted && triage.source_version === plan.source_version
    ? takeoffSourceRetainedPages(plan) : null;
  const pages = triage && retained ? triage.pages.filter(page => retained.has(page.page)) : [];
  const levels = new Set(pages.flatMap(page => levelLabels(page.level ?? "")));
  const identity = plan.plan_identity?.level?.trim();
  // A restored title block may contain a project phase instead of a usable floor.
  if (!levels.size && identity) {
    for (const label of levelLabels(identity)) levels.add(label);
  }
  if (!levels.size) {
    for (const label of levelLabels(plan.document_name)) levels.add(label);
  }
  const level = [...levels].join(", ") || identity || "";
  if (levels.size !== 1) return { level, rank: null, zone: null };

  const zones = new Set(pages.map(page => page.zone).filter(Boolean));
  const order = planSheetOrder(plan.document_name, level, [...zones][0]);
  return { level, rank: order.rank, zone: zones.size > 1 ? null : order.zone };
}

export function planLabel(plan: Plan) {
  const name = plan.document_name.replace(/\.pdf$/i, "");
  const parts = /^([\w.]+_(\d{4,})_[A-Z0-9]+)\s*-\s*(.+)$/i.exec(name);
  const title = parts?.[3]?.replace(/\s+-\s+\d{4}-\d\d-\d\d$/, "") || name;
  const number = plan.plan_identity?.number || parts?.[2];
  return { title, ...planLocation(plan), number: [number, plan.revision && (number ? plan.revision : "Ind. " + plan.revision)].filter(Boolean).join(" - ") };
}

export function planScale(plan: Plan, page: number, props: Pick<SourcesProps, "replacesCalibration">) {
  const book = scaleBook(plan);
  const frame = book?.sheets.find(sheet => sheet.page === page);
  if (frame && (!plan.content_hash || book?.sha256 === plan.content_hash)) {
    if (frame.reading === "combined") return "Repérage";
    return [...new Set(frame.zones.filter(z => z.include).map(z => formatSheetScaleRatio(z.ratio)))].join(" - ") || "Par vue";
  }
  if (props.replacesCalibration(plan.document_id, page)) return "Calibrée";
  const sheet = plan.sheet_scales;
  const entry = sheet?.pages.find(p => p.page === page);
  return entry && (!plan.content_hash || sheet?.sha256 === plan.content_hash) ? formatSheetScaleRatio(entry.denominator) : "";
}

export function planRows(props: SourcesProps, reviewed: ReadonlyMap<string, string>) {
  const { availableSources, draft, planChoice, briefPlans, effectiveSources, locked } = props;
  const effective = new Map(effectiveSources.map(plan => [plan.document_id, plan]));
  const availableIds = new Set(availableSources.map(s => s.document_id));
  const validated = props.validatedPlanIds && new Set(props.validatedPlanIds);
  const unresolved = getUnresolvedPlanRevisionIds(draft);
  return draft.sources.map((source, index) => {
    const id = source.document_id;
    const isPlan = source.kind === "plan";
    const choice = planChoice?.planIds.includes(id) ? planChoice : null;
    const brief = briefPlans?.find(plan => plan.id === id);
    const unavailable = Boolean(briefPlans && isPlan && (!brief || brief.state === "analysed" || brief.state === "in_progress"));
    // Both indices remain candidates in the draft. Only the resolved one belongs to the review.
    const resolved = effective.get(id);
    const alternate = !!resolved?.alternate_of && !resolved.active;
    const retained = resolved?.active ? resolved : undefined;
    const checked = choice ? choice.chosen.includes(id) : !unavailable && !!retained;
    const disabled = locked || alternate || (choice ? choice.unavailable(id) : unavailable || unresolved.has(id));
    const missing = isPreparationSourceOutOfDossier(draft, source, availableIds);
    const conflict = Boolean(draft.provenance && getUnresolvedRevisionReading(source));
    const suggested = isPlan && !source.revision && !missing
      ? source.plan_identity?.revision || readPlanFilenameRevision(source.document_name)
        || /[-_ ]([A-Z])\.pdf$/i.exec(source.document_name)?.[1]?.toUpperCase() : null;
    const plan = retained ?? source;
    const editable = isPlan && !missing && !unavailable && !alternate && (!checked || !!retained);
    const pdf = isPlan && !missing && !id.startsWith("upload:") && isPdfPlan(plan);
    const scope = checked ? planScopeChoice(plan, draft.scope) : "excluded";
    const contours = scope === "zone" && retained && !missing ? props.areas.filter(a => a.document_id === id) : [];
    const first = plan.pages[0] ?? 1;
    const extent = reviewPageExtent(plan, props.hints);
    const pages = plan.pages.length ? plan.pages : Array.from({ length: Math.min(extent ?? 1, 2000) }, (_, i) => i + 1);
    const pending = props.reviewPages.get(id) ?? [];
    const dossierValidated = validated?.has(id);
    const typePage = pages.find(page => !pageType(plan, page, props.hints.get(viewKey(plan, page)), dossierValidated, extent).saved);
    const state = choice?.relaunch ? choice.states?.[id] ?? "not_analysed" : brief?.state;
    const history = choice?.describe(id) || (brief ? briefLabels[brief.state] : briefPlans && isPlan ? "Indisponible pour le brief" : null);
    const stale = plan.content_hash && plan.sheet_scales && plan.sheet_scales.sha256 !== plan.content_hash;
    const issue = !checked || !editable || !pdf ? null
      : pending.length ? { label: "Vues à préciser", tool: "views", page: pending[0].page }
      : scope === "zone" && !contours.length ? { label: "Zone à tracer", tool: "scope", page: first }
      : stale ? { label: "Échelle à vérifier", tool: "scale", page: first }
      : conflict || suggested ? { label: "Indice à vérifier", tool: "checks", page: first }
      : typePage ? { label: "Type à valider", tool: "checks", page: typePage } : null;
    const stamp = JSON.stringify([plan.source_version, plan.content_hash, plan.revision, plan.reviewed_views, plan.pages,
      scope, contours, plan.view_scales, plan.sheet_scales, draft.conventions.calibration?.document_id === id && draft.conventions.calibration]);
    const verified = checked && !issue && reviewed.get(id) === stamp;
    const scale = scope === "excluded" || scope === "reference" ? "" :
      pages.length === 1 ? planScale(plan, first, props) : plan.sheet_scales || scaleBook(plan) ? "Par page" : "";
    return { id, index, isPlan, source, plan, checked, choice, disabled, missing, conflict, suggested, retained, editable, pdf, scope, contours,
      dossierValidated, extent, typeValidated: editable && pdf && !typePage,
      pages, pending, state, history, issue: issue && { ...issue, tool: issue.tool as ReviewTool }, stamp, verified, scale,
      canDraw: canDrawPlan(plan), canMeasure: measurablePlan(plan), ...planLabel(plan) };
  });
}
export type PlanRow = ReturnType<typeof planRows>[number];

export type PlanOrder = "ascending" | "descending" | "name" | "original";

export function comparePlans(order: PlanOrder) {
  return (a: PlanRow, b: PlanRow) => {
    if (order === "original") return a.index - b.index;
    if (order === "name") return a.title.localeCompare(b.title, "fr", { numeric: true });
    if (a.rank === null || b.rank === null) return Number(a.rank === null) - Number(b.rank === null);
    const direction = order === "ascending" ? 1 : -1;
    return comparePlanOrder({ rank: direction * a.rank, zone: a.zone, index: a.index },
      { rank: direction * b.rank, zone: b.zone, index: b.index });
  };
}
