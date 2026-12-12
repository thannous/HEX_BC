import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ItemDetailQueue, chooseItemDetailPlan, itemDetailAfterRemoval, itemDetailGestureOffer, itemDetailNavigation,
  itemDetailOpeningPage, itemDetailPagesOfInterest, itemDetailPosition, itemTotalPlanCount,
  type ItemDetailQueuePage,
} from "@/lib/takeoff/item-detail";
import { ItemDetailPlanError, createItemDetailReader, isPassingPlanFailure } from "@/lib/takeoff/item-detail-client";
import { isItemDetailFieldTarget, itemDetailKeyAction } from "@/lib/takeoff/item-detail-keys";
import { itemDetailPlanErrorLabel } from "@/lib/takeoff/item-detail-labels";
import { isRightRefusal } from "@/components/takeoff/item-detail/useCompletions";
import {
  DETAIL_PROJECT, DETAIL_READINGS, ITEMS, JOB_EARLIER, JOB_RDC, MEMBER, PLAN_R1, PLAN_RDC, PLAN_SCAN, basinLine, detailLines, homonymLine,
  notFoundLine, planViews, scanLine, toMeasureLine,
} from "@/lib/takeoff/item-detail.test-fixtures";
import type { ItemReadingInput } from "@/lib/takeoff/item-table";

// The pure parts of the detail of an item (lot 5), written with them: the plan it opens, the page, the frozen queue across
// the table's pages, the keyboard's mapping and the reader's bounded cache of plan resolutions.

const none = { planKey: null, jobId: null, source: null };

describe("chooseItemDetailPlan", () => {
  it("opens the first plan that answered, the plan named, an earlier reading named, or the dossier's plan to measure", () => {
    expect(chooseItemDetailPlan(basinLine, none)).toMatchObject({ kind: "reading", planKey: PLAN_RDC, jobId: JOB_RDC, current: true });
    expect(chooseItemDetailPlan(basinLine, { ...none, planKey: PLAN_R1 })).toMatchObject({ kind: "reading", planKey: PLAN_R1, current: true });
    expect(chooseItemDetailPlan(basinLine, { ...none, planKey: PLAN_RDC, jobId: JOB_EARLIER }))
      .toMatchObject({ kind: "reading", jobId: JOB_EARLIER, current: false });
    expect(chooseItemDetailPlan(toMeasureLine, none)).toEqual({ kind: "dossier", planKey: PLAN_RDC, planName: null, reading: null });
    // A reading named is one the item has: another item's job on a plan this item shares is not this item's reading.
    expect(chooseItemDetailPlan(toMeasureLine, { ...none, planKey: PLAN_RDC, jobId: JOB_RDC })).toEqual({ kind: "mismatch" });
    expect(chooseItemDetailPlan(toMeasureLine, { ...none, source: { documentId: PLAN_R1, generation: "2" } }))
      .toEqual({ kind: "source", documentId: PLAN_R1, generation: "2" });
    expect(chooseItemDetailPlan({ ...toMeasureLine, remeasurePlans: [] }, none)).toEqual({ kind: "none" });
  });
});

