import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useCallback, useEffect, useRef } from "react";
import type { RenderParameters } from "pdfjs-dist/types/src/display/api";
import { afterEach, describe, expect, it, vi } from "vitest";

// The page reader extracted from the vector viewer (lot 5): it shows a plan's page whether or not an analysis read
// vectors on it. Ways it could show the wrong bytes or nothing, written with the extraction:
// - a scanned plan (a page with no vector reading at all) is not drawn, because only the vector viewer drew pages;
// - a page turned by its /Rotate is drawn at the unturned size, so what is drawn over it lands beside its object;
// - a source changed while its first page is still rendering lets the old render finish on the canvas, or the old
//   document stay loaded, or flags the cancelled render as a failure;
// - a page beyond the document, or bytes without an address, shows the previous plan instead of saying so.
// pdfjs is replaced by documents whose pages have a size, an optional quarter turn and a render that can be held.

const { getDocument, documents } = vi.hoisted(() => ({
  getDocument: vi.fn(),
  documents: new Map<string, { pages: number; rotated?: Set<number>; held?: boolean; size?: { width: number; height: number };
    /** The document is read once this settles (a large plan still downloading). */
    opened?: Promise<void>;
    closing?: Promise<void>;
    /** pdf.js cannot read the bytes: the loading task's promise rejects. */
    broken?: boolean }>(),
}));
vi.mock("pdfjs-dist", () => ({
  getDocument, GlobalWorkerOptions: {}, PDFWorker: class { destroy = vi.fn(); },
}));

import { createPlanPdfPair, openPlanPage } from "@/lib/takeoff/plan-pdf-client";
import { PdfPagePreviews } from "@/components/takeoff/review/pdf-page-previews";
import { usePdfPage, type PdfPageSource, type PdfPageState } from "@/components/takeoff/review/usePdfPage";
import { PDF_MAX_CANVAS_PIXELS, PDF_TOUCH_MAX_CANVAS_PIXELS } from "@/lib/takeoff/pdf-page-geometry";

const A3 = { width: 1190.55, height: 841.89 };
const renders: Array<{ url: string; page: number; cancelled: boolean; settled: boolean; release: () => void;
  params: RenderParameters }> = [];
const destroyed: string[] = [];
/** The page proxies handed out, one per page of a document as pdf.js keeps them, with the bounds it recorded. */
const proxies = new Map<string, { recordedBBoxes: unknown }>();
/** Bounds as pdf.js records them: every operation over the whole page, or `partial` for a render stopped part way. */
const boundsOf = (partial: boolean) => ({ partial, isEmpty: () => false, minX: () => 0, minY: () => 0, maxX: () => 1, maxY: () => 1 });

function stubPdfjs() {
  getDocument.mockImplementation(({ url }: { url: string }) => {
    const document = documents.get(url)!;
    return {
      promise: (document.opened ?? Promise.resolve()).then(() => {
        if (document.broken) throw new Error("Invalid PDF structure.");
      }).then(() => ({
        numPages: document.pages,
        getPage: (number: number) => (number > document.pages ? Promise.reject(new Error("Invalid page request."))
          : Promise.resolve(proxyOf(url, number, () => ({
            recordedBBoxes: null as unknown,
            cleanup: () => undefined,
            getViewport: ({ scale }: { scale: number }) => (document.size
              ? { width: document.size.width * scale, height: document.size.height * scale }
              : document.rotated?.has(number)
                ? { width: A3.height * scale, height: A3.width * scale } : { width: A3.width * scale, height: A3.height * scale }),
            render(params: RenderParameters) {
              // pdf.js records once per page, and keeps what it recorded even of a render stopped part way (a finished
              // render cancelled sets its whole bounds again).
              const records = !!params.recordOperations && !this.recordedBBoxes;
              let release: () => void = () => undefined;
              let reject: (error: Error) => void = () => undefined;
              const entry = { url, page: number, cancelled: false, settled: false, release: () => release(), params };
              renders.push(entry);
              const promise = new Promise<void>((resolve, fail) => {
                release = () => {
                  entry.settled = true;
                  if (records) this.recordedBBoxes = boundsOf(false);
                  resolve();
                };
                reject = fail;
              });
              if (!document.held) entry.release();
              return { promise, cancel: () => {
                entry.cancelled = true;
                if (records) this.recordedBBoxes = boundsOf(!entry.settled);
                reject(new Error("Rendering cancelled"));
              } };
            },
          })))),
      })),
      destroy: () => {
        destroyed.push(url);
        return document.closing ?? Promise.resolve();
      },
    };
  });
}

function proxyOf<T extends { recordedBBoxes: unknown }>(url: string, number: number, make: () => T): T {
  const id = `${url}#${number}`;
  if (!proxies.has(id)) proxies.set(id, make());
  return proxies.get(id) as T;
}

const sourceOf = (url: string | null, key = url ?? "none"): PdfPageSource => ({ key, url: async () => url });

