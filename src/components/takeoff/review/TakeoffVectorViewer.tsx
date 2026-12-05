"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { Hand, List, LoaderCircle, Maximize2, Minus, MousePointer2, Plus, Route, SlidersHorizontal, X } from "lucide-react";

import type { PipeTraceReceipt } from "@/lib/takeoff/pipe-trace-contracts";
import { receiptMatchesPage, resolveValidatedPipePath } from "./validated-pipe-path";
import { PipeTraceHighlight, PipeTracePanel } from "@/components/takeoff/review/PipeTracePanel";
import { usePipeTrace } from "@/components/takeoff/review/usePipeTrace";
import { outlinePath, SurfaceDeductionHandles, SurfaceDeductionPaths } from "@/components/takeoff/review/SurfaceDeductionLayer";
import { SurfaceDeductionPanel, SurfaceDeductionsReport, type MeasuredSurface } from "@/components/takeoff/review/SurfaceDeductionPanel";
import { useSurfaceProposalTools } from "@/components/takeoff/review/useSurfaceProposalTools";
import { useSurfaceDeductionEditor } from "@/components/takeoff/review/useSurfaceDeductionEditor";
import { captureLabels, TakeoffScaleCheck, type ScaleCapture } from "@/components/takeoff/review/TakeoffScaleCheck";
import { usePdfPage, type PdfPageFailure, type PdfPageSource } from "@/components/takeoff/review/usePdfPage";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { ATELIER_NO_LOCATION } from "@/lib/takeoff/atelier-proof";
import { screenPointToVisible, zoomedBy } from "@/lib/takeoff/pdf-page-geometry";
import { attestedTakeoffPlanHref } from "@/lib/takeoff/review-href";
import { polygonPoints } from "@/lib/takeoff/rules/rooms";
import type { SurfaceDeductionReport, SurfacePoint } from "@/lib/takeoff/surface-deduction-contracts";
import { CLASS_SOURCE_LABELS, isLocalModelPromptVersion, isModelSource, type ClassSource } from "@/lib/takeoff/vectors/classify";
import { takeoffVectorReadingResponseSchema, type TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { activeCalibrationChecks, calibrationZone, saveCalibrationCheckResultSchema,
  type CalibrationCheck, type CalibrationCheckInput } from "@/lib/takeoff/vectors/calibration-check";
import { pointsToMetres, type Point } from "@/lib/takeoff/vectors/geometry";
import { formatDenominator } from "@/lib/takeoff/vectors/scale";
import { COUNT_FORMAT } from "@/lib/format/fr";
import styles from "../AtelierTypography.module.css";
import { useTakeoffToolView } from "../takeoff-tool-view";

// Viewer of a takeoff job's vector reading (TI-662), in the takeoff review:
// the plan page rendered by pdfjs in the browser, the centrelines of its
// measured items drawn over it per network, a toggle per network (Alt-click
// isolates it), the room polygons (one « Surfaces » toggle), the detection
// badge and the page scale (« échelle non vérifiée » and its reason). Each
// network says how its class was read (« mots-clés », « légende », « libellés »,
// « Decisions 80 % » at the lowest confidence of its Decisions groups, or
// « ChatGPT local 90 % » for a local job's plan, TI-704 option B); the page
// says what the model did (Decisions' calls or the plan's requests, tokens, why
// it stopped) and how many of its groups stay « à revoir », as the worker
// counted them on the whole page (classify.ts groupsToReview: visible groups
// without class, or a model's proposal under its accepted confidence, neither
// classified nor measured). Data
// comes from GET /api/takeoff/jobs/{id}/
// vector-pages under the user's session; the PDF from the plan file's signed
// URL, or for a direct upload (no plan file) from the job's own, signed by that
// read. Without a source PDF, or when it cannot be drawn, the viewer says so
// and keeps the geometry. Geometry is in metres from the page's top-left corner at the page's
// scale. Ctrl/⌘ + wheel zooms (a plain wheel scrolls the review); the plan page
// itself is drawn by the review's page reader (usePdfPage.ts: one PDF at a time,
// under the pixel ceiling of pdf-page-geometry.ts). Each page
// keeps its own zoom and pan while the viewer is mounted (TI-721): a page seen
// again shows the area left on it, a page never seen opens fitted, and
// « Ajuster » fits the page shown again.

const PALETTE = ["var(--color-chart-1)", "var(--color-chart-2)", "var(--color-chart-3)", "var(--color-chart-4)", "var(--color-chart-5)"];
const SCALE_LABELS: Record<string, string> = { verified: "vérifiée par une cote", format: "format conforme", calibrated: "calibrée", unverified: "non vérifiée", zoned: "par zone" };
const SURFACES = "Surfaces";
const SURFACE_COLOR = "var(--color-info)";

type VectorPage = TakeoffVectorReadingResponse["pages"][number];
type VectorItem = VectorPage["items"][number];
type WorkshopPanel = "posts" | "tools" | null;
type Workshop = {
  root: RefObject<HTMLElement | null>;
  leftPanel: WorkshopPanel;
  setLeftPanel: (panel: WorkshopPanel) => void;
  postLabel: string;
  answerRevision?: string;
  visitId?: number | undefined;
  posts: ReactNode;
  vectorViews?: TakeoffVectorViews;
  setVectorViews?: Dispatch<SetStateAction<TakeoffVectorViews>>;
  blocksNavigation?: RefObject<(() => boolean) | null>;
};
type PlanDrag = { x: number; y: number; pointerId: number; moved: boolean; itemId?: string };

const NO_SURFACE_LABELS: readonly { id: string; designation: string }[] = [];
type SurfaceSelection = { pageId: string; itemId: string | null; zoneId: string | null };
type SurfaceLocation = { pageId: string; outline: SurfacePoint[] };
/** What a page shows: its zoom over the fitted width, and its pan in screen pixels. */
type View = { zoom: number; offset: { x: number; y: number } };
export type TakeoffVectorViews = ReadonlyMap<string, View>;
type FrameSize = { width: number; height: number };

const FITTED: View = { zoom: 1, offset: { x: 0, y: 0 } };
const EMPTY_FRAME: FrameSize = { width: 0, height: 0 };
const zoomed = (view: View, factor: number): View => ({ ...view, zoom: zoomedBy(view.zoom, factor) });

/** The views with one page's changed, a page never seen starting fitted. */
function withView(views: ReadonlyMap<string, View>, pageId: string, change: (view: View) => View): ReadonlyMap<string, View> {
  return new Map(views).set(pageId, change(views.get(pageId) ?? FITTED));
}

const percent = (value: number) => `${Math.round(value * 100)} %`;
const plural = (count: number, word: string) => `${COUNT_FORMAT.format(count)} ${word}${count > 1 ? "s" : ""}`;

/**
 * How each network's class was read, from the groups its items measure: sources in order, a model's (Decisions, the
 * local plan's) at its lowest confidence.
 */
function networkSources(page: VectorPage | null) {
  const groups = new Map((page?.reading.groups ?? []).map((group) => [group.id, group]));
  const found = new Map<string, { sources: Set<ClassSource>; lowest: Map<ClassSource, number> }>();
  for (const item of page?.items ?? []) {
    if (item.geometry.kind !== "network") continue;
    const entry = found.get(networkLabel(item)) ?? { sources: new Set<ClassSource>(), lowest: new Map<ClassSource, number>() };
    found.set(networkLabel(item), entry);
    for (const id of item.geometry.groups) {
      const group = groups.get(id);
      // A shared legend colour decided per run by the labels has no class of its own.
      const source = (group?.source ?? (group && group.candidates.length > 0 ? "label" : null)) as ClassSource | null;
      if (!source || !(source in CLASS_SOURCE_LABELS)) continue;
      entry.sources.add(source);
      if (isModelSource(source) && group?.confidence != null) entry.lowest.set(source, Math.min(entry.lowest.get(source) ?? 1, group.confidence));
    }
  }
  // In one order (keywords, legend, labels, document, user, Decisions, ChatGPT local), whatever the order of the item's groups.
  const order = Object.keys(CLASS_SOURCE_LABELS) as ClassSource[];
  return new Map([...found].map(([name, { sources, lowest }]) => [name, order.filter((source) => sources.has(source))
    .map((source) => (lowest.has(source) ? `${CLASS_SOURCE_LABELS[source]} ${percent(lowest.get(source) as number)}` : CLASS_SOURCE_LABELS[source]))
    .join(", ")]));
}

function networkLabel(item: VectorPage["items"][number]) {
  return item.geometry.network ?? "à revoir";
}

/** The toggle an item follows: its network (an insulation with its pipe), « Surfaces » for a room polygon. */
function toggleOf(item: VectorPage["items"][number]) {
  return item.geometry.kind === "surface" ? SURFACES : networkLabel(item);
}

/** Why the page's plan is not drawn under its geometry, in the viewer's words. */
function planMessage(failure: PdfPageFailure | null, unavailable: string | null) {
  switch (failure) {
    case "unavailable": return unavailable ?? "Le plan source de cette page n’est pas disponible ; la géométrie reste visible.";
    case "load_failed": return unavailable ?? "Le plan de cette page n’a pas pu être affiché ; la géométrie reste visible.";
    case "page_missing":
    case "render_failed": return "Le plan de cette page n’a pas pu être affiché ; la géométrie reste visible.";
    default: return "";
  }
}

async function readJson(url: string) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  return response.json() as Promise<{ data?: unknown }>;
}

