"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { LoaderCircle, Maximize2, Minus, Plus } from "lucide-react";

import type { PipeTraceReceipt } from "@/lib/takeoff/pipe-trace-contracts";
import { receiptMatchesPage, resolveValidatedPipePath } from "./validated-pipe-path";
import { PipeTraceHighlight, PipeTracePanel } from "@/components/takeoff/review/PipeTracePanel";
import { MetreDxfDownload } from "./MetreDxfDownload";
import { MeasuredPlanTools } from "./MeasuredPlanTools";
import { usePipeTrace } from "@/components/takeoff/review/usePipeTrace";
import { outlinePath, SurfaceDeductionHandles, SurfaceDeductionPaths } from "@/components/takeoff/review/SurfaceDeductionLayer";
import { SurfaceDeductionPanel, SurfaceDeductionsReport, type MeasuredSurface } from "@/components/takeoff/review/SurfaceDeductionPanel";
import { useSurfaceProposalTools } from "@/components/takeoff/review/useSurfaceProposalTools";
import { useSurfaceDeductionEditor } from "@/components/takeoff/review/useSurfaceDeductionEditor";
import { RoomOutlineDraftPath, RoomOutlineHandles } from "@/components/takeoff/review/RoomOutlineLayer";
import { RoomOutlinePanel } from "@/components/takeoff/review/RoomOutlinePanel";
import { useRoomOutlineEditor } from "@/components/takeoff/review/useRoomOutlineEditor";
import { useRoomOutlineTools } from "@/components/takeoff/review/useRoomOutlineTools";
import { captureLabels, TakeoffScaleCheck, type ScaleCapture } from "@/components/takeoff/review/TakeoffScaleCheck";
import { usePdfPage, type PdfPageFailure, type PdfPageSource } from "@/components/takeoff/review/usePdfPage";
import { Badge } from "@/components/ui/badge";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { sameWorkspaceArea, Workspace, workspaceContent, WorkspaceFreeArea, workspaceFreeArea, WorkspaceNote, WorkspacePanel,
  watchWorkspaceFreeArea, type WorkspaceArea, type WorkspaceEndResize } from "@/components/workspace";
import { pagePosition, usePageStatus } from "@/components/shell/page-status";
import { ATELIER_NO_LOCATION } from "@/lib/takeoff/atelier-proof";
import { screenPointToVisible } from "@/lib/takeoff/pdf-page-geometry";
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
import { ATELIER_PANEL_NAMES, type AtelierPanelName, type AtelierPanels } from "../atelier/atelier-layout";
import { useTakeoffToolView } from "../takeoff-tool-view";
import { AtelierInspector, atelierPanelProps, AtelierPlanToolbar, focusAtelierTool, unverifiedScaleWarning, VectorNetworkToggles,
  type WorkshopPanel, type WorkshopPanelNames } from "./AtelierVectorParts";
import { broughtView, fitScale, fittedOrigin, FITTED, type TakeoffVectorViews, type View, viewIn, withView, zoomed } from "./AtelierVectorViews";
import { PlanBroughtOutline } from "../item-detail/PlanBroughtOutline";
import { animatePlanMove, currentPlacement, type PlanPlacement } from "../item-detail/planMotion";
import { PLAN_BRING, unionBoxes, vectorGeometryBox, type PlanBox } from "@/lib/takeoff/plan-bring";

export type { TakeoffVectorViews } from "./AtelierVectorViews";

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
/**
 * The metering workshop around the viewer: it lays the plan on the canvas of a Workspace frame, under the workshop's
 * own top row (`top`: the sheets of the post, `topEnd`: the affaire and its actions), with its notes (`notice`), the
 * posts it shows, and the post's panel (`poste`, with its `posteFooter`). The panels' state is the workshop's (it lives
 * across the posts and sheets the viewer is mounted again for). Two hosts lay it out: the atelier (its « Postes » and
 * « Poste », the defaults) and the targeted review, which names its panels (`names`), adds its own under the posts
 * (`startPanels`), says the note of a line without geometry in its words (`noLocation`; `null` while it has no line
 * chosen) and keeps a resizable end column (`endResize`).
 */
type Workshop = {
  root: RefObject<HTMLElement | null>;
  postLabel: string;
  answerRevision?: string;
  visitId?: number | undefined;
  posts: ReactNode;
  poste?: ReactNode;
  posteFooter?: ReactNode;
  panels: AtelierPanels;
  top?: ReactNode;
  topEnd?: ReactNode;
  notice?: ReactNode;
  vectorViews?: TakeoffVectorViews;
  setVectorViews?: Dispatch<SetStateAction<TakeoffVectorViews>>;
  blocksNavigation?: RefObject<(() => boolean) | null>;
  names?: WorkshopPanelNames;
  startPanels?: readonly WorkshopPanel[];
  noLocation?: string | null;
  endResize?: WorkspaceEndResize;
};
type PlanDrag = { x: number; y: number; pointerId: number; moved: boolean; itemId?: string };

const NO_SURFACE_LABELS: readonly { id: string; designation: string; is_excluded?: boolean }[] = [];
type SurfaceSelection = { pageId: string; itemId: string | null; zoneId: string | null };
type SurfaceLocation = { pageId: string; outline: SurfacePoint[] };
type FrameSize = { width: number; height: number };