let state: PdfPageState | null = null;
const record = (value: PdfPageState) => {
  state = value;
};
function Reader({ source, page, scale }: { source: PdfPageSource | null; page: number | null; scale: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const value = usePdfPage({ source, page, scale, canvas });
  useEffect(() => record(value));
  return <canvas ref={canvas} data-testid="page" />;
}

async function settle() {
  for (let index = 0; index < 5; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}

const canvas = () => screen.getByTestId("page") as HTMLCanvasElement;

/** A reader that leaves lets its document go once React is done with it (StrictMode mounts it again at once). */
const left = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(async () => {
  cleanup();
  await left();
  getDocument.mockReset();
  documents.clear();
  renders.length = 0;
  destroyed.length = 0;
  proxies.clear();
  state = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * The plan's sheet as the detail of a poste lays it: a frame of 800 × 600, the page's canvas and its spare, the tile's
 * canvas and its spare.
 */
function Sheet({ source, page, scale, offset, mounted = true }: { source: PdfPageSource | null; page: number | null; scale: number;
  offset?: { x: number; y: number };
  /** false: a message stands where the plan will be (the vector viewer, until its reading is read). */
  mounted?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const spareCanvas = useRef<HTMLCanvasElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const spareDetailCanvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement | null>(null);
  const attachFrame = useCallback((element: HTMLDivElement | null) => {
    if (element) Object.defineProperties(element, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
    frame.current = element;
  }, []);
  const value = usePdfPage({ source, page, scale, offset, canvas, spareCanvas, detailCanvas, spareDetailCanvas, frame });
  useEffect(() => record(value));
  if (!mounted) return <p>Chargement du plan…</p>;
  return (
    <div ref={attachFrame}>
      <canvas ref={canvas} data-testid="page" />
      <canvas ref={spareCanvas} hidden data-testid="spare" />
      <canvas ref={detailCanvas} hidden data-testid="tile" />
      <canvas ref={spareDetailCanvas} hidden data-testid="spare-tile" />
    </div>
  );
}

const byId = (id: string) => screen.getByTestId(id) as HTMLCanvasElement;
const tileRenders = () => renders.filter(({ params }) => params.transform !== undefined);
async function wait(ms: number) {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

describe("usePdfPage", () => {
  it("keeps a small comparison pair's worker until both document transports close", async () => {
    const closing = Promise.withResolvers<void>();
    documents.set("old.pdf", { pages: 1, closing: closing.promise });
    documents.set("new.pdf", { pages: 1 });
    stubPdfjs();
    const pair = createPlanPdfPair();
    const source = (key: string): PdfPageSource => ({
      key, url: async () => ({ url: key, bytes: 65536 }), renderText: "outlines", pair,
    });
    const first = render(<StrictMode><Reader source={source("old.pdf")} page={1} scale={1} /></StrictMode>);
    const next = render(<Reader source={source("new.pdf")} page={1} scale={1} />);
    await waitFor(() => expect(renders).toHaveLength(2));
    const [a, b] = getDocument.mock.calls.map(([options]) => options);
    expect(a.url).not.toBe(b.url);
    expect(a.worker).toBeDefined();
    expect(b.worker).toBe(a.worker);
    first.unmount();
    next.unmount();
    await left();
    expect(destroyed.sort()).toEqual(["new.pdf", "old.pdf"]);
    expect(a.worker.destroy).not.toHaveBeenCalled();
    closing.resolve();
    await waitFor(() => expect(a.worker.destroy).toHaveBeenCalledOnce());
  });

  it("keeps workers separate across pairs and for large, unknown or screen documents", async () => {
    const pair = createPlanPdfPair();
    stubPdfjs();
    for (const [key, bytes] of [["a", 16], ["b", 16], ["large", 65537], ["unknown", null], ["screen", 10]] as const) {
      documents.set(key, { pages: 1 });
      render(<Reader page={1} scale={1} source={{
        key, url: async () => ({ url: key, bytes }), renderText: key === "screen" ? "screen" : "outlines",
        pair: key === "b" ? createPlanPdfPair() : pair,
      }} />);
    }
    await waitFor(() => expect(renders).toHaveLength(5));
    const workers = new Map(getDocument.mock.calls.map(([{ url, worker }]) => [url, worker]));
    expect(workers.get("a")).toBeDefined();
    expect(workers.get("b")).toBeDefined();
    expect(workers.get("a")).not.toBe(workers.get("b"));
    for (const key of ["large", "unknown", "screen"]) expect(workers.get(key)).toBeUndefined();
  });

  it("handles a late worker rejection when opening throws before the worker is ready", async () => {
    const ready = Promise.withResolvers<void>();
    const observed = vi.spyOn(ready.promise, "catch");
    const failure = new TypeError("Invalid address");
    getDocument.mockImplementationOnce(({ worker }) => {
      worker.promise = ready.promise;
      throw failure;
    });
    await expect(openPlanPage({ url: "https://[", bytes: 42 }, "outlines", createPlanPdfPair())).rejects.toBe(failure);
    expect(getDocument.mock.calls[0][0].worker.destroy).toHaveBeenCalledOnce();
    expect(observed).toHaveBeenCalledOnce();
    ready.reject(new Error("Worker was destroyed"));
    await left();
  });

  it("releases a failed document and reopens without a destroyed worker", async () => {
    const pair = createPlanPdfPair();
    documents.set("broken", { pages: 1, broken: true });
    documents.set("ok", { pages: 1 });
    stubPdfjs();
    const source = (key: string): PdfPageSource => ({
      key, url: async () => ({ url: key, bytes: 100 }), pair, renderText: "outlines",
    });
    const first = render(<Reader source={source("broken")} page={1} scale={1} />);
    await waitFor(() => expect(destroyed).toEqual(["broken"]));
    const worker = getDocument.mock.calls[0][0].worker;
    expect(worker.destroy).toHaveBeenCalledOnce();
    first.rerender(<Reader source={source("ok")} page={1} scale={1} />);
    await waitFor(() => expect(renders).toHaveLength(1));
    expect(getDocument.mock.calls[1][0].worker).not.toBe(worker);
  });

  it("shares the opening PDF only for that copy until the last text reading finishes", async () => {
    const gate = Promise.withResolvers<void>();
    documents.set("plans.pdf", { pages: 2, opened: gate.promise });
    documents.set("revision.pdf", { pages: 2 });
    stubPdfjs();
    const { rerender } = render(<Reader source={sourceOf("plans.pdf")} page={1} scale={1} />);
    await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(1));
    const acquire = state!.borrowText!;
    expect(await acquire("revision.pdf")).toBeNull();
    const pending = acquire("plans.pdf");
    gate.resolve();
    await settle();
    const first = await pending;
    const second = await acquire("plans.pdf");
    expect(first?.task).toBe(getDocument.mock.results[0].value);
    expect(second?.task).toBe(first?.task);
    expect(getDocument).toHaveBeenCalledTimes(1);
    rerender(<Reader source={sourceOf("revision.pdf")} page={1} scale={1} />);
    await settle();
    expect(await acquire("plans.pdf")).toBeNull();
    first!.release();
    first!.release();
    expect(destroyed).toEqual([]);
    second!.release();
    expect(destroyed).toEqual(["plans.pdf"]);
  });

  it("releases a text search waiting on an abandoned opening even if pdf.js never settles", async () => {
    documents.set("lent.pdf", { pages: 1, opened: new Promise(() => {}) });
    stubPdfjs();
    const { unmount } = render(<Reader source={sourceOf("lent.pdf")} page={1} scale={1} />);
    await waitFor(() => expect(getDocument).toHaveBeenCalledTimes(1));
    const pending = state!.borrowText!("lent.pdf");
    unmount();
    expect(await pending).toBeNull();
    expect(destroyed).toEqual(["lent.pdf"]);
  });

  it("uses PDF glyph outlines only for comparisons, even when switching modes for the same file", async () => {
    documents.set("plans.pdf", { pages: 1 });
    stubPdfjs();
    const source = sourceOf("plans.pdf");
    const { rerender } = render(<Reader source={source} page={1} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    expect(getDocument).toHaveBeenLastCalledWith(expect.objectContaining({ useSystemFonts: true, disableFontFace: false }));
    rerender(<Reader source={{ ...source, renderText: "outlines" }} page={1} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    expect(getDocument).toHaveBeenLastCalledWith(expect.objectContaining({ useSystemFonts: false, disableFontFace: true }));
    expect(destroyed).toEqual(["plans.pdf"]);
  });

  it("keeps the document's layer reader across page turns and drops it on source change", async () => {
    documents.set("plans.pdf", { pages: 2 });
    documents.set("revision.pdf", { pages: 2 });
    stubPdfjs();
    const source = sourceOf("plans.pdf");
    const { rerender } = render(<Reader source={source} page={1} scale={1} />);
    await settle();
    const layers = state?.optionalContent;
    expect(layers).toBeTypeOf("function");
    rerender(<Reader source={source} page={2} scale={1} />);
    expect(state?.pdfPage).toBeNull();
    expect(state?.optionalContent).toBe(layers);
    await settle();
    expect(state?.optionalContent).toBe(layers);
    rerender(<Reader source={sourceOf("revision.pdf")} page={2} scale={1} />);
    expect(state?.optionalContent).toBeUndefined();
    await settle();
    expect(state?.optionalContent).toBeTypeOf("function");
    expect(state?.optionalContent).not.toBe(layers);
  });

  it("draws the asked page of a scanned plan, with no vector reading, at the screen's scale", async () => {
    documents.set("https://files.test/scan.pdf", { pages: 3 });
    stubPdfjs();
    render(<Reader source={sourceOf("https://files.test/scan.pdf")} page={2} scale={0.5} />);
    await settle();
    expect(renders.map(({ page }) => page)).toEqual([2]);
    expect(state).toMatchObject({ size: A3, pageCount: 3, loading: false, rendering: false, failure: null });
    expect(parseFloat(canvas().style.width)).toBeCloseTo(A3.width * 0.5, 6);
    expect(canvas().width).toBeGreaterThan(0);
  });

  it("gives a page turned by its /Rotate its turned size, and draws the canvas at it", async () => {
    documents.set("https://files.test/turned.pdf", { pages: 2, rotated: new Set([2]) });
    stubPdfjs();
    const { rerender } = render(<Reader source={sourceOf("https://files.test/turned.pdf")} page={1} scale={1} />);
    await settle();
    expect(state?.size).toEqual(A3);
    rerender(<Reader source={sourceOf("https://files.test/turned.pdf")} page={2} scale={1} />);
    await settle();
    expect(state?.size).toEqual({ width: A3.height, height: A3.width });
    expect([parseFloat(canvas().style.width), parseFloat(canvas().style.height)]).toEqual([A3.height, A3.width]);
    expect(canvas().width).toBeLessThan(canvas().height);
  });

  it("keeps the previous bitmap aligned while the sharp zoom is pending, then publishes the new pixels", async () => {
    const source = sourceOf("zoom.pdf");
    const pdf = { pages: 1, held: false };
    documents.set("zoom.pdf", pdf);
    stubPdfjs();
    const draw = vi.fn();
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({ drawImage: draw } as unknown as CanvasRenderingContext2D);
    try {
      const { rerender } = render(<Reader source={source} page={1} scale={1} />);
      await waitFor(() => expect(state?.painted).toBe(true));
      const firstWidth = canvas().width;
      pdf.held = true;
      rerender(<Reader source={source} page={1} scale={2} />);
      await waitFor(() => expect(renders).toHaveLength(2));
      expect(parseFloat(canvas().style.width)).toBeCloseTo(A3.width * 2);
      expect(canvas().width).toBe(firstWidth);
      expect(state?.painted).toBe(false);
      await act(async () => renders[1]!.release());
      expect(canvas().width).toBe(Math.floor(2 * A3.width));
      expect(draw).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 0);
      expect(state?.painted).toBe(true);
    } finally {
      context.mockRestore();
    }
  });

  it("stays under the pixel ceiling at a deep zoom", async () => {
    documents.set("https://files.test/a0.pdf", { pages: 1 });
    stubPdfjs();
    render(<Reader source={sourceOf("https://files.test/a0.pdf")} page={1} scale={8} />);
    await settle();
    // Review of PR 2 (written before the fix): both dimensions rounded up made 4,871 × 3,445 = 16,780,595 pixels.
    expect(canvas().width * canvas().height).toBeLessThanOrEqual(PDF_MAX_CANVAS_PIXELS);
    expect(canvas().width).toBeGreaterThan(4_800);
    expect(parseFloat(canvas().style.width)).toBeCloseTo(A3.width * 8, 6);
  });

  it("stops the render and the document of a source changed mid-render, and never paints the old one", async () => {
    documents.set("https://files.test/a.pdf", { pages: 1, held: true });
    documents.set("https://files.test/b.pdf", { pages: 1 });
    stubPdfjs();
    const { rerender } = render(<Reader source={sourceOf("https://files.test/a.pdf")} page={1} scale={1} />);
    await settle();
    expect(renders).toHaveLength(1);
    expect(state).toMatchObject({ rendering: true, painted: false });
    const first = renders[0]!;

    rerender(<Reader source={sourceOf("https://files.test/b.pdf")} page={1} scale={1} />);
    await settle();
    expect(first.cancelled).toBe(true);
    expect(destroyed).toEqual(["https://files.test/a.pdf"]);
    expect(renders.at(-1)).toMatchObject({ url: "https://files.test/b.pdf", page: 1, settled: true });
    expect(state).toMatchObject({ failure: null, rendering: false, painted: true });

    // The old render answering late changes nothing.
    first.release();
    await settle();
    expect(state).toMatchObject({ failure: null, rendering: false });
    expect(renders.filter(({ url }) => url === "https://files.test/a.pdf")).toHaveLength(1);
  });

  // Review of PR 2 (written before the fix): from page 1 of A to page 1 of B at another scale, B without an address,
  // the hook rendered A again at the new scale, left its canvas painted and reported « rendering » with the failure.
  it("never draws, keeps or reports the previous plan once another source is requested", async () => {
    documents.set("https://files.test/a.pdf", { pages: 1 });
    stubPdfjs();
    const { rerender } = render(<Reader source={sourceOf("https://files.test/a.pdf")} page={1} scale={1} />);
    await settle();
    expect(renders).toHaveLength(1);

    rerender(<Reader source={sourceOf(null, "piece-b")} page={1} scale={2} />);
    await settle();
    expect(renders).toHaveLength(1);
    expect([canvas().width, canvas().height]).toEqual([0, 0]);
    expect(state).toMatchObject({ failure: "unavailable", rendering: false, size: null, pageCount: null, loading: false });
  });

  // Review of PR 2 (written before the fix): a crop of 0.0005 × 10,000 points gave a 1 × 18,317,868 canvas (the short side
  // floored to zero, then raised to one).
  it("stays under the pixel ceiling for a page cropped to a sliver", async () => {
    documents.set("https://files.test/sliver.pdf", { pages: 1, size: { width: 0.0005, height: 10_000 } });
    stubPdfjs();
    render(<Reader source={sourceOf("https://files.test/sliver.pdf")} page={1} scale={2_000} />);
    await settle();
    expect(canvas().width * canvas().height).toBeLessThanOrEqual(PDF_MAX_CANVAS_PIXELS);
    expect(canvas().width * canvas().height).toBeGreaterThan(0);
  });

  // Review of PR 2 (written before the fix): a page change that cancelled a pending render, to a page the plan does not
  // have, reported « page_missing » with « rendering » still true.
  it("never reports a failure with a render in progress", async () => {
    documents.set("https://files.test/a.pdf", { pages: 2, held: true });
    stubPdfjs();
    const { rerender } = render(<Reader source={sourceOf("https://files.test/a.pdf")} page={1} scale={1} />);
    await settle();
    expect(state?.rendering).toBe(true);
    rerender(<Reader source={sourceOf("https://files.test/a.pdf")} page={5} scale={1} />);
    await settle();
    expect(renders[0]!.cancelled).toBe(true);
    expect(state).toMatchObject({ failure: "page_missing", rendering: false });
  });

  it("clears the canvas and says so for bytes without an address, then for a page the plan does not have", async () => {
    documents.set("https://files.test/a.pdf", { pages: 2 });
    stubPdfjs();
    const { rerender } = render(<Reader source={sourceOf("https://files.test/a.pdf")} page={1} scale={1} />);
    await settle();
    expect(canvas().width).toBeGreaterThan(0);

    rerender(<Reader source={sourceOf(null, "piece-without-copy")} page={1} scale={1} />);
    await settle();
    expect(state?.failure).toBe("unavailable");
    expect([canvas().width, canvas().height]).toEqual([0, 0]);

    rerender(<Reader source={sourceOf("https://files.test/a.pdf")} page={5} scale={1} />);
    await settle();
    expect(state).toMatchObject({ failure: "page_missing", size: null, loading: false });
    expect([canvas().width, canvas().height]).toEqual([0, 0]);
  });

  it("publishes a failed document or page only for its own PDF request", async () => {
    documents.set("https://files.test/one-page.pdf", { pages: 1 });
    stubPdfjs();
    const source = sourceOf("https://files.test/one-page.pdf");
    const missing = sourceOf(null, "missing-copy");
    const seen: PdfPageState[] = [];
    function Observe(props: { source: PdfPageSource; page: number }) {
      const canvas = useRef<HTMLCanvasElement>(null);
      const result = usePdfPage({ ...props, scale: 1, canvas });
      useEffect(() => { seen.push(result); });
      return <canvas ref={canvas} />;
    }
    const { rerender } = render(<Observe source={missing} page={1} />);
    await settle();
    expect(seen.at(-1)).toHaveProperty("currentFailure", "unavailable");
    seen.length = 0;
    rerender(<Observe source={source} page={2} />);
    await settle();
    expect(seen[0]).toHaveProperty("currentFailure", null);
    expect(seen.at(-1)).toHaveProperty("currentFailure", "page_missing");
    seen.length = 0;
    rerender(<Observe source={source} page={1} />);
    await settle();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((value) => value?.currentFailure === null)).toBe(true);
  });

  // Measured on a fictional A0 of 8.6 MB (2026-12-09): the detail of a poste resolves each poste's plan again, so its source
  // went null between two postes on the same plan; the document was destroyed, then downloaded and parsed again.
  it("keeps the document while no source is given, draws from it again for the same key, and lets another key replace it", async () => {
    documents.set("https://files.test/a.pdf", { pages: 2 });
    documents.set("https://files.test/b.pdf", { pages: 1 });
    stubPdfjs();
    const a = sourceOf("https://files.test/a.pdf");
    const { rerender, unmount } = render(<Reader source={a} page={1} scale={1} />);
    await settle();
    expect(renders).toHaveLength(1);

    // Between two postes: nothing is shown, nothing of the plan is reported, the canvas is empty.
    rerender(<Reader source={null} page={1} scale={1} />);
    await settle();
    expect([canvas().width, canvas().height]).toEqual([0, 0]);
    expect(state).toMatchObject({ size: null, pageCount: null, painted: false, failure: null });
    expect(destroyed).toEqual([]);

    // The next poste on the same bytes: drawn again from the document kept, on the page it asks.
    rerender(<Reader source={sourceOf("https://files.test/a.pdf")} page={2} scale={1} />);
    await settle();
    expect(getDocument).toHaveBeenCalledOnce();
    expect(renders.map(({ url, page }) => `${url}#${page}`)).toEqual(["https://files.test/a.pdf#1", "https://files.test/a.pdf#2"]);
    expect(state).toMatchObject({ pageCount: 2, painted: true });

    rerender(<Reader source={null} page={1} scale={1} />);
    await settle();
    rerender(<Reader source={sourceOf("https://files.test/b.pdf")} page={1} scale={1} />);
    await settle();
    expect(destroyed).toEqual(["https://files.test/a.pdf"]);
    expect(state).toMatchObject({ pageCount: 1, painted: true });

    unmount();
    await left();
    expect(destroyed).toEqual(["https://files.test/a.pdf", "https://files.test/b.pdf"]);
  });

  it("asks for nothing while no source is given", async () => {
    stubPdfjs();
    render(<Reader source={null} page={1} scale={1} />);
    await settle();
    expect(getDocument).not.toHaveBeenCalled();
    expect(state).toMatchObject({ size: null, pageCount: null, loading: false, failure: null });
  });

  // A crashed tab on a fictional A0 (pdf-bench, 2026-12-09): a zoom drew the page off-screen, then copied it onto the
  // canvas shown, three bitmaps of up to 64 MB at once.
  it("draws a zoom on the spare canvas and swaps it in once complete, emptying the canvas drawn before", async () => {
    const source = sourceOf("zoom.pdf");
    const pdf = { pages: 1, held: false };
    documents.set("zoom.pdf", pdf);
    stubPdfjs();
    const { rerender } = render(<Sheet source={source} page={1} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    const [front, spare] = [byId("page"), byId("spare")];
    expect(state?.drawnCanvas.current).toBe(front);
    pdf.held = true;
    rerender(<Sheet source={source} page={1} scale={2} />);
    await waitFor(() => expect(renders).toHaveLength(2));
    expect(renders[1]!.params.canvas).toBe(spare);
    // Until then the page drawn stays, stretched to the new scale.
    expect([front.hidden, spare.hidden]).toEqual([false, true]);
    expect(front.width).toBe(Math.floor(A3.width));
    expect(parseFloat(front.style.width)).toBeCloseTo(A3.width * 2);
    expect(parseFloat(spare.style.width)).toBeCloseTo(A3.width * 2);
    expect(state?.painted).toBe(false);

    await act(async () => renders[1]!.release());
    expect([front.hidden, spare.hidden]).toEqual([true, false]);
    expect([front.width, front.height]).toEqual([0, 0]);
    expect(spare.width).toBe(Math.floor(2 * A3.width));
    expect(state?.drawnCanvas.current).toBe(spare);
    expect(state?.painted).toBe(true);

    // The next zoom draws on the first canvas again; another page starts on it, the spare emptied.
    rerender(<Sheet source={source} page={1} scale={3} />);
    await waitFor(() => expect(renders).toHaveLength(3));
    expect(renders[2]!.params.canvas).toBe(front);
    rerender(<Sheet source={null} page={1} scale={3} />);
    await settle();
    expect(renders[2]!.cancelled).toBe(true);
    expect([front.hidden, spare.hidden, front.width, spare.width]).toEqual([false, true, 0, 0]);
  });

  it("empties its canvases when it leaves the page", async () => {
    documents.set("https://files.test/a.pdf", { pages: 1 });
    stubPdfjs();
    const { unmount } = render(<Sheet source={sourceOf("https://files.test/a.pdf")} page={1} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    const front = byId("page");
    expect(front.width).toBeGreaterThan(0);
    unmount();
    expect([front.width, front.height]).toEqual([0, 0]);
  });

  it("records the bounds of the page's operations on its first render, and again after a bring stopped it part way", async () => {
    const source = sourceOf("bounds.pdf");
    const pdf = { pages: 1, held: true };
    documents.set("bounds.pdf", pdf);
    stubPdfjs();
    const bases = () => renders.filter(({ params }) => params.transform === undefined);
    const { rerender } = render(<Sheet source={source} page={1} scale={1} />);
    await waitFor(() => expect(bases()).toHaveLength(1));
    // The first render records, fitted under the ceiling as it is: the first zoom's tile need not wait for its sharp page.
    expect(bases()[0]!.params.recordOperations).toBe(true);
    const proxy = proxies.get("bounds.pdf#1")!;
    // A bring before it completes: what it recorded of part of the page is forgotten, and the next render records again.
    rerender(<Sheet source={source} page={1} scale={2} />);
    expect(bases()[0]!.cancelled).toBe(true);
    expect(proxy.recordedBBoxes).toBeNull();
    await waitFor(() => expect(bases()).toHaveLength(2));
    expect(bases()[1]!.params.recordOperations).toBe(true);
    await act(async () => bases()[1]!.release());
    expect(proxy.recordedBBoxes).toMatchObject({ partial: false });
    // Kept in fractions of the page, the bounds serve every later zoom: none records them again.
    rerender(<Sheet source={source} page={1} scale={3} />);
    await waitFor(() => expect(bases()).toHaveLength(3));
    expect(bases()[2]!.params.recordOperations).toBe(false);
    await act(async () => bases()[2]!.release());
    expect(proxy.recordedBBoxes).toMatchObject({ partial: false });
  });

  it("draws the part shown sharp past the ceiling, keeps it for a pan inside its margin, and keeps it shown until the next is drawn", async () => {
    const source = sourceOf("deep.pdf");
    const pdf = { pages: 1, held: false };
    documents.set("deep.pdf", pdf);
    stubPdfjs();
    const { rerender } = render(<Sheet source={source} page={1} scale={8} offset={{ x: -2000, y: -1500 }} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    await wait(150);
    const [tile, spareTile] = [byId("tile"), byId("spare-tile")];
    expect(tileRenders()).toHaveLength(1);
    // The page past its ceiling recorded its bounds on its first render: the tile runs only what reaches it.
    const first = tileRenders()[0]!.params;
    expect(first.canvas).toBe(tile);
    expect(first.operationsFilter).toEqual(expect.any(Function));
    expect(tile.hidden).toBe(false);
    expect(tile.width * tile.height).toBeLessThanOrEqual(4 * 1024 * 1024);

    rerender(<Sheet source={source} page={1} scale={8} offset={{ x: -2030, y: -1480 }} />);
    await wait(150);
    expect(tileRenders()).toHaveLength(1);

    pdf.held = true;
    rerender(<Sheet source={source} page={1} scale={8} offset={{ x: -3500, y: -1500 }} />);
    await wait(150);
    expect(tileRenders()).toHaveLength(2);
    expect(tileRenders()[1]!.params.canvas).toBe(spareTile);
    expect([tile.hidden, spareTile.hidden]).toEqual([false, true]);
    expect(tile.width).toBeGreaterThan(0);
    await act(async () => tileRenders()[1]!.release());
    expect([tile.hidden, spareTile.hidden]).toEqual([true, false]);
    // The old sharp area is already on the spare canvas. A reversal during
    // debounce must recover it synchronously, without re-running any PDF operations.
    expect(tile.width * tile.height).toBeGreaterThan(0);
    rerender(<Sheet source={source} page={1} scale={8} offset={{ x: -5000, y: -1500 }} />);
    rerender(<Sheet source={source} page={1} scale={8} offset={{ x: -2000, y: -1500 }} />);
    expect([tile.hidden, spareTile.hidden]).toEqual([false, true]);
    rerender(<Sheet source={source} page={1} scale={8} offset={{ x: -3500, y: -1500 }} />);
    expect([tile.hidden, spareTile.hidden]).toEqual([true, false]);
    await wait(150);
    expect(tileRenders()).toHaveLength(2);
    rerender(<Sheet source={source} page={1} scale={4} offset={{ x: -1000, y: -750 }} />);
    expect([tile.width, tile.height]).toEqual([0, 0]);
  });

  it("releases the previous area on a touch device, including on a page change", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(any-pointer: coarse)" }));
    documents.set("touch.pdf", { pages: 2 });
    stubPdfjs();
    const source = sourceOf("touch.pdf");
    const area = (page: number, x: number) => <Sheet source={source} page={page} scale={8} offset={{ x, y: -1500 }} />;
    const { rerender } = render(area(1, -2000));
    const [tile, spare] = [byId("tile"), byId("spare-tile")];
    await waitFor(() => expect(tile.hidden).toBe(false));
    rerender(area(1, -3500));
    await waitFor(() => expect(spare.hidden).toBe(false));
    expect(tile.width).toBe(0);
    rerender(area(1, -2000));
    await waitFor(() => expect(tile.hidden).toBe(false));
    expect(spare.width).toBe(0);
    expect(tileRenders()).toHaveLength(3);
    rerender(area(2, -2000));
    await waitFor(() => expect(tile.width + spare.width).toBe(0));
  });

  // Review of the plan viewer's branch (2026-12-09): the vector viewer shows a message first and mounts its canvases with
  // the page; tiles bound once, on the first render, never drew at 8×.
  it("draws the tile of canvases mounted after the reader", async () => {
    documents.set("late.pdf", { pages: 1 });
    stubPdfjs();
    const source = sourceOf("late.pdf");
    const { rerender } = render(<Sheet source={source} page={null} scale={8} offset={{ x: -2000, y: -1500 }} mounted={false} />);
    await settle();
    rerender(<Sheet source={source} page={1} scale={8} offset={{ x: -2000, y: -1500 }} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    await wait(150);
    expect(tileRenders()).toHaveLength(1);
    expect(tileRenders()[0]!.params.canvas).toBe(byId("tile"));
    expect(byId("tile").hidden).toBe(false);
  });

  it("draws the page on its canvas when the canvas is mounted after the page is read", async () => {
    documents.set("later.pdf", { pages: 1 });
    stubPdfjs();
    const source = sourceOf("later.pdf");
    const { rerender } = render(<Sheet source={source} page={1} scale={1} mounted={false} />);
    await settle();
    expect(state).toMatchObject({ size: A3, painted: false });
    rerender(<Sheet source={source} page={1} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    expect(byId("page").width).toBeGreaterThan(0);
    expect(renders).toHaveLength(1);
  });

  // Re-check of the plan viewer's branch (2026-12-09): a load that failed was let go by nothing once settled.
  it("lets a load that failed go at once, and once, even when another key had stopped it", async () => {
    documents.set("broken.pdf", { pages: 1, broken: true });
    stubPdfjs();
    const { unmount } = render(<Sheet source={sourceOf("broken.pdf")} page={1} scale={1} />);
    await waitFor(() => expect(state?.failure).toBe("load_failed"));
    expect(destroyed).toEqual(["broken.pdf"]);
    unmount();
    await left();
    expect(destroyed).toEqual(["broken.pdf"]);

    const gate = Promise.withResolvers<void>();
    documents.set("slow-broken.pdf", { pages: 1, broken: true, opened: gate.promise });
    documents.set("next.pdf", { pages: 1 });
    stubPdfjs();
    const { rerender } = render(<Sheet source={sourceOf("slow-broken.pdf")} page={1} scale={1} />);
    await settle();
    rerender(<Sheet source={sourceOf("next.pdf")} page={1} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    await act(async () => gate.resolve());
    await settle();
    expect(destroyed.filter((url) => url === "slow-broken.pdf")).toHaveLength(1);
  });

  // Review of the plan viewer's branch (2026-12-09): pdf.js keeps the bounds a page recorded on its proxy, which the
  // document keeps, after cleanup(): 2.4 MiB for a page of 634,000 operations, for each page visited.
  it("forgets the bounds a page recorded once another page is painted", async () => {
    documents.set("pages.pdf", { pages: 2 });
    stubPdfjs();
    const source = sourceOf("pages.pdf");
    const { rerender } = render(<Sheet source={source} page={1} scale={8} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    expect(proxies.get("pages.pdf#1")!.recordedBBoxes).toMatchObject({ partial: false });
    rerender(<Sheet source={source} page={2} scale={8} />);
    await waitFor(() => expect(renders).toHaveLength(2));
    await waitFor(() => expect(state?.painted).toBe(true));
    expect(proxies.get("pages.pdf#1")!.recordedBBoxes).toBeNull();
    expect(proxies.get("pages.pdf#2")!.recordedBBoxes).toMatchObject({ partial: false });
  });

  // Final check of the plan viewer's branch (2026-12-09): on a screen of one pixel per CSS pixel, a page turned to from its
  // preview was painted with no bounds of its operations, and its first deep zoom waited for its whole page before its tile.
  it("records the bounds of a page shown from its preview, drawn again hidden once the view rests", async () => {
    const pdf = { pages: 2, held: false };
    documents.set("turn.pdf", pdf);
    stubPdfjs();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: vi.fn() } as unknown as CanvasRenderingContext2D);
    const source = sourceOf("turn.pdf");
    const { rerender } = render(<Sheet source={source} page={1} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    // Page 2 drawn ahead with the pixels of the page fitted, as on a screen at 1 ×.
    const preview = document.createElement("canvas");
    [preview.width, preview.height] = [byId("page").width, byId("page").height];
    vi.spyOn(PdfPagePreviews.prototype, "take").mockImplementation((number) => (number === 2 ? preview : null));
    pdf.held = true;
    const drawn = renders.length;
    rerender(<Sheet source={source} page={2} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    expect(renders).toHaveLength(drawn);
    expect(proxies.get("turn.pdf#2")!.recordedBBoxes).toBeNull();
    // Once the view rests, the page is drawn again on the spare canvas, recording; the preview stays shown meanwhile.
    await wait(200);
    expect(renders).toHaveLength(drawn + 1);
    const hidden = renders.at(-1)!;
    expect(hidden).toMatchObject({ page: 2, params: { recordOperations: true } });
    expect(hidden.params.canvas).toBe(byId("spare"));
    expect([byId("page").hidden, byId("spare").hidden]).toEqual([false, true]);
    expect(state?.painted).toBe(true);
    await act(async () => hidden.release());
    expect(proxies.get("turn.pdf#2")!.recordedBBoxes).toMatchObject({ partial: false });
    // The first deep zoom's tile goes without waiting for its sharp page.
    rerender(<Sheet source={source} page={2} scale={8} offset={{ x: -2000, y: -1500 }} />);
    await wait(150);
    expect(tileRenders()).toHaveLength(1);
    expect(tileRenders()[0]!.params.operationsFilter).toEqual(expect.any(Function));
  });

  it("lets the page painted last and its bounds go when another source is asked, even one that fails to load", async () => {
    documents.set("painted.pdf", { pages: 1 });
    documents.set("broken.pdf", { pages: 1, broken: true });
    stubPdfjs();
    const { rerender } = render(<Sheet source={sourceOf("painted.pdf")} page={1} scale={8} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    expect(proxies.get("painted.pdf#1")!.recordedBBoxes).toMatchObject({ partial: false });
    rerender(<Sheet source={sourceOf("broken.pdf")} page={1} scale={8} />);
    await waitFor(() => expect(state?.failure).toBe("load_failed"));
    expect(proxies.get("painted.pdf#1")!.recordedBBoxes).toBeNull();
  });

  // Review of the plan viewer's branch (2026-12-09): a document still downloading was destroyed when its source went null
  // between two postes, and downloaded again for the same key; StrictMode did the same on mount.
  it("keeps a document still loading while no source is given, and lets another key stop it", async () => {
    let open = () => undefined as void;
    documents.set("slow.pdf", { pages: 1, opened: new Promise<void>((resolve) => { open = resolve; }) });
    documents.set("other.pdf", { pages: 1 });
    stubPdfjs();
    const { rerender } = render(<Reader source={sourceOf("slow.pdf")} page={1} scale={1} />);
    await settle();
    expect(getDocument).toHaveBeenCalledOnce();
    rerender(<Reader source={null} page={1} scale={1} />);
    await settle();
    rerender(<Reader source={sourceOf("slow.pdf")} page={1} scale={1} />);
    await settle();
    expect(state).toMatchObject({ loading: true, painted: false });
    expect(getDocument).toHaveBeenCalledOnce();
    expect(destroyed).toEqual([]);
    await act(async () => open());
    await settle();
    expect(state).toMatchObject({ loading: false, painted: true });
    expect(renders).toHaveLength(1);

    let openAgain = () => undefined as void;
    documents.set("slow.pdf", { pages: 1, opened: new Promise<void>((resolve) => { openAgain = resolve; }) });
    rerender(<Reader source={sourceOf("other.pdf")} page={1} scale={1} />);
    await settle();
    rerender(<Reader source={sourceOf("slow.pdf")} page={1} scale={1} />);
    await settle();
    rerender(<Reader source={null} page={1} scale={1} />);
    await settle();
    rerender(<Reader source={sourceOf("other.pdf")} page={1} scale={1} />);
    await settle();
    // The load of « slow » no longer asked is stopped; the one of « other » shown.
    expect(destroyed).toEqual(["slow.pdf", "other.pdf", "slow.pdf"]);
    expect(state).toMatchObject({ painted: true, pageCount: 1 });
    openAgain();
  });

  it("loads a document once under StrictMode, and lets it go when the reader leaves", async () => {
    let open = () => undefined as void;
    documents.set("strict.pdf", { pages: 1, opened: new Promise<void>((resolve) => { open = resolve; }) });
    stubPdfjs();
    const { unmount } = render(<StrictMode><Reader source={sourceOf("strict.pdf")} page={1} scale={1} /></StrictMode>);
    await settle();
    expect(getDocument).toHaveBeenCalledOnce();
    expect(destroyed).toEqual([]);
    await act(async () => open());
    await settle();
    expect(state).toMatchObject({ painted: true });
    unmount();
    await left();
    expect(destroyed).toEqual(["strict.pdf"]);
  });

  // Review of the plan viewer's branch (2026-12-09): at 4×, 8× and 16× the page past its ceiling keeps its pixels, yet each
  // zoom reserved two of its bitmaps and dropped the page drawn ahead, drawn again three times.
  it("reserves nothing for a zoom that keeps the pixels of the page past its ceiling", async () => {
    documents.set("capped.pdf", { pages: 2 });
    stubPdfjs();
    const pause = vi.spyOn(PdfPagePreviews.prototype, "pause");
    const source = sourceOf("capped.pdf");
    const { rerender } = render(<Sheet source={source} page={1} scale={8} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    const base = byId("page").width * byId("page").height * 4;
    const baseRenders = renders.filter(({ params }) => params.transform === undefined).length;
    pause.mockClear();
    rerender(<Sheet source={source} page={1} scale={16} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    expect(renders.filter(({ params }) => params.transform === undefined)).toHaveLength(baseRenders);
    expect(pause.mock.calls.filter(([bytes]) => bytes !== undefined && bytes >= 2 * base)).toEqual([]);
  });

  it("draws the sharper page and the tile once the member's gesture ends", async () => {
    documents.set("held.pdf", { pages: 1 });
    stubPdfjs();
    const source = sourceOf("held.pdf");
    const { rerender } = render(<Sheet source={source} page={1} scale={1} />);
    await waitFor(() => expect(state?.painted).toBe(true));
    act(() => state!.holdBackground(true));
    rerender(<Sheet source={source} page={1} scale={8} offset={{ x: -2000, y: -1500 }} />);
    await wait(300);
    const waiting = state!.pendingDetail?.();
    expect(waiting).toBeDefined();
    // Neither the sharper page nor the tile, which the bounds recorded on the first render let go without it.
    expect(renders).toHaveLength(1);
    act(() => state!.holdBackground(false));
    await waitFor(() => expect(state?.painted).toBe(true));
    await expect(waiting).resolves.toBe(true);
    expect(state!.pendingDetail?.()).toBeUndefined();
    expect(renders.filter(({ params }) => params.transform === undefined)).toHaveLength(2);
    expect(tileRenders()).toHaveLength(1);
  });

  it("keeps the base canvas under the touch device's ceiling", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(any-pointer: coarse)" }));
    documents.set("https://files.test/a0.pdf", { pages: 1 });
    stubPdfjs();
    render(<Reader source={sourceOf("https://files.test/a0.pdf")} page={1} scale={8} />);
    await settle();
    expect(canvas().width * canvas().height).toBeLessThanOrEqual(PDF_TOUCH_MAX_CANVAS_PIXELS);
    expect(canvas().width * canvas().height).toBeGreaterThan(PDF_TOUCH_MAX_CANVAS_PIXELS * 0.99);
  });
});
