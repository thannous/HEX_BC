import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";

import { resetPlanPenSession } from "@/components/plan-traces/usePlanPointers";
import { CountMarksContext, type CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresPanel } from "@/components/takeoff/hand-measures/HandMeasuresPanel";
import { HandMeasuresScope, type HandMeasuresRetain, type HandMeasuresTarget } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { WorkspaceToolbar } from "@/components/workspace";
import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { PLAN_TRACE_EDIT_REFUSALS, type PlanTraceCommand, type PlanTraceEditResult, type PlanTracesView }
  from "@/lib/takeoff/plan-traces/api-contracts";
import type { PlanTracesClient } from "@/lib/takeoff/plan-traces/client";
import type { DrawnStrokes, DrawnStrokesReading } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { checkTraceOverlaps } from "@/lib/takeoff/plan-traces/trace-overlap";
import { planTraceValue, sumPlanTraceValues, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

// The harness of the hand measures' screen tests: a tracés' reader double, a page frame whose printed strokes are a small
// synthetic set, the scope with its tools, card, layer and panel, and pointer events as a browser sends them.

export const PROJECT = "e0000000-0000-4000-8000-000000000001";
export const ITEM = "d0000000-0000-4000-8000-000000000001";
export const OTHER_ITEM = "d0000000-0000-4000-8000-000000000002";
export const VIEWER = "c0000000-0000-4000-8000-000000000001";
export const COLLEAGUE = "c0000000-0000-4000-8000-000000000002";
export const PLAN = { logicalId: "a0000000-0000-4000-8000-000000000001", planFileId: "b0000000-0000-4000-8000-000000000001",
  generation: null, contentSha256: "c".repeat(64) };
export const target = { itemId: ITEM, unit: "m", plan: PLAN };
/** The same poste once its expected unit is the square metre: its tracés are surfaces. */
export const surfaceTarget = { itemId: ITEM, unit: "m²", plan: PLAN };
// A fictional page of 1000 × 500 points drawn at scale 1: a point of the page is a pixel of the sheet.
export const SIZE = { width: 1000, height: 500 };
export const GEOMETRY = { viewBox: [0, 0, 1000, 500] as const, rotation: 0 as const, userUnit: 1 };
export const verified: VectorPageRecord["scale"] = {
  status: "verified", reason: null, denominator: 50, cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true },
  format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null,
};
export const at = (x: number, y: number) => ({ x: x / SIZE.width, y: y / SIZE.height });

export type Trace = PlanTracesView["pages"][number]["traces"][number];
export type Page = { page: number; revision: number; scale: VectorPageRecord["scale"] | null; hand: PlanTracesView["pages"][number]["handScale"];
  traces: Array<Omit<Trace, "value">> };

/** A fictional designation of the other poste, as the reader gives it (view.postes). */
export const OTHER_ITEM_LABEL = "Réseau ECS fictif";

/**
 * The reader double: pages of tracés, their values derived as the server derives them, and the commands received. Its
 * command checks overlaps as the server does (trace-overlap.ts): an add over a tracé kept on its page, not kept « quand
 * même », answers « overlap »; a zone filled over its own poste's surface is refused.
 */