const EMPTY_FRAME: FrameSize = { width: 0, height: 0 };
const EMPTY_AREA: WorkspaceArea = { x: 0, y: 0, width: 0, height: 0 };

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
/** What the viewer draws of a geometry, so a bring aims at it: a network's centreline, a room's outline (as `missingLocation`). */
function drawnGeometry(geometry: VectorPage["items"][number]["geometry"]) {
  return geometry.kind === "surface" ? (geometry.polygon_m?.length ?? 0) >= 6
    : geometry.kind === "network" && geometry.segments_m.some(([x0, y0, x1, y1]) => x0 !== x1 || y0 !== y1);
}

export function TakeoffVectorViewer({ jobId, planSetId, focusItemIds, focusRevision = 0, sourcePage, sourceName, sourcePlanFileId, renderSourcePdf, proofSelection, workshop, fill = false, attestedPlan: attestedByScreen = false,
  editDeductions = false, readOnly = false, initialSurfaceId = null, surfaceReportTarget, reviewQuery = "", surfaceLabels = NO_SURFACE_LABELS, onLocateSurface,
  onCalibrationSaved, onRoomOutlineSaved, calibrationDisabled = false }: {
  jobId: string; planSetId: string | null; focusItemIds?: readonly string[]; fill?: boolean; attestedPlan?: boolean;
  workshop?: Workshop; sourcePage?: number; sourceName?: string; sourcePlanFileId?: string;
  renderSourcePdf?: (reason: "missing" | "unavailable") => ReactNode;
  proofSelection?: { id: string | null; select: (id: string) => void };
  editDeductions?: boolean;
  readOnly?: boolean;
  initialSurfaceId?: string | null;
  surfaceReportTarget?: { surfaceId: string; answerId: string; contributionId: string };
  reviewQuery?: string;
  surfaceLabels?: typeof NO_SURFACE_LABELS;
  onLocateSurface?: (itemId: string) => void;
  focusRevision?: number;
  onCalibrationSaved?: () => Promise<void>;
  onRoomOutlineSaved?: (itemId: string) => void | Promise<void>;
  calibrationDisabled?: boolean;
}) {
  const { text: uiText } = useUiLanguage();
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
  const canvas = useRef<HTMLCanvasElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<PlanDrag | null>(null);
  /** A programmatic move under way, and when the member last moved the view themselves (a later bring then waits). */
  const moving = useRef<Animation | null>(null);
  const userMovedAt = useRef(0);
  const [panMode, setPanMode] = useState(false);
  const [pickedItemId, setPickedItemId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const pickedControl = useRef<SVGElement | null>(null);
  const inspectorClose = useRef<HTMLButtonElement>(null);
  const returnToTraceControl = useRef(false);
  const [captureDraft, setCaptureDraft] = useState<(ScaleCapture & { pageId: string }) | null>(null);
  const [keyboardPoint, setKeyboardPoint] = useState<Point | null>(null);
  const [selection, setSelection] = useState<SurfaceSelection | null>(null);
  const [location, setLocation] = useState<SurfaceLocation | null>(null);
  // In the workshop, a focus the member asked for (a post, a sheet, a point of an analysis, a line of the targeted review)
  // is brought into view on its page, unless the member comes back to a view they already had of it.
  const [aimed, setAimed] = useState<{ pageId: string; focusKey: string } | null>(null);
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
      if (workshop && target && focusKey && (focusRequested || views.get(target.id)?.broughtFor !== focusKey)) {
        setAimed({ pageId: target.id, focusKey });
      }
      if (target && fromItemDetail && target.items.some((item) => item.takeoff_item_id === fromItemDetail)) {
        setSelection({ pageId: target.id, itemId: fromItemDetail, zoneId: null });
      }
    }
  }
  const focus = useMemo(() => new Set(focusKey === "" ? [] : focusKey.split(",")), [focusKey]);

  const page = reading?.pages.find((entry) => entry.id === pageId) ?? null;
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
  const [savedRoomLabels, setSavedRoomLabels] = useState<ReadonlyMap<string, string>>(() => new Map());
  const measured = useMemo(() => {
    const labels = new Map(surfaceLabels.map((line) => [line.id, line.designation]));
    for (const [id, label] of savedRoomLabels) labels.set(id, label);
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
        return [{ pageId: sheet.id, itemId, title: labels.get(itemId) ?? item.dxf_label ?? "Surface mesurée",
          sheetLabel: usable ? sheetLabel : `${sheetLabel} · Échelle à revoir, bilan antérieur`,
          scaleUsable: usable, gross: report?.gross_m2 ?? item.geometry.area_m2, report }];
      });
    });
  }, [newReports, reading, savedRoomLabels, surfaceLabels]);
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
  const existingRoomSurfaces = useMemo(() => surfaces.flatMap((item) => {
    if (!item.geometry.area_m2 || !item.geometry.polygon_m) return [];
    const label = savedRoomLabels.get(item.takeoff_item_id)
      ?? surfaceLabels.find((line) => line.id === item.takeoff_item_id)?.designation
      ?? item.dxf_label
      ?? "Surface mesurée";
    return [{ itemId: item.takeoff_item_id, designation: label, geometry: item.geometry }];
  }), [savedRoomLabels, surfaceLabels, surfaces]);
  const roomEditor = useRoomOutlineEditor(jobId, pageId, (saved) => {
    setSavedRoomLabels((current) => new Map(current).set(saved.itemId, saved.designation));
    setReading((current) => current && {
      ...current,
      pages: current.pages.map((entry) => entry.id !== saved.pageId || entry.items.some((item) => item.takeoff_item_id === saved.itemId)
        ? entry
        : {
            ...entry,
            items: [
              ...entry.items,
              {
                takeoff_item_id: saved.itemId,
                geometry: saved.geometry,
                dxf_label: saved.designation,
                can_deduct_surface: true as const,
                surface_scale_usable: true,
              },
            ],
          }),
    });
    setSelection({ pageId: saved.pageId, itemId: saved.itemId, zoneId: null });
    setReadRevision((value) => value + 1);
    void Promise.resolve(onRoomOutlineSaved?.(saved.itemId)).catch(() => {
      // The saved room is already reflected in the viewer; keep the session usable if the parent refresh fails.
    });
  }, existingRoomSurfaces);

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

  const [frameMetrics, setFrameMetrics] = useState({ size: EMPTY_FRAME, fitArea: EMPTY_AREA });
  const contextual = Boolean(workshop);
  // In the workshop the plan lies on the whole canvas, under the floating panels: it is fitted in the part no panel
  // covers (the free area), and stays where it is when a panel opens or closes. Elsewhere it fits its frame's width.
  const measureFrame = useCallback((element: HTMLDivElement, fitToFrame = false) => {
    const width = element.clientWidth;
    const height = contextual ? element.clientHeight : 0;
    if (!width || (contextual && !height)) return;
    const expanded = contextual && document.fullscreenElement?.contains(element);
    const area = contextual ? workspaceFreeArea(element) : { x: 0, y: 0, width, height };
    if (!area.width || (contextual && !area.height)) return;
    setFrameMetrics(current => {
      const size = current.size.width === width && current.size.height === height ? current.size : { width, height };
      // Fullscreen reveals more of the current view. An explicit fit or a first reading uses the actual free area.
      const fitArea = expanded && !fitToFrame && current.fitArea.width ? current.fitArea
        : sameWorkspaceArea(current.fitArea, area) ? current.fitArea : area;
      return size === current.size && fitArea === current.fitArea ? current : { size, fitArea };
    });
  }, [contextual]);
  // A free area that changes while the plan is held (a note arriving under 64rem, a tablet turned) waits for the
  // pointer to let go: the view is rebased then, never under the pointer, whose drag started in the area it had.
  const heldMeasure = useRef(false);
  const releaseDrag = useCallback(() => {
    drag.current = null;
    if (!heldMeasure.current || !frame.current) return;
    heldMeasure.current = false;
    measureFrame(frame.current);
  }, [measureFrame]);
  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => {
      if (contextual && drag.current) heldMeasure.current = true;
      else measureFrame(element);
    };
    measure();
    // In the workshop the free area also changes without the frame resizing: the end column dragged, or taking its
    // width once the workspace has turned wide (a tablet turned to landscape).
    // Outside a workshop there is no slot to watch: the frame alone.
    const stop = watchWorkspaceFreeArea(element, measure);
    window.addEventListener("resize", measure);
    if (contextual) document.addEventListener("fullscreenchange", measure);
    return () => {
      stop();
      window.removeEventListener("resize", measure);
      if (contextual) document.removeEventListener("fullscreenchange", measure);
    };
  }, [contextual, measureFrame, reading]);
  const { fitArea } = frameMetrics;
  const { width: frameWidth } = fitArea;
  const base = useMemo(() => (page ? { width: page.reading.size_pt[0], height: page.reading.size_pt[1] } : null), [page]);
  const fit = base && frameWidth > 0 ? fitScale(base, fitArea, contextual) : 0.25;
  const origin = contextual && base ? fittedOrigin(base, fitArea, fit, true) : { x: 0, y: 0 };
  // Read while rendering, so a page change draws the next page at its own view at once, never at the previous page's.
  // In the workshop, in the free area shown now: a page zoomed or moved keeps its scale when a panel folds or opens,
  // the end column is resized or « Plan seul » is chosen, and a fitted page is fitted again (AtelierVectorViews.ts).
  const rebase = useCallback((view: View) => (contextual ? viewIn(view, base, fitArea) : view), [base, contextual, fitArea]);
  const { zoom, offset } = rebase((pageId === null ? undefined : views.get(pageId)) ?? FITTED);
  /** The member's own change of the view (a drag, the zoom, « Ajuster »): a move under way ends where it goes. */
  const changeView = (change: (view: View) => View) => {
    moving.current?.cancel();
    userMovedAt.current = performance.now();
    if (pageId !== null) setViews((current) => withView(current, pageId, (view) => change(rebase(view))));
  };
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
  const roomDrawMode = roomEditor.draft?.mode === "find" || roomEditor.draft?.mode === "trace";
  const drawMode = editor.draft?.mode === "find" || editor.draft?.mode === "trace" || roomDrawMode;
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
    setViews((current) => withView(current, location.pageId, (stored) => {
      const view = rebase(stored);
      const ratio = fit * view.zoom / pointsToMetres(1, geometryDenominator);
      return { ...view, offset: { x: clientWidth / 2 - center[0] * ratio - origin.x, y: clientHeight / 2 - center[1] * ratio - origin.y } };
    }));
    setLocation(null);
  }, [location, pageId, base, geometryDenominator, frameWidth, fit, origin.x, origin.y, rebase, setViews]);

  // Ctrl/⌘ + wheel (and trackpad pinch) zooms the plan shown, without zooming the page: a non-passive listener.
  useEffect(() => {
    const element = frame.current;
    if (!element || pageId === null) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      moving.current?.cancel();
      userMovedAt.current = performance.now();
      if (contextual) releaseDrag();
      setViews((current) => withView(current, pageId, (view) => zoomed(rebase(view), event.deltaY < 0 ? 1.15 : 1 / 1.15)));
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [contextual, reading, pageId, rebase, releaseDrag, setViews]);

  const capture = captureDraft?.pageId === pageId ? captureDraft : null;
  const trace = usePipeTrace(jobId, reading?.job_id === jobId ? page : null, hidden);
  const selectionMode = contextual && !panMode && !trace.active && !capture && !editor.draft && !editor.pending && !roomEditor.draft && !roomEditor.pending;
  const blocksNavigation = workshop?.blocksNavigation;
  useLayoutEffect(() => {
    if (!blocksNavigation) return;
    blocksNavigation.current = () => trace.active || !!capture || !!editor.draft || editor.pending || !!roomEditor.draft || roomEditor.pending || drag.current !== null;
    return () => { blocksNavigation.current = null; };
  }, [blocksNavigation, trace.active, capture, editor.draft, editor.pending, roomEditor.draft, roomEditor.pending]);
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

  // What is brought into view moves there in one short motion, and is outlined for a moment (plan-bring.ts).
  const sheet = useRef<HTMLDivElement>(null);
  const motion = useRef<PlanPlacement | null>(null);
  const [outlined, setOutlined] = useState<{ pageId: string; box: PlanBox; serial: number } | null>(null);
  // Declared before the effects that bring: in the commit after a bring, the page is laid out where it goes and moves
  // there from where it was; a bring's own commit (its layout not changed yet) leaves the move for the next one.
  useLayoutEffect(() => {
    const from = motion.current;
    if (!from) return;
    motion.current = null;
    moving.current?.cancel();
    moving.current = animatePlanMove(sheet.current, from, { x: pageOffset.x, y: pageOffset.y, scale });
  });
  const bringInto = useCallback((target: VectorPage, box: PlanBox | null, broughtFor: string) => {
    if (!box || !base || !(fitArea.width > 0) || !(fitArea.height > 0)) return;
    motion.current = (moving.current?.playState === "running" ? currentPlacement(sheet.current, scale) : null)
      ?? { x: pageOffset.x, y: pageOffset.y, scale };
    setViews((current) => withView(current, target.id, () => broughtView({ box, base, fit, area: fitArea, broughtFor })));
    setOutlined((value) => ({ pageId: target.id, box, serial: (value?.serial ?? 0) + 1 }));
  }, [base, fit, fitArea, pageOffset.x, pageOffset.y, scale, setViews]);
  useLayoutEffect(() => {
    if (!aimed || !page || aimed.pageId !== page.id || !base || !(fitArea.width > 0) || !(fitArea.height > 0)) return;
    setAimed(null);
    // Only what the viewer draws is brought to (a network's centreline, a room's outline), as `missingLocation` reads it.
    bringInto(page, unionBoxes(page.items.filter((item) => focus.has(item.takeoff_item_id) && drawnGeometry(item.geometry))
      .map((item) => vectorGeometryBox(item.geometry, page.reading))), aimed.focusKey);
  }, [aimed, page, base, fitArea.width, fitArea.height, bringInto, focus]);
  // A validated pipe trace the member chooses among the sheet's proofs is brought into view too (one named by the address,
  // a visit come back to, keeps the view).
  const receiptChosen = useRef<{ id: string; at: number } | null>(null);
  useLayoutEffect(() => {
    const id = visibleProof?.id ?? null;
    // Chosen by the member and not moved past since (its path is read and checked first, which takes a while).
    if (!id || id !== receiptChosen.current?.id || userMovedAt.current > receiptChosen.current.at || !workshop || !page || !base || !(fitArea.width > 0) || !confirmedPath || !visibleProof) return;
    receiptChosen.current = null;
    const perPoint = pointsToMetres(1, visibleProof.scale.denominator);
    const [width, height] = page.reading.size_pt;
    bringInto(page, unionBoxes(confirmedPath.map(({ segment_m: [x0, y0, x1, y1] }) => ({ x0: Math.min(x0, x1) / perPoint / width,
      y0: Math.min(y0, y1) / perPoint / height, x1: Math.max(x0, x1) / perPoint / width, y1: Math.max(y0, y1) / perPoint / height }))),
    `parcours:${id}`);
  });
  useEffect(() => {
    if (!outlined) return;
    const timer = window.setTimeout(() => setOutlined((value) => (value === outlined ? null : value)), PLAN_BRING.outlineMs);
    return () => window.clearTimeout(timer);
  }, [outlined]);
  const metres = (length: number) => length.toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " m";
  const traceAvailable = !capture && !editor.draft && !editor.pending && !roomEditor.draft && !roomEditor.pending && !planWarning && plan.painted && !!plan.contentHash;
  const tracing = trace.active && traceAvailable && !trace.pending;
  const surfaceToolReady = editDeductions && !trace.active && !capture && selectedSurface?.scaleUsable === true && page?.surface_sheet?.retained === true && page.surface_sheet.can_edit && !planWarning && plan.painted;
  const canEditSurface = surfaceToolReady && !roomEditor.draft && !roomEditor.pending;
  const roomSheetEditable = !readOnly && page?.surface_sheet?.retained === true && page.surface_sheet.can_edit
    && page.surface_sheet.scale_usable && Boolean(geometryDenominator);
  const canProposeRoom = roomSheetEditable && !trace.active && !capture && !editor.draft && !editor.pending
    && Boolean(base) && !planWarning && plan.painted;
  useSurfaceProposalTools(surfaceToolReady && page && selectedSurface && page.surface_sheet ? {
    id: selectedSurface.itemId, pageId: page.id, sourcePage: page.source_page, name: page.surface_sheet.name,
    revision: page.surface_sheet.index, gross: selectedSurface.gross, net: selectedSurface.report?.net_m2 ?? selectedSurface.gross,
    propose: (point, reason, signal) => roomEditor.draft || roomEditor.pending
      ? Promise.resolve({ erreur: "Terminez le contour de pièce déjà en cours dans le lecteur." })
      : editor.proposeFromTool(point, reason, signal),
  } : null);
  const roomSheetSurfaces = useMemo(() => surfaces.flatMap((item) => {
    const area = item.geometry.area_m2;
    if (!area) return [];
    const polygon = item.geometry.polygon_m;
    let bounds: readonly [number, number, number, number] | null = null;
    if (polygon && polygon.length >= 6) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i + 1 < polygon.length; i += 2) {
        const x = polygon[i]!, y = polygon[i + 1]!;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      const round = (v: number) => Math.round(v * 100) / 100;
      bounds = [round(minX), round(minY), round(maxX), round(maxY)];
    }
    const label = savedRoomLabels.get(item.takeoff_item_id)
      ?? surfaceLabels.find((line) => line.id === item.takeoff_item_id)?.designation
      ?? item.dxf_label
      ?? "Surface mesurée";
    return [{ id: item.takeoff_item_id, designation: label, surface_m2: area, bounds_m: bounds }];
  }), [savedRoomLabels, surfaceLabels, surfaces]);
  useRoomOutlineTools(roomSheetEditable && page && page.surface_sheet && geometryDenominator && base && !planWarning ? {
    jobId,
    pageId: page.id,
    sourcePage: page.source_page,
    name: page.surface_sheet.name,
    revision: page.surface_sheet.index,
    widthM: Math.round(pointsToMetres(base.width, geometryDenominator) * 1000) / 1000,
    heightM: Math.round(pointsToMetres(base.height, geometryDenominator) * 1000) / 1000,
    scaleLabel: `1/${formatDenominator(geometryDenominator)}`,
    surfaces: roomSheetSurfaces,
    hasDraft: roomEditor.draft !== null,
    propose: async (input, signal) => {
      if (trace.active || capture || editor.draft || editor.pending) {
        return { erreur: "Terminez l’action déjà en cours dans le lecteur avant de proposer une pièce." };
      }
      if (!plan.painted) {
        return { erreur: "Attendez la fin du rendu du plan avant de proposer une pièce." };
      }
      const result = await roomEditor.proposeFromTool(input, signal);
      if (!("erreur" in result)) workshop?.panels.set("settings", true);
      return result;
    },
    applyAssistantProposal: (workflow) => {
      if (trace.active || capture || editor.draft || editor.pending) return false;
      const accepted = roomEditor.applyAssistantProposal(workflow);
      if (accepted) workshop?.panels.set("settings", true);
      return accepted;
    },
  } : null);

  useLayoutEffect(() => {
    if (inspectorOpen) inspectorClose.current?.focus({ preventScroll: true });
  }, [inspectorOpen, pickedItemId]);

  const workshopRoot = workshop?.root;
  useLayoutEffect(() => {
    if (trace.active || !returnToTraceControl.current) return;
    returnToTraceControl.current = false;
    focusAtelierTool(workshopRoot?.current ?? null, "trace");
  }, [trace.active, workshopRoot]);

  const readingStatus = error && !reading ? <p role="alert" className="text-sm text-danger">{error}</p>
    : !reading ? <p role="status" className="text-sm text-muted-foreground"><LoaderCircle className="mr-2 inline size-4 animate-spin" />Lecture vectorielle…</p>
    : sourcePage !== undefined && !page ? <p role="status">Lecture vectorielle indisponible sur la page {sourcePage}.</p>
    : null;
  const sourcePdf = sourcePage === undefined ? null
    : error && !reading ? renderSourcePdf?.("unavailable")
    : reading && !page ? renderSourcePdf?.("missing")
    : null;
  const planShown = Boolean(reading && !readingStatus && !sourcePdf);
  const wholePageContradiction = activeCalibrationChecks(calibration?.checks).some(check => check.zone === null && !check.comparison.consistent);
  const scaleStatus = wholePageContradiction ? "unverified" : pageScale?.status ?? "unverified";
  // The shell's status bar says the plan shown in the workshop: its file, its page in it, a scale the reading stands
  // behind (as the lab's); nothing while no plan is shown.
  const trustedScale = geometryDenominator && (scaleStatus === "verified" || scaleStatus === "format" || scaleStatus === "calibrated")
    ? `1/${formatDenominator(geometryDenominator)}` : null;
  usePageStatus(workshop && planShown && page ? { sheet: page.source_file_name ?? sourceName ?? "Plan",
    page: pagePosition(page.source_page, plan.pageCount), scale: trustedScale } : null);
  if (!workshop && (!reading || readingStatus || reading.pages.length === 0)) return sourcePdf ?? readingStatus;

  // Page metres back to sheet points, then to screen pixels.
  const pixelsPerMetre = geometryDenominator ? scale / pointsToMetres(1, geometryDenominator) : 0;
  const toScreen = (metres: number) => metres * pixelsPerMetre;
  // Said of the host's subject (the post of the atelier, the line chosen in the review) when it has nothing to draw here.
  const missingLocation = workshop && page && workshop.noLocation !== null && !page.items.some(({ takeoff_item_id, geometry }) => {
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
    if (selectionMode && pickedControl.current?.isConnected) pickedControl.current.focus({ preventScroll: true });
    else focusAtelierTool(workshop?.root.current ?? null, "select");
  };
  const startTrace = () => {
    trace.start();
    setKeyboardPoint(null);
    setInspectorOpen(false);
    // The trace's panel lives in the settings: they open with it, and stay open on its receipt once it is validated.
    workshop?.panels.set("settings", true);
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
      releaseDrag();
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
    releaseDrag();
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
  const decisions = page?.reading.decisions ?? null;
  const decisionCalls = decisions ? decisions.calls.batch + decisions.calls.dedicated : 0;
  const reviewCount = page?.reading.to_review ?? 0;

  const canStartTrace = Boolean(trace.sheet?.retained && trace.sheet.scale_usable && trace.sheet.can_validate);
  const shownItems = (page?.items ?? []).filter((item) => !hidden.has(toggleOf(item))).length;
  const toggles = (atelier: boolean) => <VectorNetworkToggles networks={networks} surfaces={surfaces.length}
    surfaceArea={surfaces.reduce((total, item) => total + (item.geometry.area_m2 ?? 0), 0)} sources={sources} hidden={hidden}
    disabled={trace.active} toggle={toggle} surfacesName={SURFACES} surfaceColor={SURFACE_COLOR} atelier={atelier} />;
  // The workshop chooses the page in its toolbar and says the scale in a note over the plan.
  const scaleWarning = scaleStatus === "unverified" ? unverifiedScaleWarning(Boolean(calibration), pageScale?.reason) : null;
  const pageIndex = reading?.pages.findIndex((entry) => entry.id === pageId) ?? -1;
  const settings = reading && <>
    {page && <MeasuredPlanTools key={"tools-"+page.id} page={page} jobId={jobId} readOnly={readOnly}/>}
    {page && <MetreDxfDownload key={"dxf-"+page.id} label="Exporter le métré de la feuille (DXF)" prepare={async () => {
      const body = await readJson(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages`);
      const fresh = takeoffVectorReadingResponseSchema.parse(body.data).pages.find(entry => entry.id === page.id);
      if (!fresh) throw new Error("Cette lecture a changé. Rouvrez la feuille retenue.");
      return [fresh];
    }} />}
    {!workshop && <>
      <label className="text-xs font-medium text-muted-foreground" htmlFor={`vector-page-${jobId}`}>Page lue</label>
      <NativeSelect id={`vector-page-${jobId}`} size="sm" disabled={sourcePage !== undefined} value={pageId ?? ""} onChange={(event) => setPageId(event.target.value)}>
        {reading.pages.map((entry) => (
          <option key={entry.id} value={entry.id}>{entry.source_file_name ?? "Plan"} · page {entry.source_page}</option>
        ))}
      </NativeSelect>
    </>}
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
    {page?.surface_sheet && <RoomOutlinePanel key={"room-" + page.id} canEdit={roomSheetEditable}
      disabled={!canProposeRoom} editor={roomEditor}
      reload={() => {
        roomEditor.clear();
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
    {!workshop && scaleWarning ? <p className="text-xs text-warning">{scaleWarning}</p> : null}
    {proofSelection && selectableReceipts.length > 0 && !trace.active && <label className="grid gap-1 text-xs font-medium">
      {focus.size ? "Preuve du poste sur le plan" : "Parcours validés de la feuille"}
      <NativeSelect size="sm" value={selectedReceipt?.id ?? ""} onChange={event => {
        receiptChosen.current = event.target.value ? { id: event.target.value, at: performance.now() } : null;
        proofSelection.select(event.target.value);
      }}>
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
        || roomEditor.draft !== null || roomEditor.pending || !plan.contentHash || !plan.painted}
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
  </>;
  const report = measured.length > 0 && <SurfaceDeductionsReport surfaces={measured} zoneHref={zoneHref} container={workshop?.root} locate={(surface, zone) => {
    editor.clear();
    roomEditor.clear();
    setCapture(null);
    trace.cancel();
    locateZone(surface, zone);
    onLocateSurface?.(surface.itemId);
  }} />;
  const proofStatus = visibleProof && <>
    <strong className="inline-flex items-center gap-1">
      <svg width="26" height="10" aria-hidden="true">
        <path d="M3 5H23" stroke="var(--color-foreground)" strokeWidth="7" strokeLinecap="round" />
        <path d="M3 5H23" stroke="var(--color-surface)" strokeWidth="2" strokeDasharray="5 7" />
      </svg>Parcours validé · {metres(visibleProof.length_m)}
    </strong>
    <span>Réseau {visibleProof.network} détecté · {metres(networks.find(entry => entry.name === visibleProof.network)?.length ?? 0)}</span>
  </>;
  const unlocatedProof = proofSelection && !trace.active && ((proofSelection.id && !selectedReceipt && trace.receipts.length > 0)
    || (selectedReceipt && pdfHash !== undefined && !confirmedPath))
    ? (trace.more && !selectedReceipt ? "Chargez les parcours précédents pour retrouver cette preuve." : "Cette preuve ne peut pas être située sur la feuille affichée.")
    : null;
  const planFrame = (
    <div ref={frame} data-workshop-frame={contextual || undefined} tabIndex={capture || tracing ? 0 : -1} role={capture || tracing ? "group" : undefined}
      aria-label={tracing ? "Pointage de la conduite sur le plan" : capture ? "Pointage de la cote sur le plan" : undefined}
      className={`relative ${fill ? "min-h-0 flex-1" : "h-[32rem]"} ${pointing || tracing || drawMode ? "cursor-crosshair" : selectionMode ? "cursor-default" : "cursor-grab"} overflow-hidden rounded-control border border-border-subtle bg-surface-subtle`}
      onKeyDown={onPointKey} onPointerDownCapture={() => moving.current?.cancel()} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerLeave={releaseDrag} onPointerCancel={releaseDrag}
      onClick={(event) => {
        if (!drawMode) return;
        const point = pointAt(event);
        if (!point) return;
        if (roomDrawMode && canProposeRoom) void roomEditor.place(clampToPage(point));
        else if (!roomDrawMode && canEditSurface) void editor.place(clampToPage(point));
      }}>
      {/* Where the plan is fitted: the part of the canvas the floating panels leave free. */}
      {contextual && <span data-workshop-fit-area aria-hidden="true" className={styles.fitArea}
        style={{ left: fitArea.x, top: fitArea.y, width: fitArea.width, height: fitArea.height }} />}
      <div ref={sheet} data-workshop-sheet={contextual || undefined} className="absolute left-0 top-0" style={{ transform: `translate(${pageOffset.x}px, ${pageOffset.y}px)` }}>
        {outlined && outlined.pageId === pageId && base ? <PlanBroughtOutline key={outlined.serial} box={outlined.box}
          page={{ width: base.width * scale, height: base.height * scale }} /> : null}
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
            <RoomOutlineDraftPath editor={roomEditor} toScreen={toScreen} />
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
        {page && <RoomOutlineHandles key={"room-handles-" + page.id} editor={roomEditor}
          toScreen={toScreen} pointAt={pointAt} clampToPage={clampToPage} />}
      </div>
    </div>
  );

  if (!workshop) return (
    <section aria-label="Lecture vectorielle du plan" onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || !trace.active || trace.pending) return;
      event.stopPropagation();
      cancelTrace();
    }} className={fill
      ? "grid h-full min-h-0 grid-cols-[16rem_1fr] gap-4 bg-surface p-4 max-xl:h-96 max-sm:grid-cols-1 max-sm:grid-rows-[8rem_minmax(0,1fr)]"
      : "grid gap-4 rounded-control border border-border bg-surface p-4 lg:grid-cols-[18rem_1fr]"}>
      {sourcePdf ?? <>
        <div className={fill ? "flex min-h-0 min-w-0 flex-col gap-4 overflow-y-auto" : "flex min-w-0 flex-col gap-4"}>
          {settings}
          {toggles(false)}
          <p className="text-xs text-muted-foreground" aria-live="polite">{shownItems} / {page?.items.length ?? 0} éléments affichés</p>
        </div>
        <div className={fill ? "flex min-h-0 min-w-0 flex-col gap-2" : "flex min-w-0 flex-col gap-2"}>
          <div className="flex flex-wrap items-center gap-1" role="toolbar" aria-label="Zoom du plan">
            <Button size="icon-sm" variant="outline" aria-label="Zoom arrière" onClick={() => changeView((view) => zoomed(view, 1 / 1.25))}><Minus className="size-4" /></Button>
            <Button size="sm" variant="outline" onClick={() => changeView((view) => ({ ...view, zoom: 1 }))}>100 %</Button>
            <Button size="icon-sm" variant="outline" aria-label="Zoom avant" onClick={() => changeView((view) => zoomed(view, 1.25))}><Plus className="size-4" /></Button>
            <Button size="sm" variant="ghost" onClick={() => changeView(() => FITTED)}><Maximize2 className="mr-1 size-4" />Ajuster</Button>
            {report}
            {proofStatus && <p className="ml-2 flex flex-wrap items-center gap-2 text-sm" role="status">{proofStatus}</p>}
            {unlocatedProof && <p role="status" className="ml-2 text-sm">{unlocatedProof}</p>}
            {rendering ? <LoaderCircle aria-label="Rendu du plan" className="ml-2 size-4 animate-spin text-muted-foreground" /> : null}
          </div>
          {planFrame}
          {planWarning || error ? <p className="text-xs text-warning">{planWarning || error}</p> : null}
        </div>
      </>}
    </section>
  );

  // The workshop: the plan on the canvas, its posts (then the host's own panels) and settings in the start column, the
  // post and the picked element in the end column, the tools and the page under the plan. Escape cancels a trace, else
  // folds the panel it is pressed in, else closes the inspector; while the page is fullscreen the browser takes it to
  // leave fullscreen.
  const { panels, names } = workshop;
  const panelProps = (name: AtelierPanelName) => atelierPanelProps(name, panels, trace.active);
  const titles = {
    posts: names?.posts?.title ?? uiText("Postes"), poste: names?.poste?.title ?? uiText("Poste"),
    networks: uiText("Réseaux"), settings: uiText("Réglages et preuves"),
  };
  const hostPanels = workshop.startPanels ?? [];
  const pages = reading?.pages ?? [];
  const pageControl = !page ? null : sourcePage !== undefined ? { position: `Page ${page.source_page}`, fixed: "page de la feuille" }
    // The sheet's own page number, then its rank among the pages read: reading pages 2 and 7, « Page 7 · 2 / 2 pages lues ».
    : pages.length > 1 ? { position: `Page ${page.source_page} · ${pageIndex + 1} / ${pages.length} pages lues`,
      previous: pageIndex > 0 ? () => setPageId(pages[pageIndex - 1].id) : undefined,
      next: pageIndex < pages.length - 1 ? () => setPageId(pages[pageIndex + 1].id) : undefined,
      // The reading opens the list of the pages read, each with its file, worded as main's « Page lue ».
      choice: { value: page.id, choose: setPageId,
        options: pages.map((entry) => ({ value: entry.id, label: `${entry.source_file_name ?? "Plan"} · page ${entry.source_page}` })) } }
    : null;
  return (
    <section data-workshop-viewer aria-label="Lecture vectorielle du plan" className={styles.viewer} onKeyDown={(event) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.fullscreenElement) return;
      const target = event.target instanceof Element ? event.target : null;
      const section = target?.closest<HTMLElement>("[data-workspace-panel]");
      const panelKey = section?.dataset.workspacePanel;
      const name = ATELIER_PANEL_NAMES.find((key) => key === panelKey);
      const hostPanel = hostPanels.find((entry) => entry.panelKey === panelKey);
      if (trace.active && !trace.pending) {
        event.stopPropagation();
        cancelTrace();
      } else if (section && ((name && panels.open[name]) || (hostPanel && section.querySelector("h2 [aria-expanded=true]")))) {
        event.stopPropagation();
        if (name) panels.set(name, false);
        else hostPanel?.control.set(false);
        section.querySelector<HTMLElement>("h2 button")?.focus({ preventScroll: true });
      } else if (inspectorOpen && pickedItem) {
        event.stopPropagation();
        closeInspector();
      }
    }}>
      <Workspace canvasLabel="Plan" top={workshop.top} topEnd={workshop.topEnd} endResize={workshop.endResize}
        notice={<>
          {workshop.notice}
          {readingStatus && <WorkspaceNote tone={error && !reading ? "danger" : "neutral"}>{readingStatus}</WorkspaceNote>}
          {planShown && missingLocation && <WorkspaceNote role="status">{workshop.noLocation ?? ATELIER_NO_LOCATION}</WorkspaceNote>}
          {planShown && scaleWarning && <WorkspaceNote tone="warning">{scaleWarning}</WorkspaceNote>}
          {planShown && proofStatus && <WorkspaceNote role="status">{proofStatus}</WorkspaceNote>}
          {planShown && unlocatedProof && <WorkspaceNote role="status">{unlocatedProof}</WorkspaceNote>}
          {planShown && (planWarning || error) && <WorkspaceNote tone="warning">{planWarning || error}</WorkspaceNote>}
        </>}
        canvas={sourcePdf ? <WorkspaceFreeArea className={styles.document}>{sourcePdf}</WorkspaceFreeArea>
          : planShown ? <div data-workshop-plan className={styles.plan}>{planFrame}</div> : null}
        start={<>
          <WorkspacePanel title={titles.posts} count={names?.posts?.count} landmark={names?.posts?.landmark} {...panelProps("posts")}>
            {workshop.posts}
          </WorkspacePanel>
          {hostPanels.map((entry) => <WorkspacePanel key={entry.panelKey} panelKey={entry.panelKey} title={entry.title} count={entry.count}
            control={entry.control}>{entry.children}</WorkspacePanel>)}
          {planShown && <WorkspacePanel title={titles.networks} {...panelProps("networks")}
            count={<span aria-live="polite">{shownItems} / {page?.items.length ?? 0} éléments affichés</span>}>
            <div className={workspaceContent.body}>{toggles(true)}</div>
          </WorkspacePanel>}
          {planShown && <WorkspacePanel title={titles.settings} {...panelProps("settings")}>
            <div id="atelier-outils" data-workshop-tools data-tracing={trace.active || undefined} className={`${workspaceContent.body} ${styles.tools}`}>
              {settings}
            </div>
          </WorkspacePanel>}
        </>}
        end={<>
          {workshop.poste && <WorkspacePanel title={titles.poste} count={names?.poste?.count} landmark={names?.poste?.landmark}
            footer={workshop.posteFooter} {...panelProps("poste")}>
            {workshop.poste}
          </WorkspacePanel>}
          {planShown && inspectorOpen && pickedItem && <AtelierInspector key={pickedItem.takeoff_item_id} item={pickedItem} closeRef={inspectorClose} onClose={closeInspector}
            title={pickedItem.geometry.kind === "surface" ? "Surface mesurée" : `Réseau ${networkLabel(pickedItem)}`}
            color={pickedItem.geometry.kind === "surface" ? null : colorOf.get(networkLabel(pickedItem)) ?? PALETTE[0]}
            postLabel={focus.has(pickedItem.takeoff_item_id) ? workshop.postLabel : null}
            sheet={`${page?.source_file_name ?? sourceName} · p. ${page?.source_page}`} metres={metres} />}
        </>}
        bottom={planShown ? <AtelierPlanToolbar panMode={trace.active ? null : panMode} toolsDisabled={trace.active || !!capture || !!editor.draft || !!roomEditor.draft}
          setPanMode={setPanMode} trace={!readOnly && trace.sheet ? { disabled: !traceAvailable || !canStartTrace || trace.active, start: startTrace } : null}
          page={pageControl} zoom={percent(zoom)} zoomBy={(factor) => changeView((view) => zoomed(view, factor))} resetZoom={() => changeView((view) => ({ ...view, zoom: 1 }))}
          fit={() => {
            if (frame.current) measureFrame(frame.current, true);
            changeView(() => FITTED);
          }} extra={report || undefined} rendering={rendering} /> : undefined} />
    </section>
  );
}