// Review of #483 (written before the fix): an old dossier bookmark over a plan the item has since been measured on opened
// the dossier's current copy, said no analysis read the item, and offered its gestures.
// The owner's remark (2026-12-08): the quantity beside one plan is the item's total over every plan, and nothing said so.
// The count of plans that total adds up follows the table's own rules: a plan whose reading is in flight again is not in
// the observed total, and only what the line retains (an accepted answer, an included entry) is in the retained one.
describe("itemTotalPlanCount", () => {
  const basinOn = (planKey: string, change: (reading: ItemReadingInput) => ItemReadingInput) => detailLines(DETAIL_READINGS.map((reading) =>
    reading.itemId === ITEMS.basin && reading.planKey === planKey ? change(reading) : reading)).find(({ itemId }) => itemId === ITEMS.basin)!;
  const acceptedVerified = (reading: ItemReadingInput): ItemReadingInput => ({ ...reading, decision: { kind: "accepted", revision: 1, actorId: MEMBER,
    at: "2026-11-21T10:00:00.000Z" }, decisionRevision: 1, answer: { ...reading.answer!, observations: reading.answer!.observations.map((observation) =>
    ({ ...observation, row: observation.row && { ...observation.row, isVerified: true } })) } });

  it("counts the plans measured with a quantity in the observed total, and the plans retained in the retained one", () => {
    expect(basinLine.observed).toMatchObject({ quantity: 5 });
    expect(itemTotalPlanCount(basinLine)).toBe(2);
    // The ground floor is accepted, the first floor still to decide: only the ground floor is retained.
    expect(itemTotalPlanCount(basinLine, "retained")).toBe(1);
    expect(itemTotalPlanCount(basinOn(PLAN_R1, acceptedVerified), "retained")).toBe(2);
    expect(itemTotalPlanCount(homonymLine)).toBe(1);
    expect([itemTotalPlanCount(notFoundLine), itemTotalPlanCount(scanLine), itemTotalPlanCount(toMeasureLine)]).toEqual([0, 0, 0]);
  });

  it("leaves out a plan read again, a plan set aside, and a total entered for the whole item", () => {
    const rereading = basinOn(PLAN_R1, (reading) => ({ ...reading, reading: "in_flight", unit: "running" }));
    expect(rereading.observed).toMatchObject({ quantity: 3 });
    expect(itemTotalPlanCount(rereading)).toBe(1);
    const setAside = basinOn(PLAN_RDC, (reading) => ({ ...reading, decision: { kind: "set_aside", revision: 2, reason: "duplicate", note: null,
      actorId: MEMBER, at: "2026-11-21T10:00:00.000Z" }, decisionRevision: 2 }));
    expect(itemTotalPlanCount(setAside)).toBe(2);
    expect(itemTotalPlanCount(setAside, "retained")).toBe(0);
    const both = basinOn(PLAN_R1, acceptedVerified);
    expect(itemTotalPlanCount({ ...both, wholeEntry: { quantity: 6, unit: "u", included: true },
      retained: { quantity: 6, unit: "u", source: "entered", partial: false } }, "retained")).toBe(0);
  });
});

describe("chooseItemDetailPlan, a dossier piece the item was measured on", () => {
  it("opens the item's sealed reading of that plan, never the dossier's copy as if it were unread", () => {
    expect(chooseItemDetailPlan(basinLine, { ...none, source: { documentId: PLAN_RDC, generation: "2" } }))
      .toMatchObject({ kind: "reading", planKey: PLAN_RDC, jobId: JOB_RDC, current: true });
  });
});

// Review of #483 (written before the fix): the keys asked for a gesture on an earlier reading, where the buttons offered
// none. One rule decides what is offered; the buttons, the keys and the confirmations read it.
describe("itemDetailGestureOffer", () => {
  const current = chooseItemDetailPlan(basinLine, { ...none, planKey: PLAN_RDC, jobId: JOB_RDC });
  const earlier = chooseItemDetailPlan(basinLine, { ...none, planKey: PLAN_RDC, jobId: JOB_EARLIER });
  const offer = (input: Partial<Parameters<typeof itemDetailGestureOffer>[0]>, gesture: Parameters<typeof itemDetailGestureOffer>[1]) =>
    itemDetailGestureOffer({ line: basinLine, choice: current, canReview: true, ...input }, gesture);

  it("offers a gesture to an operator, on the current state of the item, where its line admits it", () => {
    expect(offer({}, "set_aside")).toEqual({ offered: true });
    expect(offer({ canReview: false }, "set_aside")).toEqual({ offered: false, reason: "reader" });
    expect(offer({ choice: earlier }, "set_aside")).toEqual({ offered: false, reason: "earlier_reading" });
    expect(offer({ choice: { kind: "mismatch" } }, "set_aside")).toEqual({ offered: false, reason: "not_shown" });
    expect(offer({}, "enter_quantity")).toEqual({ offered: false, reason: "ineligible", ineligibility: basinLine.eligibility.enter_quantity.reason });
  });
});

describe("chooseItemDetailPlan, identifiers that must be the item's", () => {
  const answerId = basinLine.readings[0]!.answer!.answerId;
  it("opens nothing for a plan, a piece, an answer or an observation of another item", () => {
    expect(chooseItemDetailPlan(basinLine, { ...none, planKey: PLAN_SCAN })).toEqual({ kind: "mismatch" });
    expect(chooseItemDetailPlan(basinLine, { ...none, source: { documentId: PLAN_SCAN, generation: null } })).toEqual({ kind: "mismatch" });
    expect(chooseItemDetailPlan(basinLine, { ...none, planKey: PLAN_RDC, jobId: JOB_RDC, answerId: "a-autre" })).toEqual({ kind: "mismatch" });
    expect(chooseItemDetailPlan(basinLine, { ...none, planKey: PLAN_RDC, jobId: JOB_RDC, answerId, observationId: "o-r1-1" }))
      .toEqual({ kind: "mismatch" });
  });

  it("selects the observation named in the answer shown", () => {
    expect(chooseItemDetailPlan(basinLine, { ...none, planKey: PLAN_RDC, jobId: JOB_RDC, answerId, observationId: "o-rdc-7" }))
      .toMatchObject({ kind: "reading", current: true, observationId: "o-rdc-7" });
  });
});

