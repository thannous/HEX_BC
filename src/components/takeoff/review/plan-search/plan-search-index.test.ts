import { afterEach, describe, expect, it, vi } from "vitest";

// The workshop's search reads every PDF of a takeoff at once, unheld: each PDF must be let go once its sheets are read,
// not kept until the last one is, or a takeoff of forty plan files keeps forty parsed PDFs open in a tablet's tab.

const { opened, destroyed, waits } = vi.hoisted(() => ({
  opened: [] as string[],
  destroyed: [] as string[],
  /** A PDF whose pages wait for the test, by its address. */
  waits: new Map<string, Promise<void>>(),
}));
vi.mock("@/lib/takeoff/plan-pdf-client", () => ({
  openPlanPdf: async (url: string) => {
    opened.push(url);
    return {
      promise: Promise.resolve({ getPage: async (page: number) => {
        await waits.get(url);
        return { page, cleanup: () => undefined };
      } }),
      destroy: async () => { destroyed.push(url); },
    };
  },
  readPlanTexts: async (page: { read?: () => Promise<void> }) => {
    await page.read?.();
    return { texts: [], width: 1000, height: 500 };
  },
}));

import * as planSearch from "@/lib/takeoff/plan-search";
import { planSearchStore, type PlanSearchSource } from "./plan-search-index";

const source = (pdfKey: string, page: number): PlanSearchSource =>
  ({ sheetId: `${pdfKey}-${page}`, pdfKey, page, url: async () => `/api/fictif/${pdfKey}.pdf` });

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let serial = 0;
afterEach(() => {
  opened.length = 0;
  destroyed.length = 0;
  waits.clear();
});