export function double(options: { pages?: Page[]; edit?: { allowed: boolean; reason: PlanTracesView["edit"]["reason"] }; sent?: string[] } = {}) {
  const state = {
    pages: options.pages ?? [] as Page[],
    edit: options.edit ?? { allowed: true, reason: null },
    sent: options.sent ?? [] as string[],
    commands: [] as PlanTraceCommand[],
    reads: 0,
    answer: null as null | ((command: PlanTraceCommand) => Promise<PlanTraceEditResult>),
    /** A read held until released: what the screen does before the page is read again. */
    holdRead: null as Promise<void> | null,
    /** The commands applied, by intention key: one sent again is replayed (the database's own rule). */
    applied: new Map<string, number>(),
    /** The own scale of a page with no tracé yet, as a read asked with its probe gives it. */
    probeScale: verified as Page["scale"],
    /** The probe's reading lost (a network failure): the page's scale stays unknown until its first command. */
    probeFails: false,
    probes: [] as number[],
    /** Probes held, each until its own release (`holdProbes`): their answer read from the state when released. */
    holdProbes: false,
    heldProbes: [] as Array<{ page: number; release: () => void }>,
  };
  const valued = (page: Page) => page.traces.map((trace): Trace => ({ ...trace, value: planTraceValue({ kind: trace.kind, points: trace.points },
    { scale: page.scale, hand: page.hand, size: SIZE }) as PlanTraceValue }));
  const view = (): PlanTracesView => {
    const pages = state.pages.map((page) => ({ page: page.page, revision: page.revision, planFileId: PLAN.planFileId, planGeneration: null,
      geometry: { ...countPageGeometry(GEOMETRY), view_box: [0, 0, 1000, 500] as [number, number, number, number] }, size: SIZE,
      scale: page.scale, handScale: page.hand, traces: valued(page) }));
    const items = [...new Set(pages.flatMap((page) => page.traces.map((trace) => trace.itemId)))];
    // Lengths and surfaces summed apart, as the reader does (postTotals): null for a kind the poste has no tracé of.
    const sumOf = (itemId: string, kind: Trace["kind"]) => {
      const values = pages.flatMap((page) => page.traces).filter((trace) => trace.itemId === itemId && trace.kind === kind).map((trace) => trace.value);
      return values.length ? sumPlanTraceValues(values) : null;
    };
    return { planLogicalId: PLAN.logicalId, planContentSha256: PLAN.contentSha256, itemId: ITEM, pages,
      totals: items.map((itemId) => ({ itemId, length: sumOf(itemId, "length"), surface: sumOf(itemId, "surface") })),
      sentItemIds: state.sent, edit: state.edit, viewerId: VIEWER, names: { [COLLEAGUE]: "Camille Martin" },
      postes: { [ITEM]: "Réseau EF fictif", [OTHER_ITEM]: OTHER_ITEM_LABEL } };
  };
  /** The server's part: applies the gestures to the page. */
  const apply = async (command: PlanTraceCommand): Promise<PlanTraceEditResult> => {
    const known = state.applied.get(command.intent_key);
    if (known !== undefined) return { outcome: "replayed", revision: known };
    let page = state.pages.find((entry) => entry.page === command.page.page);
    if ((page?.revision ?? 0) !== command.seen_revision) return { outcome: "stale", revision: page?.revision ?? 0 };
    const adds = command.gestures.flatMap((gesture) => (gesture.type === "add" ? [{ id: gesture.id, itemId: gesture.item_id,
      kind: gesture.kind, origin: gesture.origin, points: gesture.points }] : []));
    const checks = checkTraceOverlaps(adds, page?.traces ?? [], SIZE);
    if (checks.some((check) => check.refused)) {
      throw new TakeoffApiError(PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_FILL_OVERLAP, 409, null, "TAKEOFF_TRACES_FILL_OVERLAP");
    }
    const accepted = new Map((command.overlaps_accepted ?? []).map((entry) => [entry.id, entry.reason]));
    const open = checks.filter((check) => !accepted.has(check.id) || (accepted.get(check.id) === null && check.with.some((entry) => !entry.samePoste)));
    if (open.length) return { outcome: "overlap", revision: page?.revision ?? 0,
      overlaps: open.map((check) => ({ id: check.id, with: check.with.map(({ traceId, itemId }) => ({ traceId, itemId })) })) };
    if (!page) {
      page = { page: command.page.page, revision: 0, scale: null, hand: null, traces: [] };
      state.pages.push(page);
    }
    for (const gesture of command.gestures) {
      if (gesture.type === "add") page.traces.push({ id: gesture.id, itemId: gesture.item_id, kind: gesture.kind, origin: gesture.origin,
        points: gesture.points, createdBy: VIEWER, createdAt: "2026-12-08T10:00:00Z" });
      if (gesture.type === "remove") page.traces = page.traces.filter((trace) => trace.id !== gesture.id);
      if (gesture.type === "set_scale") page.hand = { from: gesture.from, to: gesture.to, length: gesture.length, unit: gesture.unit,
        setBy: VIEWER, setAt: "2026-12-08T10:00:00Z" };
      if (gesture.type === "clear_scale") page.hand = null;
    }
    page.revision += 1;
    state.applied.set(command.intent_key, page.revision);
    return { outcome: "applied", revision: page.revision };
  };
  const client = {
    read: vi.fn(async (input?: { probe?: { page: number } | null }) => {
      state.reads += 1;
      if (state.holdRead) await state.holdRead;
      const probe = input?.probe;
      if (probe) state.probes.push(probe.page);
      // Whether the page was registered when the probe was asked: the server answers as it found the page then.
      const registered = probe ? state.pages.some((entry) => entry.page === probe.page) : false;
      if (probe && state.holdProbes) await new Promise<void>((release) => state.heldProbes.push({ page: probe.page, release }));
      if (probe && state.probeFails) throw new Error("Lecture de l'échelle de la page perdue.");
      return probe ? { ...view(), probe: registered ? null : { page: probe.page, size: SIZE, scale: state.probeScale } } : view();
    }),
    edit: vi.fn(async (command: PlanTraceCommand) => {
      state.commands.push(command);
      return state.answer ? state.answer(command) : apply(command);
    }),
  } as unknown as PlanTracesClient;
  return { state, client, apply };
}

// A printed run from (100, 100) to (400, 100) to (400, 300), drawn in two segments of one pen.
export function strokes(): DrawnStrokes {
  return { pageSize: SIZE, count: 2, segments: new Float32Array([100, 100, 400, 100, 400, 100, 400, 300]),
    styleOf: new Uint32Array([0, 0]), subpathOf: new Uint32Array([0, 0]),
    styles: [{ color: "#000000", width: 0.5, dashed: false, layer: null }] };
}