describe("itemDetailOpeningPage and itemDetailPagesOfInterest", () => {
  const answer = basinLine.readings[0]!.answer;

  it("opens the address's page, else the first observation's, else the first page searched", () => {
    expect(itemDetailOpeningPage({ requested: 7, answer, pagesRead: [], pageCount: 9 })).toEqual({ page: 7, requestedMissing: false });
    expect(itemDetailOpeningPage({ requested: null, answer, pagesRead: [], pageCount: 9 })).toEqual({ page: 2, requestedMissing: false });
    expect(itemDetailOpeningPage({ requested: null, answer: notFoundLine.readings[0]!.answer, pagesRead: [], pageCount: null }).page).toBe(1);
    expect(itemDetailOpeningPage({ requested: null, answer: null, pagesRead: [4, 6], pageCount: 9 }).page).toBe(4);
  });

  it("shows the first page, and says so, for a page the plan does not have", () => {
    expect(itemDetailOpeningPage({ requested: 12, answer, pagesRead: [], pageCount: 9 })).toEqual({ page: 1, requestedMissing: true });
  });

  it("lists the observations' and searched pages once, in order", () => {
    expect(itemDetailPagesOfInterest(answer, [9])).toEqual([2, 7, 9]);
    expect(itemDetailPagesOfInterest(null)).toEqual([]);
  });
});

describe("ItemDetailQueue", () => {
  function position(queue: ItemDetailQueue, itemId: string) {
    const found = queue.find(itemId);
    return itemDetailPosition(found?.page.page, found?.index);
  }
  const page = (offset: number, ids: string[], total: number): ItemDetailQueuePage => ({
    page: { lines: ids.map((id, index) => ({ ...basinLine, itemId: id, position: offset + index })), total, offset, limit: 2,
      focusFound: false },
    canReview: true, names: {}, plans: [],
  });

  describe("after a poste is removed", () => {
    // The list read again without the removed poste, in pages of two: a b | c d | e before « b », « d » or « e » went.
    const reader = (ids: string[]) => {
      const reads: number[] = [];
      return { reads, readPage: async (offset: number) => { reads.push(offset); return page(offset, ids.slice(offset, offset + 2), ids.length); } };
    };

    it("opens the poste that took its place, moved up from the next page at a page's edge", async () => {
      // « b », last of the first page, removed: « c » comes up from the second page, never the stale page's offset.
      const read = reader(["a", "c", "d", "e"]);
      await expect(itemDetailAfterRemoval({ index: 1, limit: 2, removedItemId: "b", ...read })).resolves.toBe("c");
      expect(read.reads).toEqual([0]);
    });

    it("opens the next poste inside a page", async () => {
      await expect(itemDetailAfterRemoval({ index: 0, limit: 2, removedItemId: "a", ...reader(["b", "c", "d", "e"]) })).resolves.toBe("b");
    });

    it("opens the poste before the last one removed, on the previous page when its own is now empty", async () => {
      await expect(itemDetailAfterRemoval({ index: 3, limit: 2, removedItemId: "d", ...reader(["a", "b", "c", "e"]) })).resolves.toBe("e");
      const read = reader(["a", "b", "c", "d"]);
      await expect(itemDetailAfterRemoval({ index: 4, limit: 2, removedItemId: "e", ...read })).resolves.toBe("d");
      expect(read.reads).toEqual([4, 2]);
    });

    it("goes back to the list when the poste removed was the last one", async () => {
      await expect(itemDetailAfterRemoval({ index: 0, limit: 2, removedItemId: "a", ...reader([]) })).resolves.toBeNull();
    });
  });

  it("keeps the review boundary across pages and distinguishes zero matches from an unknown count", () => {
    const queue = new ItemDetailQueue();
    const initial = page(2, ["c", "d"], 5);
    queue.add(initial);
    const review = { page: initial.page, notFoundCount: 2 };
    expect(itemDetailNavigation(position(queue, "c"), review, false)).toMatchObject({ index: 2, total: 3, previous: true, next: false });
    expect(itemDetailNavigation(position(queue, "d"), review, false)).toMatchObject({ index: null, hidden: true, notFound: true });
    expect(itemDetailNavigation(position(queue, "d"), review, true)).toMatchObject({ index: 3, total: 5, previous: true, next: true });
    expect(itemDetailNavigation(null, { ...review, notFoundCount: 5 }, false).listTotal).toBe(0);
    expect(itemDetailNavigation(null, undefined, false).listTotal).toBeNull();
  });

  it("finds the neighbours across a page boundary, asking for the page to read first", () => {
    const queue = new ItemDetailQueue();
    queue.add(page(2, ["c", "d"], 5));
    expect(queue.neighbour("c", -1)).toEqual({ offset: 0 });
    expect(queue.neighbour("d", 1)).toEqual({ offset: 4 });
    queue.add(page(4, ["e"], 5));
    expect(queue.neighbour("d", 1)).toEqual({ itemId: "e" });
    expect(queue.neighbour("e", 1)).toBeNull();
    expect(position(queue, "e")).toEqual({ index: 4, total: 5, previous: null, next: null });
    expect(position(queue, "outside")).toBeNull();
  });

  it("keeps a page as first read: a later read of it does not move its lines", () => {
    const queue = new ItemDetailQueue();
    queue.add(page(0, ["a", "b"], 4));
    queue.add(page(0, ["b", "a"], 4));
    expect(position(queue, "a")?.index).toBe(0);
  });

  it("keeps a bounded number of pages", () => {
    const queue = new ItemDetailQueue(2);
    for (const offset of [0, 2, 4]) queue.add(page(offset, [`${offset}`], 10));
    expect(queue.page(0)).toBeNull();
    expect(queue.page(4)).not.toBeNull();
  });
});