describe("planSearchStore", () => {
  it.each(["holder", "listener"])("releases the grid when the last %s leaves, keeping the text", async (last) => {
    const store = planSearchStore("grid-" + last, 1);
    const release = vi.spyOn(planSearch, "releasePlanSearchGrid");
    try {
      const leave = store.hold(), unsubscribe = store.subscribe(() => undefined);
      store.start([source("a", 1)]);
      await vi.waitFor(() => expect(store.snapshot().running).toBe(false));
      const index = store.snapshot().indexes.get("a-1");
      expect(index).toBeDefined();
      const [first, second] = last === "holder" ? [unsubscribe, leave] : [leave, unsubscribe];
      first();
      expect(release).not.toHaveBeenCalled();
      second();
      expect(release).toHaveBeenCalledTimes(1);
      expect(release.mock.calls[0][0]).toBe(index);
      store.start([source("a", 1)]);
      expect(store.snapshot().indexes.get("a-1")).toBe(index);
      expect(opened).toHaveLength(1);
    } finally {
      release.mockRestore();
    }
  });

  it("reads a viewer's PDF without downloading or cleaning it, returning it even after a page fails", async () => {
    const release = vi.fn();
    const cleanup = vi.fn();
    const getPage = vi.fn(async (page: number) => {
      if (page === 2) throw new Error("Page absente");
      return { cleanup };
    });
    const task = { promise: Promise.resolve({ getPage }) } as unknown as import("pdfjs-dist").PDFDocumentLoadingTask;
    const borrowText = vi.fn(async () => ({ task, release }));
    const store = planSearchStore("partage", 2);
    const leave = store.hold();
    store.start([1, 2].map(page => ({ ...source("plan", page), borrowText })));
    await vi.waitFor(() => expect(store.snapshot().running).toBe(false));
    expect(borrowText).toHaveBeenCalledExactlyOnceWith("plan");
    expect(getPage).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledTimes(1);
    expect(cleanup).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
    expect(store.snapshot().indexes.has("plan-1")).toBe(true);
    expect(store.snapshot().failed.has("plan-2")).toBe(true);
    leave();
  });

  it("opens the plan independently when it has just left the viewer", async () => {
    const store = planSearchStore("autonome", 1);
    const leave = store.hold();
    store.start([{ ...source("copie", 1), borrowText: async () => null }]);
    await vi.waitFor(() => expect(store.snapshot().running).toBe(false));
    expect(opened).toEqual(["/api/fictif/copie.pdf"]);
    leave();
    await settle();
    expect(destroyed).toEqual(opened);
    expect(store.snapshot().indexes.size).toBe(1);
  });

  it.each(["page", "texts"])("leaves a stuck %s read only after the last viewer leaves, then resumes missing pages", async (step) => {
    const store = planSearchStore("révision-" + step + "-" + ++serial, 3);
    const first = store.hold(), second = store.hold();
    const waiting = Promise.withResolvers<void>();
    const blocked = vi.fn(async () => waiting.promise);
    const release = vi.fn();
    const getPage = vi.fn(async (page: number) => {
      if (page === 2 && step === "page") await blocked();
      return { read: page === 2 && step === "texts" ? blocked : undefined };
    });
    const loan = (get: typeof getPage, giveBack = release) => async () => ({
      task: { promise: Promise.resolve({ getPage: get }) } as unknown as import("pdfjs-dist").PDFDocumentLoadingTask,
      release: giveBack,
    });
    const sheets = [1, 2, 3].map(page => ({ ...source("A", page), borrowText: loan(getPage) }));
    store.start(sheets);
    await vi.waitFor(() => expect(blocked).toHaveBeenCalledTimes(1));
    expect(store.snapshot().indexes.size).toBe(1);
    first();
    await settle();
    expect(release).not.toHaveBeenCalled();
    second();
    await settle();
    expect(release).toHaveBeenCalledTimes(1);
    expect(store.snapshot().running).toBe(false);
    expect(store.snapshot().failed.size).toBe(0);
    expect(store.snapshot().ms).toBeNull();

    const leave = store.hold();
    const returned = vi.fn();
    const retry = vi.fn(async (page: number) => ({ page, read: undefined }));
    store.start(sheets.map(s => ({ ...s, borrowText: loan(retry, returned) })));
    await vi.waitFor(() => expect(returned).toHaveBeenCalledTimes(1));
    expect(retry.mock.calls).toEqual([[2], [3]]);
    expect(store.snapshot().indexes.size).toBe(3);
    const finished = store.snapshot();
    waiting.resolve();
    await settle();
    expect(getPage.mock.calls).toEqual([[1], [2]]);
    expect(store.snapshot()).toBe(finished);
    expect(release).toHaveBeenCalledTimes(1);
    leave();
  });

  it("returns a late loan without using it or changing a replacement reading", async () => {
    const store = planSearchStore("retour-" + ++serial, 1);
    const leave = store.hold();
    const release = vi.fn();
    const getPage = vi.fn();
    const task = { promise: Promise.resolve({ getPage }) } as unknown as import("pdfjs-dist").PDFDocumentLoadingTask;
    const opening = Promise.withResolvers<{ task: typeof task; release: () => void }>();
    const borrowText = vi.fn(() => opening.promise);
    store.start([{ ...source("A", 1), borrowText }]);
    await vi.waitFor(() => expect(borrowText).toHaveBeenCalledTimes(1));
    leave();
    const exit = store.hold();
    store.start([{ ...source("A", 1), borrowText: async () => null }]);
    await vi.waitFor(() => expect(store.snapshot().running).toBe(false));
    const current = store.snapshot();
    expect(current.indexes.size).toBe(1);
    opening.resolve({ task, release });
    await settle();
    expect(release).toHaveBeenCalledTimes(1);
    expect(getPage).not.toHaveBeenCalled();
    expect(store.snapshot()).toBe(current);
    exit();
  });

  it("does not start a new download when a viewer leaves during the opening", async () => {
    const store = planSearchStore("changement-" + ++serial, 1);
    const leave = store.hold();
    const opening = Promise.withResolvers<null>();
    const borrowText = vi.fn(() => opening.promise);
    store.start([{ ...source("A", 1), borrowText }]);
    await vi.waitFor(() => expect(borrowText).toHaveBeenCalledTimes(1));
    leave();
    opening.resolve(null);
    await settle();
    expect(opened).toEqual([]);
    expect(store.snapshot().running).toBe(false);
    expect(store.snapshot().failed.size).toBe(0);
    expect(store.snapshot().indexes.size).toBe(0);
  });

  it("unheld, lets each PDF go once its sheets are read, while another is still being read", async () => {
    serial += 1;
    let release!: () => void;
    waits.set("/api/fictif/lent.pdf", new Promise<void>((resolve) => { release = resolve; }));
    const store = planSearchStore(`atelier-${serial}`, 3);
    store.start([source("rapide", 1), source("rapide", 2), source("lent", 1)]);
    await vi.waitFor(() => expect(destroyed).toEqual(["/api/fictif/rapide.pdf"]));
    expect(store.snapshot().running).toBe(true);
    release();
    await vi.waitFor(() => expect(destroyed).toEqual(["/api/fictif/rapide.pdf", "/api/fictif/lent.pdf"]));
    expect(store.snapshot().indexes.size).toBe(3);
  });

  it("held, keeps the PDF for the pages read later, and lets it go with its last holder", async () => {
    serial += 1;
    const store = planSearchStore(`poste-${serial}`, 2);
    const letGo = store.hold();
    store.start([source("plan", 1)]);
    await vi.waitFor(() => expect(store.snapshot().indexes.size).toBe(1));
    store.start([source("plan", 2)]);
    await vi.waitFor(() => expect(store.snapshot().indexes.size).toBe(2));
    await settle();
    expect(opened).toEqual(["/api/fictif/plan.pdf"]);
    expect(destroyed).toEqual([]);
    letGo();
    await settle();
    expect(destroyed).toEqual(["/api/fictif/plan.pdf"]);
  });
});