function useConfirmedPath(page: VectorPage | null, receipt: PipeTraceReceipt | undefined, pdfHash: string | undefined) {
  return useMemo(() => page && receipt && pdfHash !== undefined ? resolveValidatedPipePath(page, receipt, pdfHash) : null,
    [page, receipt, pdfHash]);
}

/**
 * In the targeted review, `focusItemIds` turns to the page
 * of the first of those lines and draws them over the others, dimmed; `fill` lets the viewer take the height of a
 * tool layout panel instead of its fixed frame.
 */
export function TakeoffVectorViewer({ jobId, planSetId, focusItemIds, focusRevision = 0, sourcePage, sourceName, sourcePlanFileId, renderSourcePdf, proofSelection, workshop, fill = false, attestedPlan: attestedByScreen = false,
  editDeductions = false, readOnly = false, initialSurfaceId = null, surfaceReportTarget, reviewQuery = "", surfaceLabels = NO_SURFACE_LABELS, onLocateSurface,
  onCalibrationSaved, calibrationDisabled = false }: {
  jobId: string; planSetId: string | null; focusItemIds?: readonly string[]; fill?: boolean; attestedPlan?: boolean;
  workshop?: Workshop; sourcePage?: number; sourceName?: string; sourcePlanFileId?: string;
  renderSourcePdf?: (reason: "missing" | "unavailable") => ReactNode;
  proofSelection?: { id: string | null; select: (id: string) => void };
  editDeductions?: boolean;
  readOnly?: boolean;
  initialSurfaceId?: string | null;
  surfaceReportTarget?: { surfaceId: string; answerId: string; contributionId: string };
  reviewQuery?: string;
  surfaceLabels?: readonly { id: string; designation: string }[];
  onLocateSurface?: (itemId: string) => void;
  focusRevision?: number;
  onCalibrationSaved?: () => Promise<void>;
  calibrationDisabled?: boolean;
}) {
  const [reading, setReading] = useState<TakeoffVectorReadingResponse | null>(null);
  const [error, setError] = useState("");
  const [pageId, setPageId] = useState<string | null>(null);
  const [crossingsOnPage, setCrossingsOnPage] = useState<string | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  /** Each page's view, by page id, kept across page changes; a page that is not in it is shown fitted. */
  const [localViews, setLocalViews] = useState<TakeoffVectorViews>(() => new Map());
  const views = workshop?.vectorViews ?? localViews;
  const setViews = workshop?.setVectorViews ?? setLocalViews;
  const frame = useRef<HTMLDivElement>(null);
  const panelFootprint = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<PlanDrag | null>(null);
  const [panMode, setPanMode] = useState(false);
  const [pickedItemId, setPickedItemId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const pickedControl = useRef<SVGElement | null>(null);
  const inspectorClose = useRef<HTMLButtonElement>(null);
  const postsControl = useRef<HTMLButtonElement>(null);
  const toolsControl = useRef<HTMLButtonElement>(null);
  const traceControl = useRef<HTMLButtonElement>(null);
  const returnToTraceControl = useRef(false);
  const selectControl = useRef<HTMLButtonElement>(null);
  const [captureDraft, setCaptureDraft] = useState<(ScaleCapture & { pageId: string }) | null>(null);
  const [keyboardPoint, setKeyboardPoint] = useState<Point | null>(null);
  const [selection, setSelection] = useState<SurfaceSelection | null>(null);
  const [location, setLocation] = useState<SurfaceLocation | null>(null);
  const [newReports, setNewReports] = useState<ReadonlyMap<string, SurfaceDeductionReport>>(() => new Map());
  const [readRevision, setReadRevision] = useState(0);

  useEffect(() => {
    let active = true;
    void readJson(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages`)
      .then((body) => {
        const parsed = takeoffVectorReadingResponseSchema.parse(body.data);
        if (!active) return;
        const matching = sourcePage === undefined ? parsed.pages : parsed.pages.filter(entry => entry.source_page === sourcePage &&
          (sourcePlanFileId ? entry.plan_file_id === sourcePlanFileId : entry.source_file_name === sourceName));
        const pages = sourcePage !== undefined && matching.length !== 1 ? [] : matching;
        setReading({ ...parsed, pages });
        setPageId(current => pages.some(entry => entry.id === current) ? current : pages[0]?.id ?? null);
        setError("");
      })
      .catch(() => active && setError("La lecture vectorielle de ce métré n’a pas pu être chargée."));
    return () => {
      active = false;
    };
  }, [jobId, readRevision, sourcePage, sourceName, sourcePlanFileId]);

  // The page of the first focused line that has geometry, turned to when the reading or the focus changes; a line
  // without geometry leaves the page as it is. Settled while rendering, so the page list shows it: an effect ran after
  // the list was shown and replaced a page picked meanwhile (TI-719).
  const focusKey = (focusItemIds ?? []).join(",");
  const query = new URLSearchParams(reviewQuery);
  const linkedItemId = query.get("surface");
  const linkedZoneId = query.get("zoneDeduite");
  const [turnedFor, setTurnedFor] = useState({ jobId: "", focusKey: "", focusRevision: 0, linkedItemId: null as string | null, linkedZoneId: null as string | null });
  const changedAddress = turnedFor.linkedItemId !== linkedItemId || turnedFor.linkedZoneId !== linkedZoneId;
  const focusRequested = turnedFor.focusRevision !== focusRevision;
  const focusChanged = turnedFor.focusKey !== focusKey;
  const showingLinkedSurface = linkedItemId !== null && selection !== null && selection.itemId === linkedItemId
    && selection.zoneId === linkedZoneId && selection.pageId === pageId;
  const followFocus = focusRequested || (focusChanged && !showingLinkedSurface);
  if (reading && (turnedFor.jobId !== reading.job_id || focusChanged || focusRequested || changedAddress)) {
    const first = turnedFor.jobId !== reading.job_id;
    setTurnedFor({ jobId: reading.job_id, focusKey, focusRevision, linkedItemId, linkedZoneId });
    const linkedPage = linkedItemId && linkedZoneId && !focusRequested && (first || changedAddress)
      ? reading.pages.find((entry) => entry.items.some((item) => item.takeoff_item_id === linkedItemId
        && item.surface_deductions?.zones.some((zone) => zone.id === linkedZoneId)))
      : undefined;
    const linkedItem = linkedPage?.items.find((item) => item.takeoff_item_id === linkedItemId);
    const linkedZone = linkedItem?.surface_deductions?.zones.find((zone) => zone.id === linkedZoneId);
    if (linkedPage && linkedItem && linkedZone) {
      setPageId(linkedPage.id);
      setSelection({ pageId: linkedPage.id, itemId: linkedItem.takeoff_item_id, zoneId: linkedZone.id });
      setLocation({ pageId: linkedPage.id, outline: linkedZone.outline });
    } else if ((first && !linkedZoneId) || followFocus) {
      if (focusRequested) {
        setSelection(null);
        setLocation(null);
      }
      const fromItemDetail = first && !focusRequested ? initialSurfaceId : null;
      const target = [fromItemDetail, ...focusKey.split(",")].filter(Boolean)
        .map((id) => reading.pages.find((entry) => entry.items.some((item) => item.takeoff_item_id === id))).find(Boolean);
      if (target && target.id !== pageId) setPageId(target.id);
      if (target && fromItemDetail && target.items.some((item) => item.takeoff_item_id === fromItemDetail)) {
        setSelection({ pageId: target.id, itemId: fromItemDetail, zoneId: null });
      }
    }
  }
  const focus = useMemo(() => new Set(focusKey === "" ? [] : focusKey.split(",")), [focusKey]);

  const page = reading?.pages.find((entry) => entry.id === pageId) ?? null;
  // Read while rendering, so a page change draws the next page at its own view at once, never at the previous page's.
  const { zoom, offset } = (pageId === null ? undefined : views.get(pageId)) ?? FITTED;
  const changeView = (change: (view: View) => View) => {
    if (pageId !== null) setViews((current) => withView(current, pageId, change));
  };
  const networks = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of page?.items ?? []) {
      if (item.geometry.kind !== "network") continue;
      totals.set(networkLabel(item), (totals.get(networkLabel(item)) ?? 0) + (item.geometry.length_m ?? 0));
    }
    return [...totals.entries()].sort(([left], [right]) => (left < right ? -1 : 1)).map(([name, length], index) => ({
      name, length, color: PALETTE[index % PALETTE.length],
    }));
  }, [page]);
  const surfaces = useMemo(() => (page?.items ?? []).filter((item) => item.geometry.kind === "surface"), [page]);
  const sources = useMemo(() => networkSources(page), [page]);
  const measured = useMemo(() => {
    const labels = new Map(surfaceLabels.map((line) => [line.id, line.designation]));
    return (reading?.pages ?? []).flatMap((sheet) => {
      const source = sheet.surface_sheet;
      if (!source) return [];
      const revisionState = source.retained ? "" : " · Révision à revoir, bilan antérieur";
      const sheetLabel = `${source.name} · Révision ${source.index ?? "non renseignée"} · page ${sheet.source_page}${revisionState}`;
      return sheet.items.flatMap((item): MeasuredSurface[] => {
        const itemId = item.takeoff_item_id;
        const report = newReports.get(itemId) ?? item.surface_deductions ?? null;
        if ((!item.can_deduct_surface && !report) || !item.geometry.area_m2) return [];
        const usable = item.surface_scale_usable ?? source.scale_usable;
        return [{ pageId: sheet.id, itemId, title: labels.get(itemId) ?? "Surface mesurée",
          sheetLabel: usable ? sheetLabel : `${sheetLabel} · Échelle à revoir, bilan antérieur`,
          scaleUsable: usable, gross: report?.gross_m2 ?? item.geometry.area_m2, report }];
      });
    });
  }, [newReports, reading, surfaceLabels]);
  const measurableOnPage = measured.filter((surface) => surface.pageId === pageId);
  const selectedSurfaceId = selection?.pageId === pageId ? selection.itemId
    : measurableOnPage.find((surface) => focus.has(surface.itemId))?.itemId;
  const selectedSurface = measurableOnPage.find((surface) => surface.itemId === selectedSurfaceId);
  const zoneId = selection?.pageId === pageId ? selection.zoneId : null;
  const editor = useSurfaceDeductionEditor(jobId,
    selectedSurface ? { item_id: selectedSurface.itemId, page_id: selectedSurface.pageId } : null,
    selectedSurface?.report ?? null, (itemId, report, savedZoneId) => {
      setNewReports((current) => (current.get(itemId)?.revision ?? 0) > report.revision ? current : new Map(current).set(itemId, report));
      setSelection((current) => !selectedSurface || (current && current.itemId !== itemId) ? current
        : { pageId: selectedSurface.pageId, itemId, zoneId: savedZoneId });
    });

  // The screen knows a takeoff of an affaire; the reading also says so for one sent since (lot 2 M2).
  const attestedPlan = attestedByScreen || reading?.attested_plans === true;
  const hasPage = page !== null;
  const planFileId = page?.plan_file_id ?? null;
  const uploadUrl = page && !planFileId ? reading?.source_download_url ?? null : null;
  const attestedUrl = attestedPlan && planFileId
    ? attestedTakeoffPlanHref(jobId, planFileId) : null;
  const sourceKey = attestedUrl ?? planFileId ?? uploadUrl;
  const unavailable = attestedPlan ? "Le plan d’origine n’est plus disponible ; la géométrie reste visible." : null;
  // The page's plan, from its plan file (signed for the member), the attested bytes of a takeoff of an affaire, or the
  // job's upload: one source per page, drawn by the review's page reader. Its key holds everything its address is made
  // from (as the load's dependencies did before the reader was extracted): a plan set known after the first render, or
  // a takeoff found attested, loads the plan again.
  const pdfSource = useMemo<PdfPageSource | null>(() => (hasPage ? {
    key: JSON.stringify([sourceKey, attestedPlan, attestedUrl, planFileId, planSetId, uploadUrl]),
    url: () => (!attestedPlan && planFileId && planSetId
      ? readJson(`/api/takeoff/plan-sets/${encodeURIComponent(planSetId)}/files/${encodeURIComponent(planFileId)}?include_download_url=true`)
        .then((body) => (body.data as { plan_file?: { download_url?: string | null } } | undefined)?.plan_file?.download_url ?? null)
      : Promise.resolve(attestedPlan ? attestedUrl : uploadUrl)),
  } : null), [attestedPlan, attestedUrl, hasPage, planFileId, planSetId, sourceKey, uploadUrl]);

  const [frameMetrics, setFrameMetrics] = useState({ size: EMPTY_FRAME, fitSize: EMPTY_FRAME, panelsOverlap: false });
  const contextual = Boolean(workshop);
  const panelsWouldOverlap = useCallback(() => {
    const element = frame.current;
    const footprint = panelFootprint.current;
    return !!element && !!footprint && element.getBoundingClientRect().width < footprint.getBoundingClientRect().width;
  }, []);
  const measureFrame = useCallback((element: HTMLDivElement, fitToFrame = false) => {
    const width = element.clientWidth;
    const height = contextual ? element.clientHeight : 0;
    if (!width || (contextual && !height)) return;
    const expanded = contextual && document.fullscreenElement?.contains(element);
    const panelsOverlap = panelsWouldOverlap();
    setFrameMetrics(current => {
      const size = current.size.width === width && current.size.height === height ? current.size : { width, height };
      // Fullscreen reveals more of the current view. An explicit fit or a first reading uses the actual frame.
      const fitSize = !expanded || fitToFrame || !current.fitSize.width ? size : current.fitSize;
      return size === current.size && fitSize === current.fitSize && panelsOverlap === current.panelsOverlap
        ? current : { size, fitSize, panelsOverlap };
    });
  }, [contextual, panelsWouldOverlap]);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => measureFrame(element);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    // Density or root text size can change the panel footprint even if the frame stays the same.
    if (panelFootprint.current) observer?.observe(panelFootprint.current);
    window.addEventListener("resize", measure);
    if (contextual) document.addEventListener("fullscreenchange", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
      if (contextual) document.removeEventListener("fullscreenchange", measure);
    };
  }, [contextual, measureFrame, reading]);
  const { width: frameWidth, height: frameHeight } = frameMetrics.fitSize;
  const base = useMemo(() => (page ? { width: page.reading.size_pt[0], height: page.reading.size_pt[1] } : null), [page]);
  const fit = base && frameWidth > 0 ? Math.min(frameWidth / base.width,
    contextual && frameHeight > 0 ? frameHeight / base.height : Infinity) : 0.25;
  const origin = contextual && base ? {
    x: Math.max(0, (frameWidth - base.width * fit) / 2),
    y: Math.max(0, (frameHeight - base.height * fit) / 2),
  } : { x: 0, y: 0 };
  const pageOffset = { x: origin.x + offset.x, y: origin.y + offset.y };
  const scale = fit * zoom;
  const plan = usePdfPage({ source: pdfSource, page: page?.source_page ?? null, scale, canvas, detailCanvas, frame, offset: pageOffset });
  const planWarning = planMessage(plan.failure, unavailable);
  const answerRevision = workshop?.answerRevision;
  const visitId = workshop?.visitId;
  const atelierPlan = useMemo(() => answerRevision !== undefined && visitId !== undefined && page ? {
    name: sourceName ?? page.source_file_name, query: reviewQuery, answerRevision, visitId, painted: plan.painted, unavailable: planWarning || null,
  } : null, [answerRevision, visitId, page, sourceName, reviewQuery, plan.painted, planWarning]);
  useTakeoffToolView("atelierPlan", atelierPlan);
  const rendering = plan.rendering;
  const drawMode = editor.draft?.mode === "find" || editor.draft?.mode === "trace";
  const pageScale = page?.reading.scale;
  const calibration = pageScale?.calibration;
  const geometryDenominator = pageScale?.status === "zoned" || pageScale?.reason === "ambiguous_scale" ? null : pageScale?.denominator ?? calibration?.denominator;
  useLayoutEffect(() => {
    const viewport = frame.current;
    if (!location || pageId !== location.pageId || !base || !viewport || !geometryDenominator || !frameWidth) return;
    const x = location.outline.map((point) => point[0]);
    const y = location.outline.map((point) => point[1]);
    const center = [(Math.min(...x) + Math.max(...x)) / 2, (Math.min(...y) + Math.max(...y)) / 2];
    const { clientHeight, clientWidth } = viewport;
    setViews((current) => withView(current, location.pageId, (view) => {
      const ratio = fit * view.zoom / pointsToMetres(1, geometryDenominator);
      return { ...view, offset: { x: clientWidth / 2 - center[0] * ratio - origin.x, y: clientHeight / 2 - center[1] * ratio - origin.y } };
    }));
    setLocation(null);
  }, [location, pageId, base, geometryDenominator, frameWidth, fit, origin.x, origin.y, setViews]);

  // Ctrl/⌘ + wheel (and trackpad pinch) zooms the plan shown, without zooming the page: a non-passive listener.
  useEffect(() => {
    const element = frame.current;
    if (!element || pageId === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (contextual) drag.current = null;
      setViews((current) => withView(current, pageId, (view) => zoomed(view, event.deltaY < 0 ? 1.15 : 1 / 1.15)));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [contextual, reading, pageId, setViews]);

  const capture = captureDraft?.pageId === pageId ? captureDraft : null;
  const trace = usePipeTrace(jobId, reading?.job_id === jobId ? page : null, hidden);
  const selectionMode = contextual && !panMode && !trace.active && !capture && !editor.draft && !editor.pending;
  const blocksNavigation = workshop?.blocksNavigation;
  useLayoutEffect(() => {
    if (!blocksNavigation) return;
    blocksNavigation.current = () => trace.active || !!capture || !!editor.draft || editor.pending || drag.current !== null;
    return () => { blocksNavigation.current = null; };
  }, [blocksNavigation, trace.active, capture, editor.draft, editor.pending]);
  const availableReceipts = proofSelection && page ? trace.receipts.filter(receipt => receiptMatchesPage(page, receipt)) : [];
  const linkedReceipts = availableReceipts.filter(receipt => receipt.segments.some(segment => focus.has(segment.itemId)));
  const selectableReceipts = focus.size ? linkedReceipts : availableReceipts;
  const selectedReceipt = proofSelection?.id ? selectableReceipts.find(receipt => receipt.id === proofSelection.id)
    : !trace.more && linkedReceipts.length === 1 ? linkedReceipts[0] : undefined;
  const hashDocument = selectedReceipt && !trace.active && plan.painted && !planWarning ? plan.contentHash : undefined;
  const [checkedPdf, setCheckedPdf] = useState<{ read: () => Promise<string>; hash: string } | null>(null);
  useEffect(() => {
    if (!hashDocument) return;
    let active = true;
    void hashDocument().then(hash => { if (active) setCheckedPdf({ read: hashDocument, hash }); })
      .catch(() => { if (active) setCheckedPdf({ read: hashDocument, hash: "" }); });
    return () => { active = false; };
  }, [hashDocument]);
  const pdfHash = hashDocument && checkedPdf?.read === hashDocument ? checkedPdf.hash : undefined;
  const confirmedPath = useConfirmedPath(page, selectedReceipt, pdfHash);
  const visibleProof = confirmedPath && selectedReceipt && !hidden.has(selectedReceipt.network) ? selectedReceipt : null;
  const metres = (length: number) => length.toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " m";
  const traceAvailable = !capture && !editor.draft && !editor.pending && !planWarning && plan.painted && !!plan.contentHash;
  const tracing = trace.active && traceAvailable && !trace.pending;
  const canEditSurface = editDeductions && !trace.active && !capture && selectedSurface?.scaleUsable === true && page?.surface_sheet?.retained === true && page.surface_sheet.can_edit && !planWarning && plan.painted;
  useSurfaceProposalTools(canEditSurface && page && selectedSurface && page.surface_sheet ? {
    id: selectedSurface.itemId, pageId: page.id, sourcePage: page.source_page, name: page.surface_sheet.name,
    revision: page.surface_sheet.index, gross: selectedSurface.gross, net: selectedSurface.report?.net_m2 ?? selectedSurface.gross,
    propose: editor.proposeFromTool,
  } : null);

  useLayoutEffect(() => {
    if (inspectorOpen) inspectorClose.current?.focus({ preventScroll: true });
  }, [inspectorOpen, pickedItemId]);

  useLayoutEffect(() => {
    if (trace.active || !returnToTraceControl.current) return;
    returnToTraceControl.current = false;
    traceControl.current?.focus({ preventScroll: true });
  }, [trace.active]);

  const leftPanel = workshop?.leftPanel;
  const setLeftPanel = workshop?.setLeftPanel;
  const { panelsOverlap } = frameMetrics;
  useLayoutEffect(() => {
    if (!setLeftPanel || !panelsOverlap || !leftPanel || !inspectorOpen) return;
    // Keep the focused panel, otherwise keep the panel opened from the toolbar.
    if (inspectorClose.current?.closest("aside")?.contains(document.activeElement)) setLeftPanel(null);
    else setInspectorOpen(false);
  }, [inspectorOpen, leftPanel, panelsOverlap, setLeftPanel]);

  const readingStatus = error && !reading ? <p role="alert" className="text-sm text-danger">{error}</p>
    : !reading ? <p role="status" className="text-sm text-muted-foreground"><LoaderCircle className="mr-2 inline size-4 animate-spin" />Lecture vectorielle…</p>
    : sourcePage !== undefined && !page ? <p role="status">Lecture vectorielle indisponible sur la page {sourcePage}.</p>
    : null;
  const sourcePdf = sourcePage === undefined ? null
    : error && !reading ? renderSourcePdf?.("unavailable")
    : reading && !page ? renderSourcePdf?.("missing")
    : null;
  if (!workshop && (!reading || readingStatus || reading.pages.length === 0)) return sourcePdf ?? readingStatus;

  // Page metres back to sheet points, then to screen pixels.
  const pixelsPerMetre = geometryDenominator ? scale / pointsToMetres(1, geometryDenominator) : 0;
  const toScreen = (metres: number) => metres * pixelsPerMetre;
  const missingLocation = workshop && page && !page.items.some(({ takeoff_item_id, geometry }) => {
    if (!focus.has(takeoff_item_id)) return false;
    if (geometry.kind === "surface") return pixelsPerMetre > 0 && (geometry.polygon_m?.length ?? 0) >= 6;
    const zone = geometry.scale_zone === undefined ? undefined : pageScale?.zones?.[geometry.scale_zone];
    return geometry.kind === "network" && (Boolean(zone) || pixelsPerMetre > 0) &&
      geometry.segments_m.some(([x0, y0, x1, y1]) => x0 !== x1 || y0 !== y1);
  });
  const referenceLine = calibration?.reference_line;
  const pointing = Boolean(capture && capture.points.length < captureLabels(capture.zoned, Boolean(referenceLine)).length && plan.painted);
  const setCapture = (next: ScaleCapture | null) => {
    setKeyboardPoint(null);
    setCaptureDraft(next && pageId ? { ...next, pageId } : null);
  };
  const capturePoint = (point: Point) => {
    if (capture) setCaptureDraft({ ...capture, points: [...capture.points, point] });
  };
  const pagePoint = (x: number, y: number) => {
    if (!base) return null;
    const visible = screenPointToVisible({ x, y }, base, { scale, offset: pageOffset });
    return visible ? { x: visible.x * base.width, y: visible.y * base.height } : null;
  };
  const startCapture = (check?: CalibrationCheck) => {
    if (check) {
      setCapture({ points: [...(check.zone ?? []), ...(referenceLine ? [] : check.calibration_line), ...check.check_line],
        zoned: check.zone !== null, replacing: check.id });
    } else {
      setCapture({ points: [], zoned: calibration?.multiple_scales !== false });
      frame.current?.focus({ preventScroll: true });
    }
  };
  const saveCalibration = async (input: CalibrationCheckInput) => {
    if (!page || !plan.contentHash || !onCalibrationSaved) throw new Error("Affichez la feuille d’origine pour enregistrer son contrôle.");
    const source_sha256 = await plan.contentHash();
    const response = await fetch(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages/${encodeURIComponent(page.id)}/calibration-check`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, source_sha256 }),
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message ?? "Le contrôle d’échelle n’a pas pu être enregistré.");
    const { check } = saveCalibrationCheckResultSchema.parse(body.data);
    setReading(current => current && { ...current, pages: current.pages.map(entry => {
      const currentScale = entry.reading.scale;
      const currentCalibration = currentScale.calibration;
      if (entry.id !== page.id || !currentCalibration || currentCalibration.checks?.some(saved => saved.id === check.id)) return entry;
      return { ...entry, reading: { ...entry.reading, scale: { ...currentScale,
        calibration: { ...currentCalibration, checks: [...(currentCalibration.checks ?? []), check] } } } };
    }) });
    // Every saved dimension changes the server-side page revision, including a successful zoned check.
    setReadRevision(revision => revision + 1);
    if (!check.comparison.consistent || check.replaces_check_id) {
      setError("");
      try {
        await onCalibrationSaved();
      } catch {
        setError("Contrôle enregistré. Rechargez la revue pour afficher les décisions actualisées.");
      }
    }
  };
  const pointAt = (event: { clientX: number; clientY: number }): SurfacePoint | null => {
    const target = frame.current;
    const rect = target?.getBoundingClientRect();
    if (!target || !rect || !geometryDenominator) return null;
    const point = pagePoint(event.clientX - rect.left - target.clientLeft, event.clientY - rect.top - target.clientTop);
    return point && [pointsToMetres(point.x, geometryDenominator), pointsToMetres(point.y, geometryDenominator)];
  };
  const pageBounds = base && geometryDenominator
    ? [pointsToMetres(base.width, geometryDenominator), pointsToMetres(base.height, geometryDenominator)] : [0, 0];
  const clampToPage = (point: SurfacePoint): SurfacePoint => [
    Math.round(Math.max(0, Math.min(point[0], pageBounds[0])) * 1e4) / 1e4,
    Math.round(Math.max(0, Math.min(point[1], pageBounds[1])) * 1e4) / 1e4,
  ];
  const zones = selectedSurface?.report?.zones ?? [];
  function locateZone(surface: MeasuredSurface, zone: SurfaceDeductionReport["zones"][number]) {
    setPageId(surface.pageId);
    setSelection({ pageId: surface.pageId, itemId: surface.itemId, zoneId: zone.id });
    setLocation({ pageId: surface.pageId, outline: zone.outline });
  }
  function zoneHref(itemId: string, zoneId: string) {
    const query = new URLSearchParams(reviewQuery);
    query.set("surface", itemId);
    query.set("zoneDeduite", zoneId);
    if (onLocateSurface) query.set("line", itemId);
    return `?${query}`;
  }
  const colorOf = new Map(networks.map((entry) => [entry.name, entry.color]));
  const toggle = (name: string, isolate: boolean) => {
    const picked = page?.items.find(item => item.takeoff_item_id === pickedItemId);
    if (picked && (isolate ? toggleOf(picked) !== name : toggleOf(picked) === name)) setInspectorOpen(false);
    setHidden((current) => {
      if (isolate) return new Set([...networks.map((entry) => entry.name), ...(surfaces.length > 0 ? [SURFACES] : [])].filter((entry) => entry !== name));
      const next = new Set(current);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  };
  const pickedItem = page?.items.find(item => item.takeoff_item_id === pickedItemId && !hidden.has(toggleOf(item)));
  const closeInspector = () => {
    setInspectorOpen(false);
    const target = selectionMode && pickedControl.current?.isConnected ? pickedControl.current : selectControl.current;
    target?.focus({ preventScroll: true });
  };
  const togglePanel = (panel: Exclude<WorkshopPanel, null>) => {
    workshop?.setLeftPanel(workshop.leftPanel === panel ? null : panel);
    if (panelsWouldOverlap()) setInspectorOpen(false);
  };
  const closePanel = (panel: Exclude<WorkshopPanel, null>) => {
    workshop?.setLeftPanel(null);
    const control = panel === "posts" ? postsControl : toolsControl;
    control.current?.focus({ preventScroll: true });
  };
  const startTrace = () => {
    trace.start();
    setKeyboardPoint(null);
    setInspectorOpen(false);
    workshop?.setLeftPanel("tools");
    if (contextual) frame.current?.focus({ preventScroll: true });
  };
  const cancelTrace = () => {
    returnToTraceControl.current = contextual;
    trace.cancel();
  };
  const selectGeometry = (id: string, control: SVGElement) => {
    if (!selectionMode) return;
    pickedControl.current = control;
    setPickedItemId(id);
    setInspectorOpen(true);
    if (panelsWouldOverlap()) workshop?.setLeftPanel(null);
  };
  const targetGeometry = (target: EventTarget | null) =>
    selectionMode && target instanceof SVGElement ? target.closest<SVGElement>("[data-workshop-geometry]") : null;
  const geometryControl = (item: VectorItem, interactive: boolean) => {
    if (!contextual || !interactive) return {};
    const id = item.takeoff_item_id;
    const label = item.geometry.kind === "surface" ? "Surface mesurée" : "Réseau " + networkLabel(item);
    const name = focus.has(id) ? label + " · " + workshop?.postLabel : label;
    return {
      "data-workshop-geometry": id,
      "data-workshop-selected": pickedItemId === id || undefined,
      role: selectionMode ? "button" : undefined,
      tabIndex: selectionMode ? 0 : undefined,
      "aria-label": selectionMode ? name : undefined,
      "aria-pressed": selectionMode ? pickedItemId === id : undefined,
      onKeyDown: (event: ReactKeyboardEvent<SVGElement>) => {
        if (!selectionMode || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) selectGeometry(id, event.currentTarget);
      },
      onClick: (event: React.MouseEvent<SVGElement>) => {
        if (event.detail === 0) selectGeometry(id, event.currentTarget);
      },
    };
  };
  const onPointerDown = (event: ReactPointerEvent) => {
    if (contextual && !event.isPrimary) {
      drag.current = null;
      return;
    }
    if (drawMode || event.button !== 0) return;
    drag.current = { x: event.clientX - offset.x, y: event.clientY - offset.y, pointerId: event.pointerId, moved: false,
      itemId: targetGeometry(event.target)?.dataset.workshopGeometry };
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const next = { x: event.clientX - start.x, y: event.clientY - start.y };
    if ((contextual || pointing || tracing) && !start.moved && Math.hypot(next.x - offset.x, next.y - offset.y) < 4) return;
    if (contextual && !start.moved) event.currentTarget.setPointerCapture(event.pointerId);
    start.moved = true;
    changeView(view => ({ ...view, offset: next }));
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = drag.current;
    if (!start || start.pointerId !== event.pointerId) return;
    drag.current = null;
    if (start.moved) return;
    if (!tracing && !pointing) {
      if (!selectionMode) return;
      const control = targetGeometry(document.elementFromPoint(event.clientX, event.clientY));
      if (control && start.itemId && control.dataset.workshopGeometry === start.itemId) selectGeometry(start.itemId, control);
      return;
    }
    const target = event.currentTarget;
    const rect = target.getBoundingClientRect();
    const point = pagePoint(event.clientX - rect.left - target.clientLeft, event.clientY - rect.top - target.clientTop);
    if (!point) return;
    if (tracing) trace.point(point, (event.pointerType === "touch" ? 12 : 6) / scale);
    else capturePoint(point);
  };
  const onPointKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if ((!pointing && !tracing) || !base) return;
    const target = event.currentTarget;
    const point = keyboardPoint ?? pagePoint(target.clientWidth / 2, target.clientHeight / 2) ?? { x: base.width / 2, y: base.height / 2 };
    const motion = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (motion || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      if (!motion) {
        if (tracing) trace.point(point, 6 / scale);
        else capturePoint(point);
        return;
      }
      const step = event.shiftKey ? 10 : 1;
      const next = { x: Math.max(0, Math.min(base.width, point.x + motion[0] * step)),
        y: Math.max(0, Math.min(base.height, point.y + motion[1] * step)) };
      setKeyboardPoint(next);
      changeView(view => {
        const x = next.x * scale + view.offset.x + origin.x, y = next.y * scale + view.offset.y + origin.y;
        const dx = Math.max(0, Math.min(target.clientWidth, x)) - x;
        const dy = Math.max(0, Math.min(target.clientHeight, y)) - y;
        return { ...view, offset: { x: view.offset.x + dx, y: view.offset.y + dy } };
      });
    }
  };
  const points = capture?.points ?? [];
  const zone = capture?.zoned && points[0] && points[1] ? calibrationZone([points[0], points[1]]) : null;
  const dimensionPoints = capture?.zoned ? points.slice(2) : points;
  const wholePageContradiction = activeCalibrationChecks(calibration?.checks).some(check => check.zone === null && !check.comparison.consistent);
  const scaleStatus = wholePageContradiction ? "unverified" : pageScale?.status ?? "unverified";
  const decisions = page?.reading.decisions ?? null;
  const decisionCalls = decisions ? decisions.calls.batch + decisions.calls.dedicated : 0;
  const reviewCount = page?.reading.to_review ?? 0;

  const toolsOpen = workshop?.leftPanel === "tools" || trace.active;
  const postsOpen = workshop?.leftPanel === "posts";
  const canStartTrace = Boolean(trace.sheet?.retained && trace.sheet.scale_usable && trace.sheet.can_validate);

  return (
    <section data-workshop-viewer={contextual || undefined} aria-label="Lecture vectorielle du plan" onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || (contextual && document.fullscreenElement)) return;
      if (trace.active && !trace.pending) {
        event.stopPropagation();
        cancelTrace();
      } else if (workshop?.leftPanel && event.target instanceof Element && event.target.closest("#atelier-postes, #atelier-outils")) {
        event.stopPropagation();
        closePanel(workshop.leftPanel);
      } else if (inspectorOpen && pickedItem) {
        event.stopPropagation();
        closeInspector();
      } else if (workshop?.leftPanel) {
        event.stopPropagation();
        closePanel(workshop.leftPanel);
      }
    }} className={workshop ? styles.viewer : fill
      ? "grid h-full min-h-0 grid-cols-[16rem_1fr] gap-4 bg-surface p-4 max-xl:h-96 max-sm:grid-cols-1 max-sm:grid-rows-[8rem_minmax(0,1fr)]"
      : "grid gap-4 rounded-control border border-border bg-surface p-4 lg:grid-cols-[18rem_1fr]"}>
      {workshop && <div className={styles.rail} role="group" aria-label="Outils de l’atelier">
        <Button ref={postsControl} size="icon" variant="ghost" title="Postes affichés" aria-label="Postes affichés"
          aria-controls="atelier-postes" aria-expanded={postsOpen} disabled={trace.active} onClick={() => togglePanel("posts")}><List aria-hidden /></Button>
        {!readingStatus && reading && <>
          <Button ref={selectControl} size="icon" variant="ghost" title="Sélectionner" aria-label="Sélectionner"
            aria-pressed={selectionMode} disabled={trace.active || !!capture || !!editor.draft} onClick={() => setPanMode(false)}><MousePointer2 aria-hidden /></Button>
          <Button size="icon" variant="ghost" title="Panoramique" aria-label="Panoramique"
            aria-pressed={panMode && !trace.active} disabled={trace.active || !!capture || !!editor.draft} onClick={() => setPanMode(true)}><Hand aria-hidden /></Button>
          {!readOnly && trace.sheet && <Button ref={traceControl} size="icon" variant="ghost" title="Suivre cette conduite" aria-label="Suivre cette conduite"
            disabled={!traceAvailable || !canStartTrace || trace.active} onClick={startTrace}><Route aria-hidden /></Button>}
          <Button ref={toolsControl} size="icon" variant="ghost" title="Réglages et preuves" aria-label="Réglages et preuves"
            aria-controls="atelier-outils" aria-expanded={toolsOpen} disabled={trace.active} onClick={() => togglePanel("tools")}><SlidersHorizontal aria-hidden /></Button>
        </>}
      </div>}
      {workshop && <aside id="atelier-postes" aria-labelledby="titre-atelier-postes" hidden={!postsOpen} className={styles.posts}>
        <div className={styles.panelHeader}>
          <h2 id="titre-atelier-postes">Postes affichés</h2>
          <Button size="icon" variant="ghost" aria-label="Replier les postes" onClick={() => closePanel("posts")}><X aria-hidden /></Button>
        </div>
        {workshop.posts}
      </aside>}
      {sourcePdf ?? (readingStatus ? <div className={styles.readingStatus}>{readingStatus}</div> : reading && <>
      <div id={contextual ? "atelier-outils" : undefined} data-workshop-tools={contextual || undefined} data-tracing={contextual && trace.active || undefined}
        hidden={contextual && !toolsOpen} className={workshop ? styles.tools : fill ? "flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto" : "flex min-w-0 flex-col gap-4"}>
        {workshop && <div className={styles.panelHeader}>
          <h2>Réglages et preuves</h2>
          <Button size="icon" variant="ghost" aria-label="Replier les réglages et preuves" disabled={trace.active}
            onClick={() => closePanel("tools")}><X aria-hidden /></Button>
        </div>}
        <label className="text-xs font-medium text-muted-foreground" htmlFor={`vector-page-${jobId}`}>Page lue</label>
        <NativeSelect id={`vector-page-${jobId}`} size="sm" disabled={sourcePage !== undefined} value={pageId ?? ""} onChange={(event) => setPageId(event.target.value)}>
          {reading.pages.map((entry) => (
            <option key={entry.id} value={entry.id}>{entry.source_file_name ?? "Plan"} · page {entry.source_page}</option>
          ))}
        </NativeSelect>
        {measurableOnPage.length > 0 && <div className="grid gap-1">
          <label className="text-xs font-medium text-muted-foreground" htmlFor={`surface-deduction-item-${jobId}`}>Surface du poste</label>
          <NativeSelect id={`surface-deduction-item-${jobId}`} size="sm" value={selectedSurface?.itemId ?? ""}
            onChange={(event) => {
              if (pageId) setSelection({ pageId, itemId: event.target.value || null, zoneId: null });
            }}>
            <option value="">Choisir une surface</option>
            {measurableOnPage.map((surface) => <option key={surface.itemId} value={surface.itemId}>{surface.title}</option>)}
          </NativeSelect>
        </div>}
        {selectedSurface && <SurfaceDeductionPanel key={selectedSurface.itemId} surface={selectedSurface} zoneId={zoneId}
          canEdit={canEditSurface} reportTarget={selectedSurface.itemId === surfaceReportTarget?.surfaceId ? surfaceReportTarget : undefined}
          editor={editor} selectZone={(id) => {
            const zone = zones.find((candidate) => candidate.id === id);
            if (zone) locateZone(selectedSurface, zone);
          }}
          reload={() => {
            setNewReports(new Map());
            editor.clear();
            setReadRevision((value) => value + 1);
          }} />}
        <div className="flex flex-wrap gap-2">
          <Badge variant={scaleStatus === "unverified" ? "warning" : "neutral"}>
            Échelle {geometryDenominator ? `1/${formatDenominator(geometryDenominator)} ` : ""}{SCALE_LABELS[scaleStatus]}
          </Badge>
          {page?.reading.detection != null ? <Badge variant="info">Détection {Math.round(page.reading.detection * 100)} %</Badge> : null}
        </div>
        {pageScale?.zones && <section aria-label="Échelles des zones" className="grid gap-1 text-xs">
          {pageScale.zones.map((part, i) => <p key={i}>
            <strong>{part.title} · 1/{formatDenominator(part.denominator)}</strong>{" · "}
            {part.status === "verified" ? `cote vérifiée (${part.cotes[0]?.value_m.toLocaleString("fr-FR")} m)`
              : part.status === "dimension_mismatch" ? "cote contradictoire, longueurs écartées" : "cote manquante, longueurs écartées"}
          </p>)}
          {pageScale.crossings && pageScale.crossings.paths > 0 && <>
            <p className="text-warning">{pageScale.crossings.paths === 1 ? "1 tracé traverse" : `${pageScale.crossings.paths} tracés traversent`} une limite d’échelle.
              {" "}Longueur écartée du total. Reprenez chaque portion dans sa propre zone.</p>
            <Button size="sm" variant="outline" aria-pressed={crossingsOnPage === pageId}
              onClick={() => setCrossingsOnPage(crossingsOnPage === pageId ? null : pageId)}>Repérer les traversées sur le plan</Button>
          </>}
        </section>}
        {scaleStatus === "unverified" ? (
          <p className="text-xs text-warning">{calibration
            ? pageScale?.reason === "ambiguous_scale" ? "Le détail ne possède pas de cadre d’échelle vérifiable. Les longueurs sont écartées."
              : "Une cote contredit la calibration. Les longueurs et surfaces de cette feuille passent par la revue."
            : <>Échelle non vérifiée ({pageScale?.reason ?? "raison inconnue"}) : ni longueur ni surface sur cette page.</>}</p>
        ) : null}
        {proofSelection && selectableReceipts.length > 0 && !trace.active && <label className="grid gap-1 text-xs font-medium">
          {focus.size ? "Preuve du poste sur le plan" : "Parcours validés de la feuille"}
          <NativeSelect size="sm" value={selectedReceipt?.id ?? ""} onChange={event => proofSelection.select(event.target.value)}>
            <option value="" disabled>Choisir un parcours validé</option>
            {selectableReceipts.map(receipt => <option key={receipt.id} value={receipt.id}>
              {receipt.network} · {metres(receipt.length_m)} · {receipt.reason}
            </option>)}
          </NativeSelect>
        </label>}
        {!readOnly && page?.pipe_trace_sheet && <PipeTracePanel review={trace} pageNumber={page.source_page} startDisabled={!traceAvailable}
          start={workshop ? undefined : startTrace} cancel={workshop ? cancelTrace : undefined}
          validate={() => {
            if (traceAvailable && plan.contentHash) {
              if (proofSelection?.id) proofSelection.select("");
              void trace.save(plan.contentHash);
            }
          }} />}
        {page && calibration && <TakeoffScaleCheck key={page.id} scale={page.reading.scale} capture={capture}
          canStart={Boolean(onCalibrationSaved)} disabled={calibrationDisabled || trace.active || editor.draft !== null || editor.pending
            || !plan.contentHash || !plan.painted}
          onStart={startCapture} onChange={setCapture} onSave={saveCalibration} />}
        {decisions ? (
          <p className="text-xs text-muted-foreground">
            {isLocalModelPromptVersion(decisions.prompt_version)
              ? <>ChatGPT local : {plural(decisionCalls, "demande")}</>
              : <>Decisions : {plural(decisionCalls, "appel")}</>}, {plural(decisions.total_tokens, "jeton")}, {plural(decisions.answered, "réponse")}
          </p>
        ) : null}
        {decisions?.stop ? <p role="status" className="text-xs text-warning">{decisions.stop.message}</p> : null}
        {reviewCount > 0 ? <p className="text-xs text-muted-foreground">{plural(reviewCount, "groupe")} de tracés à revoir</p> : null}
        <div role="group" aria-label="Réseaux" className="flex flex-col gap-1">
          {networks.length === 0 ? <p className="text-xs text-muted-foreground">Aucun réseau mesuré sur cette page.</p> : null}
          {networks.map((entry) => (
            <label key={entry.name} className="flex flex-wrap items-center gap-x-2 text-sm" title="Alt-clic : n’afficher que ce réseau">
              {/* One handler: React fires onClick and onChange for the same click, so Alt is read from the change's click. */}
              <input type="checkbox" checked={!hidden.has(entry.name)} aria-label={`Afficher ${entry.name}`}
                disabled={trace.active}
                onChange={(event) => toggle(entry.name, (event.nativeEvent as MouseEvent).altKey === true)} />
              <span aria-hidden className="inline-block size-3 rounded-tag" style={{ background: entry.color }} />
              <span className="font-medium">{entry.name}</span>
              <span className="ml-auto tabular-nums text-muted-foreground">{entry.length.toFixed(2)} m</span>
              {sources.get(entry.name) ? <span className="basis-full pl-6 text-xs text-muted-foreground">{sources.get(entry.name)}</span> : null}
            </label>
          ))}
        </div>
        {surfaces.length > 0 ? (
          <div role="group" aria-label="Surfaces" className="flex flex-col gap-1">
            <label className="flex items-center gap-2 text-sm" title="Alt-clic : n’afficher que les surfaces">
              <input type="checkbox" checked={!hidden.has(SURFACES)} disabled={trace.active} aria-label="Afficher les surfaces"
                onChange={(event) => toggle(SURFACES, (event.nativeEvent as MouseEvent).altKey === true)} />
              <span aria-hidden className="inline-block size-3 rounded-tag border-2" style={{ borderColor: SURFACE_COLOR }} />
              <span className="font-medium">{SURFACES} ({surfaces.length})</span>
              <span className="ml-auto tabular-nums text-muted-foreground">
                {surfaces.reduce((total, item) => total + (item.geometry.area_m2 ?? 0), 0).toFixed(2)} m²
              </span>
            </label>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {(page?.items ?? []).filter((item) => !hidden.has(toggleOf(item))).length} / {page?.items.length ?? 0} éléments affichés
        </p>
      </div>
      <div data-workshop-plan={contextual || undefined} className={fill ? "flex min-h-0 min-w-0 flex-col gap-2" : "flex min-w-0 flex-col gap-2"}>
        {missingLocation && <p role="status" className="text-sm text-muted-foreground">{ATELIER_NO_LOCATION}</p>}
        <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="Zoom du plan">
          <Button size="icon-sm" variant="outline" aria-label="Zoom arrière" onClick={() => changeView((view) => zoomed(view, 1 / 1.25))}><Minus className="size-4" /></Button>
          <Button size="sm" variant="outline" aria-label={workshop ? `${percent(zoom)} · Rétablir le zoom à 100 %` : undefined}
            onClick={() => changeView((view) => ({ ...view, zoom: 1 }))}>{workshop ? percent(zoom) : "100 %"}</Button>
          <Button size="icon-sm" variant="outline" aria-label="Zoom avant" onClick={() => changeView((view) => zoomed(view, 1.25))}><Plus className="size-4" /></Button>
          <Button size="sm" variant="ghost" onClick={() => {
            if (contextual && frame.current) measureFrame(frame.current, true);
            changeView(() => FITTED);
          }}><Maximize2 className="mr-1 size-4" />Ajuster</Button>
          {measured.length > 0 && <SurfaceDeductionsReport surfaces={measured} zoneHref={zoneHref} container={workshop?.root} locate={(surface, zone) => {
            editor.clear();
            setCapture(null);
            trace.cancel();
            locateZone(surface, zone);
            onLocateSurface?.(surface.itemId);
          }} />}
          {visibleProof && <p className="ml-2 flex flex-wrap items-center gap-2 text-sm" role="status">
            <strong className="inline-flex items-center gap-1">
              <svg width="26" height="10" aria-hidden="true">
                <path d="M3 5H23" stroke="var(--color-foreground)" strokeWidth="7" strokeLinecap="round" />
                <path d="M3 5H23" stroke="var(--color-surface)" strokeWidth="2" strokeDasharray="5 7" />
              </svg>Parcours validé · {metres(visibleProof.length_m)}
            </strong>
            <span>Réseau {visibleProof.network} détecté · {metres(networks.find(entry => entry.name === visibleProof.network)?.length ?? 0)}</span>
          </p>}
          {proofSelection && !trace.active && ((proofSelection.id && !selectedReceipt && trace.receipts.length > 0)
            || (selectedReceipt && pdfHash !== undefined && !confirmedPath)) && <p role="status" className="ml-2 text-sm">
            {trace.more && !selectedReceipt ? "Chargez les parcours précédents pour retrouver cette preuve." : "Cette preuve ne peut pas être située sur la feuille affichée."}</p>}
          {rendering ? <LoaderCircle aria-label="Rendu du plan" className="ml-2 size-4 animate-spin text-muted-foreground" /> : null}
        </div>
        <div ref={frame} data-workshop-frame={contextual || undefined} tabIndex={capture || tracing ? 0 : -1} role={capture || tracing ? "group" : undefined}
          aria-label={tracing ? "Pointage de la conduite sur le plan" : capture ? "Pointage de la cote sur le plan" : undefined}
          className={`relative ${fill ? "min-h-0 flex-1" : "h-[32rem]"} ${pointing || tracing || drawMode ? "cursor-crosshair" : selectionMode ? "cursor-default" : "cursor-grab"} overflow-hidden rounded-control border border-border-subtle bg-surface-subtle`}
          onKeyDown={onPointKey} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
          onPointerLeave={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}
          onClick={(event) => {
            if (!drawMode || !canEditSurface) return;
            const point = pointAt(event);
            if (point) void editor.place(clampToPage(point));
          }}>
          {contextual && <span ref={panelFootprint} data-workshop-panel-footprint aria-hidden="true" className={styles.panelFootprint} />}
          <div className="absolute left-0 top-0" style={{ transform: `translate(${pageOffset.x}px, ${pageOffset.y}px)` }}>
            <canvas ref={canvas} aria-hidden className="block" />
            <canvas ref={detailCanvas} hidden aria-hidden className="pointer-events-none absolute" />
            {base ? (
              <svg aria-label="Géométrie mesurée" role={workshop ? "group" : "img"} className="absolute left-0 top-0" width={base.width * scale} height={base.height * scale}>
                {pageScale?.zones?.map((part, i) => part.bounds_pt && <rect key={i} x={part.bounds_pt.x0 * scale} y={part.bounds_pt.y0 * scale}
                  width={(part.bounds_pt.x1 - part.bounds_pt.x0) * scale} height={(part.bounds_pt.y1 - part.bounds_pt.y0) * scale}
                  fill="none" stroke="var(--color-info)" strokeDasharray="6 3"><title>{part.title} · 1/{part.denominator}</title></rect>)}
                {crossingsOnPage === pageId && pageScale?.crossings?.segments_pt.map((line, i) =>
                  <line key={i} data-scale-crossing="" x1={line.x0 * scale} y1={line.y0 * scale} x2={line.x1 * scale} y2={line.y1 * scale}
                    stroke="var(--color-warning)" strokeWidth={4} strokeDasharray="6 3"><title>Traversée à reprendre</title></line>)}
                {zone && <rect x={zone.x0 * scale} y={zone.y0 * scale} width={(zone.x1 - zone.x0) * scale} height={(zone.y1 - zone.y0) * scale}
                  fill="var(--color-info)" fillOpacity={0.08} stroke="var(--color-info)" strokeDasharray="6 3" />}
                {surfaces.map((item) => {
                  const picked = item.takeoff_item_id === selectedSurface?.itemId;
                  const focused = picked || focus.has(item.takeoff_item_id);
                  const { polygon_m: polygon, holes_m: holes } = item.geometry;
                  if ((!picked && hidden.has(SURFACES)) || !polygon) return null;
                  const appearance = {
                    ...geometryControl(item, pixelsPerMetre > 0 && polygon.length >= 6 && !hidden.has(SURFACES)),
                    "data-kind": "surface",
                    pointerEvents: selectionMode && pixelsPerMetre > 0 && polygon.length >= 6 ? "all" : undefined,
                    "data-focus": focused || undefined,
                    fill: focused ? SURFACE_COLOR : "none",
                    fillOpacity: 0.15,
                    stroke: SURFACE_COLOR,
                    strokeWidth: focused ? 4 : 2,
                    strokeDasharray: "6 3",
                    strokeOpacity: focus.size > 0 && !focused ? 0.35 : 1,
                  };
                  if (!holes?.length) {
                    return <polygon key={item.takeoff_item_id} {...appearance} points={polygon.map(toScreen).join(" ")} />;
                  }
                  const rings = [polygon, ...holes].map((ring) => outlinePath(polygonPoints(ring), toScreen));
                  return <path key={item.takeoff_item_id} {...appearance} fillRule="evenodd" d={rings.join(" ")} />;
                })}
                {(page?.items ?? []).filter((item) => item.geometry.kind === "network" && !hidden.has(networkLabel(item)))
                  // A focused line is drawn last, over the others.
                  .sort((left, right) => Number(focus.has(left.takeoff_item_id)) - Number(focus.has(right.takeoff_item_id))).map((item) => {
                    const localScale = item.geometry.scale_zone === undefined ? undefined : pageScale?.zones?.[item.geometry.scale_zone];
                    const position = localScale ? (metres: number) => metres * scale / pointsToMetres(1, localScale.denominator) : toScreen;
                    const control = geometryControl(item, contextual && (Boolean(localScale) || pixelsPerMetre > 0)
                      && item.geometry.segments_m.some(([x0, y0, x1, y1]) => x0 !== x1 || y0 !== y1));
                    const hitPath = selectionMode && control.role === "button"
                      ? item.geometry.segments_m.map(([x0, y0, x1, y1]) => `M${position(x0)} ${position(y0)}L${position(x1)} ${position(y1)}`).join(" ")
                      : null;
                    return (
                      <g key={item.takeoff_item_id} {...control} data-network={networkLabel(item)} data-focus={focus.has(item.takeoff_item_id) || undefined}
                        stroke={colorOf.get(networkLabel(item)) ?? PALETTE[0]} strokeWidth={visibleProof ? 2 : focus.has(item.takeoff_item_id) ? 7 : 3} strokeLinecap="round"
                        strokeOpacity={focus.size > 0 && !focus.has(item.takeoff_item_id) ? 0.35 : 1}>
                        {hitPath && <path data-workshop-outline="" d={hitPath} aria-hidden="true" pointerEvents="none"
                          fill="none" stroke="none" strokeDasharray="3 5" strokeWidth={11} />}
                        {item.geometry.segments_m.map(([x0, y0, x1, y1], index) => (
                          <line key={index} x1={position(x0)} y1={position(y0)} x2={position(x1)} y2={position(y1)} />
                        ))}
                        {hitPath && <path d={hitPath} aria-hidden="true" fill="none" stroke="transparent" strokeWidth={24} />}
                      </g>
                    );
                  })}
                {visibleProof && confirmedPath && <g aria-label={"Parcours validé · " + metres(visibleProof.length_m)} pointerEvents="none">
                  {confirmedPath.map(segment => {
                    const [x1, y1, x2, y2] = segment.segment_m.map(value => value * scale / pointsToMetres(1, visibleProof.scale.denominator));
                    const ends = { x1, y1, x2, y2 };
                    return <g key={segment.id} strokeLinecap="round">
                      <line {...ends} stroke="var(--color-surface)" strokeWidth={11} />
                      <line {...ends} data-validated-segment={segment.id} stroke="var(--color-foreground)" strokeWidth={7} />
                      <line {...ends} stroke="var(--color-surface)" strokeWidth={2} strokeDasharray="5 7" />
                    </g>;
                  })}
                </g>}
                <PipeTraceHighlight review={trace} pixelsPerPoint={scale} />
                <SurfaceDeductionPaths zones={zones} zoneId={zoneId} editor={editor} toScreen={toScreen} />
                {capture && referenceLine && <line x1={referenceLine[0].x * scale} y1={referenceLine[0].y * scale}
                  x2={referenceLine[1].x * scale} y2={referenceLine[1].y * scale}
                  stroke="var(--color-info)" strokeWidth={3} strokeDasharray="4 2" />}
                {[0, 2].map(start => {
                  const from = dimensionPoints[start], to = dimensionPoints[start + 1];
                  return from && to ? <line key={start} x1={from.x * scale} y1={from.y * scale} x2={to.x * scale} y2={to.y * scale}
                    stroke="var(--color-info)" strokeWidth={2} /> : null;
                })}
                {points.map((point, index) => <circle key={index} cx={point.x * scale} cy={point.y * scale} r={4}
                  fill="var(--color-info)" stroke="var(--color-surface)" />)}
                {(pointing || tracing) && keyboardPoint && <circle cx={keyboardPoint.x * scale} cy={keyboardPoint.y * scale} r={6}
                  fill="none" stroke="var(--color-info)" strokeWidth={2} />}
              </svg>
            ) : null}
            {selectedSurface && <SurfaceDeductionHandles key={selectedSurface.itemId} editor={editor}
              toScreen={toScreen} pointAt={pointAt} clampToPage={clampToPage} />}
          </div>
        </div>
        {planWarning || error ? <p className="text-xs text-warning">{planWarning || error}</p> : null}
      </div>
      {workshop && inspectorOpen && pickedItem && <aside aria-labelledby="titre-atelier-inspecteur" className={styles.inspector}>
        <div className={styles.panelHeader}>
          <h2 id="titre-atelier-inspecteur">Élément sélectionné</h2>
          <Button ref={inspectorClose} size="icon" variant="ghost" aria-label="Replier l’inspecteur" onClick={closeInspector}><X aria-hidden /></Button>
        </div>
        <p className={styles.inspectedTitle}>{pickedItem.geometry.kind === "surface" ? "Surface mesurée" : (
          <><span className={styles.swatch} aria-hidden style={{ background: colorOf.get(networkLabel(pickedItem)) ?? PALETTE[0] }} />
            Réseau {networkLabel(pickedItem)}</>
        )}</p>
        <dl>
          {focus.has(pickedItem.takeoff_item_id) && <div><dt>Poste</dt><dd>{workshop.postLabel}</dd></div>}
          {pickedItem.geometry.length_m !== null && <div><dt>Longueur du tracé</dt><dd className={styles.measure}>{metres(pickedItem.geometry.length_m)}</dd></div>}
          {pickedItem.geometry.area_m2 !== null && <div><dt>Surface du tracé</dt><dd className={styles.measure}>{pickedItem.geometry.area_m2.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} m²</dd></div>}
          {pickedItem.geometry.dn !== null && <div><dt>Diamètre nominal</dt><dd className={styles.measure}>DN {pickedItem.geometry.dn}</dd></div>}
          <div><dt>Feuille</dt><dd>{page?.source_file_name ?? sourceName} · p. {page?.source_page}</dd></div>
        </dl>
      </aside>}
      </>)}
    </section>
  );
}