describe("itemDetailKeyAction", () => {
  const key = (value: string, extra: Partial<Parameters<typeof itemDetailKeyAction>[0]> = {}) =>
    itemDetailKeyAction({ key: value, ctrlKey: false, metaKey: false, altKey: false, ...extra }, false);

  it("maps the first row of the keyboard table, and nothing that forces, sends or spends", () => {
    expect(key("ArrowDown")).toEqual({ kind: "move", step: 1 });
    expect(key("Escape")).toEqual({ kind: "back" });
    expect(key("V")).toEqual({ kind: "gesture", gesture: "accept_measured", initial: null });
    expect(key("3")).toEqual({ kind: "gesture", gesture: "enter_quantity", initial: "3" });
    for (const other of ["r", "m", "s", "f", "Delete", "Tab", " "]) expect(key(other)).toBeNull();
    expect(key("Process")).toBeNull();
  });

  // Review of PR 2 (written before the fix): Shift + ↓ moved the item, the handler never saw Shift.
  it("leaves Shift to the browser, but for a digit (typed with Shift on a French keyboard)", () => {
    expect(key("ArrowDown", { shiftKey: true })).toBeNull();
    expect(key("V", { shiftKey: true })).toBeNull();
    expect(key("Enter", { shiftKey: true })).toBeNull();
    expect(key("4", { shiftKey: true })).toEqual({ kind: "gesture", gesture: "enter_quantity", initial: "4" });
  });

  it("leaves a field's keys to the field", () => {
    expect(itemDetailKeyAction({ key: "v", ctrlKey: false, metaKey: false, altKey: false }, true)).toBeNull();
    expect(isItemDetailFieldTarget(null)).toBe(false);
    expect(isItemDetailFieldTarget({ closest: (selector: string) => (selector.includes("input") ? {} : null) } as never)).toBe(true);
  });
});