export function frame(values: Partial<ItemDetailPageFrame> = {}, reading: DrawnStrokesReading = { status: "read", strokes: strokes() }): ItemDetailPageFrame {
  return { page: 1, size: SIZE, geometry: GEOMETRY, scale: 1, offset: { x: 0, y: 0 }, frame: { width: 1000, height: 500 },
    centre: vi.fn(), painted: true, drawnStrokes: vi.fn(async () => reading), bring: vi.fn(), free: { x: 0, y: 0, width: 1000, height: 500 },
    overlay: null, listenTaps: () => () => undefined, bringOn: vi.fn(), symbols: { toggles: 0, report: () => undefined, barSlot: null }, ...values };
}

export type MountOptions = { armTrace?: boolean; onTraceArmed?: () => void; frame?: ItemDetailPageFrame; retain?: HandMeasuresRetain | null; page?: number; showPage?: (page: number) => void;
  target?: HandMeasuresTarget; marks?: CountMarksContextValue; children?: ReactNode };

export function tree(client: PlanTracesClient, options: MountOptions, pageFrame: ItemDetailPageFrame) {
  const content = (
    <div data-workspace="">
      <HandMeasuresScope armTrace={options.armTrace} onTraceArmed={options.onTraceArmed} projectId={PROJECT} target={options.target ?? target} page={options.page ?? 1} client={client}
        retain={options.retain ?? null} showPage={options.showPage ?? (() => undefined)}>
        <WorkspaceToolbar label="Outils du plan"><HandMeasuresToolbarTools /></WorkspaceToolbar>
        <HandMeasuresStrokeCard />
        <HandMeasuresLayer frame={pageFrame} />
        <HandMeasuresPanel />
        {options.children}
      </HandMeasuresScope>
    </div>
  );
  return options.marks ? <CountMarksContext.Provider value={options.marks}>{content}</CountMarksContext.Provider> : content;
}

export function mount(client: PlanTracesClient, options: MountOptions = {}) {
  const pageFrame = options.frame ?? frame();
  const result = render(tree(client, options, pageFrame));
  /** The same screen given another page (its own frame), another poste, or the marks in another mode. */
  const update = (next: MountOptions) => result.rerender(tree(client, { ...options, ...next }, next.frame ?? pageFrame));
  return { ...result, pageFrame, update };
}

/** A pointer event as a browser sends it (jsdom's has no pointer fields: they are set on a mouse event). */
export function pointerEvent(target: Element, type: string, fields: { pointerId: number; pointerType: string; clientX: number; clientY: number;
  buttons?: number; timeStamp?: number; width?: number }) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: fields.clientX, clientY: fields.clientY, button: 0,
    buttons: fields.buttons ?? (type === "pointerup" ? 0 : 1) });
  for (const [name, value] of Object.entries({ pointerId: fields.pointerId, pointerType: fields.pointerType, width: fields.width ?? 1,
    height: fields.width ?? 1, isPrimary: true })) Object.defineProperty(event, name, { value });
  if (fields.timeStamp !== undefined) Object.defineProperty(event, "timeStamp", { value: fields.timeStamp });
  fireEvent(target, event);
}

export let nextPointer = 10;
/** A tap of the given pointer at a point of the page (the sheet is the page at scale 1): a press and a lift in place. */
export function tap(x: number, y: number, pointerType = "mouse") {
  const surface = screen.getByTestId("mesures-main-surface");
  const pointerId = pointerType === "mouse" ? 1 : ++nextPointer;
  pointerEvent(surface, "pointerdown", { pointerId, pointerType, clientX: x, clientY: y });
  pointerEvent(surface, "pointerup", { pointerId, pointerType, clientX: x, clientY: y });
}

export const page = (values: Partial<Page> = {}): Page => ({ page: 1, revision: 2, scale: verified, hand: null, traces: [], ...values });
export const trace = (id: number, points: Array<{ x: number; y: number }>, values: Partial<Omit<Trace, "value">> = {}): Omit<Trace, "value"> => ({
  id: `f0000000-0000-4000-8000-${String(id).padStart(12, "0")}`, itemId: ITEM, kind: "length", origin: "hand",
  points, createdBy: VIEWER, createdAt: "2026-12-08T09:00:00Z", ...values });
// 200 points of paper at 1/50: 3,53 m.
export const card = () => screen.getByTestId("mesures-main-trait");
/** « Mesures à la main » of the toolbar opens the panel, folded at first. */
export async function openPanel() {
  const toolbar = await screen.findByRole("toolbar", { name: "Outils du plan" });
  const button = await within(toolbar).findByRole("button", { name: "Mesures à la main" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
}

/** Registers the screen tests' setup: no pen seen yet, stable intention keys, the sheet at the origin. */
export function setUpHandMeasuresTests() {
  beforeEach(() => {
    resetPlanPenSession();
    let n = 0;
    vi.spyOn(crypto, "randomUUID").mockImplementation(() => `e1000000-0000-4000-8000-${String(++n).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
    // The surface is the sheet: 1000 × 500 pixels at the origin.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ left: 0, top: 0, width: 1000, height: 500,
      right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }));
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });
}
