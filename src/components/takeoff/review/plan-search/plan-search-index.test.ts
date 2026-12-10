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
  readPlanTexts: async () => ({ texts: [], width: 1000, height: 500 }),
}));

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