describe("createItemDetailReader", () => {
  afterEach(() => vi.unstubAllGlobals());
  const table = { readQueue: vi.fn(), readLine: vi.fn() };
  const view = planViews()[`${JOB_RDC}:${PLAN_RDC}`];

  // Review of PR 2 (written before the fix): the reader kept a resolution, so a dossier copy replaced since, or an
  // absence, was shown until evicted. A plan is resolved at each opening (the screen asks when a plan is opened).
  it("asks the server at each resolution, never answering from a previous one", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, data: view }), { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const reader = createItemDetailReader({ projectId: DETAIL_PROJECT, table });
    const request = { itemId: ITEMS.basin, planKey: PLAN_RDC, jobId: JOB_RDC, source: null };
    expect(await reader.resolvePlan(request)).toEqual(view);
    await reader.resolvePlan(request);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(String((fetch.mock.calls as unknown[][])[0]![0])).toBe(
      `/api/affaires/${DETAIL_PROJECT}/takeoff/item-detail/plan?poste=${ITEMS.basin}&plan=${PLAN_RDC}&lecture=${JOB_RDC}`);
  });

  it("refuses by the code and status of the answer, never with its text", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, error: { code: "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND",
      message: "texte de la base" } }), { status: 404 })));
    const reader = createItemDetailReader({ projectId: DETAIL_PROJECT, table });
    await expect(reader.resolvePlan({ itemId: ITEMS.basin, planKey: PLAN_R1, jobId: null, source: null }))
      .rejects.toEqual(new ItemDetailPlanError("TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND", 404));
  });

  // TI-777 (written before the fix): the detail reads its plan once more after a failure that may pass, never after one
  // that would answer the same. Each failure as the browser gives it to the reader, then its class. A body cut while it
  // is read, after 200 headers, is no answer (review of TI-777): only a body read whole may be unreadable.
  it("tells a failure that may pass (no answer, a server error) from one that would answer the same", async () => {
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    /** Headers (200 unless said), then a body that fails after its first bytes. */
    const cutBody = (reason: unknown, status = 200) => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(status === 200 ? '{"ok":true,"data":' : '{"ok":false,"error":'));
        controller.error(reason);
      },
    }), { status });
    const failures: Array<[string, () => Promise<Response>, boolean]> = [
      ["time limit", async () => { throw new DOMException("The operation timed out.", "TimeoutError"); }, true],
      ["network", async () => { throw new TypeError("Failed to fetch"); }, true],
      ["server error", async () => json(500, { ok: false, error: { code: "INTERNAL_ERROR" } }), true],
      ["plan not yet obtained", async () => json(503, { ok: false, error: { code: "TAKEOFF_ITEM_DETAIL_PLAN_RETRY" } }), true],
      ["gateway page", async () => new Response("<html>Bad gateway</html>", { status: 502 }), true],
      ["body cut by the time limit", async () => cutBody(new DOMException("The operation timed out.", "TimeoutError")), true],
      ["body cut by an abort", async () => cutBody(new DOMException("The operation was aborted.", "AbortError")), true],
      ["body cut by the network", async () => cutBody(new TypeError("network error")), true],
      ["server error, body cut", async () => cutBody(new TypeError("network error"), 503), true],
      // A refusal whose body is cut keeps its status: still the member's right refused, or the plan absent.
      ["no session, body cut", async () => cutBody(new TypeError("network error"), 401), false],
      ["no right, body cut", async () => cutBody(new TypeError("network error"), 403), false],
      ["plan absent, body cut", async () => cutBody(new TypeError("network error"), 404), false],
      ["no session", async () => json(401, { ok: false, error: { code: "UNAUTHORIZED" } }), false],
      ["no right", async () => json(403, { ok: false, error: { code: "FORBIDDEN" } }), false],
      ["plan absent", async () => json(404, { ok: false, error: { code: "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND" } }), false],
      ["address refused", async () => json(400, { ok: false, error: { code: "TAKEOFF_ITEM_DETAIL_ADDRESS_INVALID" } }), false],
      ["too many reads", async () => json(429, { ok: false, error: { code: "RATE_LIMITED" } }), false],
      ["unreadable answer", async () => new Response("pas du JSON", { status: 200 }), false],
      ["answer off its contract", async () => json(200, { ok: true, data: { plan: "ailleurs" } }), false],
    ];
    const reader = createItemDetailReader({ projectId: DETAIL_PROJECT, table });
    const classes: Array<[string, boolean]> = [];
    const refusals: Array<[string, number | null]> = [];
    for (const [name, answer] of failures) {
      vi.stubGlobal("fetch", vi.fn(answer));
      const failure = await reader.resolvePlan({ itemId: ITEMS.basin, planKey: PLAN_R1, jobId: null, source: null }).then(
        () => null, (error: unknown) => error);
      expect(failure, name).toBeInstanceOf(ItemDetailPlanError);
      classes.push([name, isPassingPlanFailure(failure as ItemDetailPlanError)]);
      if (name.endsWith(", body cut") && !name.startsWith("server")) refusals.push([name, (failure as ItemDetailPlanError).status]);
    }
    expect(classes).toEqual(failures.map(([name, , passing]) => [name, passing]));
    // What the detail does with them: withdraws the screen for 401 and 403, says the plan is absent for 404.
    expect(refusals.map(([name, status]) => [name, isRightRefusal({ status }), itemDetailPlanErrorLabel(null, status, false)])).toEqual([
      ["no session, body cut", true, "Votre session a expiré : reconnectez-vous."],
      ["no right, body cut", true, "Vous n’avez pas accès à ce plan."],
      ["plan absent, body cut", false, "Ce plan est introuvable pour ce poste."],
    ]);
  });
});
