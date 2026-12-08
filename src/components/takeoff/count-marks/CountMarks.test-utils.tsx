import { fireEvent, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";

import { CountMarksLayer } from "@/components/takeoff/count-marks/CountMarksLayer";
import { CountMarksPanel } from "@/components/takeoff/count-marks/CountMarksPanel";
import { CountMarksScope, type CountMarksAnswer, type CountMarksTarget } from "@/components/takeoff/count-marks/CountMarksScope";
import { CountMarksToolbarTools } from "@/components/takeoff/count-marks/CountMarksTools";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { TakeoffCountMark, TakeoffCountMarkPageSummary, TakeoffCountMarkSummary } from "@/lib/takeoff/count-marks";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";
import type { CountMarksEditRequest, CountMarksView } from "@/lib/takeoff/count-marks-contracts";
import { WorkspaceToolbar } from "@/components/workspace";

/**
 * Fictional marks, a reader double and the screen of « Repères du poste » as the detail lays it (the plan's toolbar, the
 * layer, the window), shared by the marks' tests.
 */

/** The marks' tools where the detail puts them: in the plan's toolbar. */
export const Tools = () => <WorkspaceToolbar label="Outils du plan"><CountMarksToolbarTools /></WorkspaceToolbar>;

export const PROJECT = "e0000000-0000-4000-8000-000000000001";
export const ANSWER = "a0000000-0000-4000-8000-000000000001";
export const OTHER_ANSWER = "a0000000-0000-4000-8000-000000000002";
export const OTHER_ITEM = "b0000000-0000-4000-8000-000000000002";
export const VIEWER = "c0000000-0000-4000-8000-000000000001";
export const JOB = "f0000000-0000-4000-8000-000000000001";
export const id = (n: number) => `d0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
// A page of 1000 × 500 points: a point of the page is 0.001 across and 0.002 down.
export const SIZE = { width: 1000, height: 500 };

export const mark = (n: number, values: Partial<TakeoffCountMark> = {}): TakeoffCountMark => ({
  markId: id(n), x: 0.5, y: 0.5, box: null, origin: "machine", positionRevision: 0, createdBy: null, createdJobId: JOB,
  createdAt: "2026-11-22T10:00:00Z", movedBy: null, movedAt: null, state: "proposed", priorState: null, reasonCode: null,
  reasonText: null, decidedBy: null, decidedAt: null, possibleDuplicates: [], others: [], proposals: [], ...values,
});

export const summary = (values: Partial<TakeoffCountMarkSummary> = {}): TakeoffCountMarkSummary => ({
  revision: 3, unit: "u", counted: true, proposed: 0, toAttribute: 0, retained: 0, removed: 0, pending: 0, reread: 0,
  scopePages: 2, verifiedPages: 0, quantity: null, state: "to_check", pages: [], ...values,
});

export const view = (marks: TakeoffCountMark[], values: Partial<CountMarksView> = {}): CountMarksView => ({
  answerId: ANSWER, page: 7, revision: 3,
  geometry: { version: 1, view_box: [0, 0, 1000, 500], rotation: 0, user_unit: 1, width: 1000, height: 500, plan_file_id: JOB, plan_generation: null },
  total: marks.length, loaded: marks.length, nextAfter: null, marks, summary: summary({ proposed: marks.filter((m) => m.state === "proposed").length,
    retained: marks.filter((m) => m.state === "retained").length }), edit: { allowed: true, reason: null }, viewerId: VIEWER, names: {},
  ...values,
});

export type Double = { reader: CountMarksReader; reads: Array<{ answerId: string; page: number; after?: string | null; states?: readonly string[] }>;
  edits: CountMarksEditRequest[]; next: CountMarksView[]; edit: (command: CountMarksEditRequest) => Promise<unknown>;
  /** A read held until it is released: what the screen shows while the marks are read again. */
  hold: Promise<void> | null };

export function double(first: CountMarksView, options: { readError?: unknown } = {}): Double {
  const state: Double = {
    reads: [], edits: [], next: [], hold: null,
    edit: async () => ({ replayed: false, commandId: id(900), revisions: { [ANSWER]: 4 }, added: [], summaries: {} }),
    reader: null as unknown as CountMarksReader,
  };
  let current = first;
  state.reader = {
    readPage: vi.fn(async (input) => {
      state.reads.push(input);
      if (state.hold) await state.hold;
      if (options.readError) throw options.readError;
      if (input.states?.includes("removed")) return { ...current, marks: current.marks.filter((m) => m.state === "removed") };
      if (input.answerId !== ANSWER) return view([], { answerId: input.answerId, revision: 11 });
      // The lot after a cursor: the rest of the page, here empty.
      if (input.after) return { ...current, marks: [], loaded: 0, nextAfter: null };
      if (state.next.length) current = state.next.shift()!;
      return current;
    }) as CountMarksReader["readPage"],
    edit: vi.fn(async (command: CountMarksEditRequest) => {
      state.edits.push(command);
      return state.edit(command);
    }) as CountMarksReader["edit"],
    readHistory: vi.fn(async () => ({ answerId: ANSWER, events: [], next: null, viewerId: VIEWER, names: {} })) as CountMarksReader["readHistory"],
    // The other items of the reading, read from the server whatever the table shows.
    readTargets: vi.fn(async (input: { answerId: string }) => ({ answerId: input.answerId, targets })) as CountMarksReader["readTargets"],
  };
  return state;
}

export const answer: CountMarksAnswer = { answerId: ANSWER, jobId: JOB, scopePages: [2, 7] };
export const targets: CountMarksTarget[] = [{ answerId: OTHER_ANSWER, itemId: OTHER_ITEM, label: "Lavabo double", scopePages: [2, 7] }];

/** The last box the plan was asked to bring into view, said by its centre (rounded as the marks' points are). */
export function broughtTo(bring: ItemDetailPageFrame["bring"]) {
  const box = vi.mocked(bring).mock.calls.at(-1)?.[0];
  if (!box) return null;
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { box, around: { x: round((box.x0 + box.x1) / 2), y: round((box.y0 + box.y1) / 2) } };
}

export function frame(values: Partial<ItemDetailPageFrame> = {}): ItemDetailPageFrame {
  return { page: 7, size: SIZE, geometry: { viewBox: [0, 0, 1000, 500], rotation: 0, userUnit: 1 }, scale: 1, offset: { x: 0, y: 0 },
    frame: { width: 1000, height: 500 }, centre: vi.fn(), painted: true, bring: vi.fn(), free: { x: 0, y: 0, width: 1000, height: 500 },
    overlay: null, listenTaps: () => () => undefined, bringOn: vi.fn(), symbols: { toggles: 0, report: () => undefined, barSlot: null }, ...values };
}

export function mount(reader: CountMarksReader, options: { page?: number; frame?: ItemDetailPageFrame } = {}) {
  const pageFrame = options.frame ?? frame();
  const result = render(
    <CountMarksScope projectId={PROJECT} answer={answer} page={options.page ?? 7} itemLabels={{ [OTHER_ITEM]: "Lavabo double" }}
      reader={reader}>
      <div><Tools /><CountMarksLayer frame={pageFrame} /><CountMarksPanel /></div>
    </CountMarksScope>,
  );
  return { ...result, pageFrame };
}

export const list = () => screen.getByTestId("reperes-liste");
export const key = (target: Element, value: string, more: Record<string, unknown> = {}) => fireEvent.keyDown(target, { key: value, ...more });

/** The facts of one page of the scope, as the server's summary lists them. */
export const pageFacts = (page: number, values: Partial<TakeoffCountMarkPageSummary> = {}): TakeoffCountMarkPageSummary => ({
  page, proposed: 0, toAttribute: 0, retained: 0, removed: 0, pending: 0, changedRevision: 0, verifiedRevision: null, reread: 0,
  state: "to_check", ...values,
});

/** The window of the marks: its own buttons, apart from the toolbar's. */
export const panel = () => screen.getByTestId("reperes-panneau");
/** Chooses a filter of the list: « À relire », « Retenus » or « Retirés ». */
export const showFilter = (name: "À relire" | "Retenus" | "Retirés") =>
  fireEvent.click(within(panel()).getByRole("radio", { name: new RegExp(`^${name} \\(`) }));
/** The foot's gestures on the mark selected, by their label. */
export const gesture = (name: string) => within(screen.getByRole("group", { name: "Gestes sur le repère" })).getByRole("button", { name });
/** Opens the fold of the gestures not saved yet. */
export function openSession() {
  const fold = within(screen.getByTestId("reperes-session")).getByText(/^Voir (le geste|les \d+ gestes)$/).closest("details")!;
  if (!fold.open) fireEvent.click(fold.querySelector("summary")!);
  return screen.getByTestId("reperes-session");
}
