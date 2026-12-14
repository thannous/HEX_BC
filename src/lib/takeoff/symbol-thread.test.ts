import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { toErrorResponse } from "@/lib/http/api-response";

import { fictionalSheets } from "./bench/count-pins/fiction";
import { countMarkPageFrames } from "./count-mark-geometry-server";
import { makeSymbolReader } from "./count-marks-symbol-reader-server";
import { identicalSymbolPages } from "./identical-symbols-pages";
import { denseFictionalSheet } from "./identical-symbols-dense.test-utils";
import { sharedBytes, toInstant } from "./symbol-thread-protocol";
import {
  MAX_SYMBOL_SEARCHES, openSymbolReader, SEARCH_ABORT_GRACE_MS, setSymbolThreadFactory, symbolSearchBusy, SymbolThread,
  takeSymbolSearchThread,
} from "./symbol-thread-server";
import { inProcessSymbolThread, sourceWorkerThread } from "./symbol-thread.test-utils";

// The symbol thread computes what the server's process computed before (count-marks-symbol-reader-server.ts,
// identical-symbols-pages.ts): the same results on the count bench's fictional sheets, read here in the test's process
// and there in a real worker thread. Fictional sheets only.

type Sheet = Awaited<ReturnType<typeof fictionalSheets>>[number];
let sheets: Sheet[];
let thread: SymbolThread;
const LONG = 60_000;
const normalised = (sheet: Sheet, box: { x0: number; y0: number; x1: number; y1: number }) => ({
  x0: box.x0 / sheet.size.width, y0: box.y0 / sheet.size.height, x1: box.x1 / sheet.size.width, y1: box.y1 / sheet.size.height,
});

beforeAll(async () => {
  setSymbolThreadFactory(sourceWorkerThread);
  thread = new SymbolThread(LONG);
  sheets = await fictionalSheets();
}, 30_000);

afterAll(() => {
  thread.terminate();
  setSymbolThreadFactory(null);
});

describe("symbol thread", () => {
  it("reads the pages' frames as the server's process did", async () => {
    for (const sheet of sheets) {
      const pages = [sheet.page, 99];
      expect(await thread.call("frames", { bytes: sharedBytes(sheet.bytes), pages, omitUnreadable: true }))
        .toEqual(await countMarkPageFrames(sheet.bytes, pages, { omitUnreadable: true }));
    }
  }, 60_000);

  it("finds the same copies of each example, drawn or scanned, as the reader in the server's process", async () => {
    let compared = 0;
    for (const sheet of sheets) {
      const [frame] = await countMarkPageFrames(sheet.bytes, [sheet.page]);
      for (const example of sheet.examples.slice(0, 2)) {
        const box = normalised(sheet, example.box);
        const target = { page: sheet.page, geometry: frame.geometry, answerId: "a", itemId: "i", fileId: "f", revision: "r" };
        const here = await makeSymbolReader({ bytes: sheet.bytes, ...frame }, box, performance.now() + LONG);
        const shared = sharedBytes(sheet.bytes);
        const there = await openSymbolReader(thread, { bytes: shared, key: "plan", ...frame }, box, performance.now() + LONG);
        expect(there === null).toBe(here === null);
        if (!here || !there) continue;
        const expected = await here({ ...target, bytes: sheet.bytes }, []);
        expect(await there.search({ ...target, bytes: shared, key: "plan" }, [])).toEqual(expected);
        await there.close();
        compared++;
      }
    }
    expect(compared).toBeGreaterThanOrEqual(sheets.length);
  }, 120_000);

  it("finds the same marks on successive sheets of one PDF, including a rotated sheet", async () => {
    const pdf = await PDFDocument.create({ updateMetadata: false });
    const first = sheets.find(sheet => sheet.support === "vector" && sheet.page === 1)!;
    const rotated = sheets.find(sheet => sheet.support === "vector" && sheet.rotation === 90)!;
    for (const sheet of [first, rotated, first]) {
      const source = await PDFDocument.load(sheet.bytes);
      const [copy] = await pdf.copyPages(source, [sheet.page - 1]);
      pdf.addPage(copy);
    }
    const bytes = sharedBytes(await pdf.save());
    const frames = await countMarkPageFrames(bytes, [1, 2, 3]);
    const box = normalised(first, first.examples[0].box);
    const stop = performance.now() + LONG;
    const isolated = await makeSymbolReader({ bytes, ...frames[0] }, box, stop);
    const shared = await openSymbolReader(thread, { bytes, key: "plan", ...frames[0], multiplePages: true }, box, stop);
    try {
      expect(isolated).not.toBeNull();
      expect(shared).not.toBeNull();
      expect(frames.map(f => f.geometry.rotation)).toEqual([0, 90, 0]);
      for (const frame of frames) {
        const target = { bytes, ...frame, answerId: "a", itemId: "i", fileId: "f", revision: "r" };
        const expected = await isolated!(target, []);
        if (frame.page !== 2) expect(expected.marks.length).toBeGreaterThan(0);
        expect(await shared!.search({ ...target, key: "plan" }, [])).toEqual(expected);
      }
    } finally {
      await shared?.close();
    }
  }, 60_000);

  it("answers « Symboles identiques » as the server's process did, asking it for the bytes once", async () => {
    const sheet = sheets[0];
    const pump = sheet.truth.find((pin) => pin.organ === "pompe")!;
    const request = { jobId: "f0000000-0000-4000-8000-000000000001", planFileId: "c0000000-0000-4000-8000-000000000001", page: 1,
      at: { x: pump.x / sheet.size.width, y: pump.y / sheet.size.height, tolerance: 0.0125 } };
    const here = await identicalSymbolPages().find("k", request, 1, performance.now() + LONG, new AbortController().signal,
      async () => sheet.bytes);
    let asked = 0;
    const bytes = async () => { asked++; return sharedBytes(sheet.bytes); };
    const call = () => thread.call("identical.find", { key: "k", request, page: 1, deadline: toInstant(performance.now() + LONG) },
      { callbacks: { bytes } });
    expect(here.status).toBe("vector");
    expect(await call()).toEqual(here);
    expect(await call()).toEqual(here);
    expect(asked).toBe(1);
  }, 60_000);

  it("stops a match whose request aborts, and keeps answering", async () => {
    const sheet = await denseFictionalSheet(130_000);
    const [frame] = await countMarkPageFrames(sheet.bytes, [1]);
    const [valve] = sheet.valves;
    const request = { jobId: "f0000000-0000-4000-8000-000000000001", planFileId: "c0000000-0000-4000-8000-000000000001", page: 1,
      box: { x0: (valve.x - 14) / frame.geometry.width, y0: (valve.y - 14) / frame.geometry.height,
        x1: (valve.x + 14) / frame.geometry.width, y1: (valve.y + 14) / frame.geometry.height } };
    const controller = new AbortController();
    const started = performance.now();
    const aborted = thread.call("identical.find", { key: "dense", request, page: 1, deadline: toInstant(performance.now() + LONG) },
      { signal: controller.signal, callbacks: { bytes: async () => sharedBytes(sheet.bytes) } });
    setTimeout(() => controller.abort(), 300);
    expect((await aborted).occurrences).toEqual([]);
    expect(performance.now() - started).toBeLessThan(5_000);
    expect((await thread.call("frames", { bytes: sharedBytes(sheet.bytes), pages: [1] }))).toEqual([frame]);
  }, 60_000);
});

describe("searches at once", () => {
  it(`gives a thread to ${MAX_SYMBOL_SEARCHES} searches at most, and to the next once one ends`, () => {
    const taken = Array.from({ length: MAX_SYMBOL_SEARCHES }, () => takeSymbolSearchThread());
    expect(taken.every(Boolean)).toBe(true);
    expect(new Set(taken.map((slot) => slot!.thread)).size).toBe(MAX_SYMBOL_SEARCHES);
    expect(takeSymbolSearchThread()).toBeNull();
    taken[0]!.release();
    taken[0]!.release();
    const next = takeSymbolSearchThread();
    expect(next?.thread).toBe(taken[0]!.thread);
    expect(takeSymbolSearchThread()).toBeNull();
    for (const slot of [next, ...taken.slice(1)]) slot!.release();
  });
});

describe("a search refused, a thread lost", () => {
  it("refuses a search beyond them with a French message to try again in a few seconds", async () => {
    const response = toErrorResponse(symbolSearchBusy());
    expect(response.status).toBe(503);
    expect((await response.json()).error).toMatchObject({ code: "SYMBOL_SEARCH_BUSY",
      message: "Le serveur termine une autre recherche de symboles. Relancez la recherche dans quelques secondes." });
  });

  it("fails the calls of a thread that stops, and starts another one for the next call", async () => {
    const exits: Array<(error: Error) => void> = [];
    setSymbolThreadFactory(() => ({ ...inProcessSymbolThread(), onExit: (listener) => { exits.push(listener); } }));
    const lost = new SymbolThread(LONG);
    const bytes = sharedBytes(sheets[0].bytes);
    const pending = lost.call("frames", { bytes, pages: [1] });
    exits[0](new Error("Mémoire du fil épuisée."));
    await expect(pending).rejects.toThrow("Mémoire du fil épuisée.");
    expect(await lost.call("frames", { bytes, pages: [1] })).toHaveLength(1);
    expect(exits).toHaveLength(2);
    lost.terminate();
  });
});

// Review of the thread (2026-12-09): reading a plan's structure cannot be interrupted, so an abandoned search held its
// slot until the read ended. A search's call that runs on after its abort stops the search's thread; « Symboles
// identiques »' shared thread is bounded the same way (its route's test).
describe("a search's call that runs on after its abort", () => {
  /** Threads busy with a plan's structure: they never answer. */
  function silentThreads() {
    const stopped: boolean[] = [];
    setSymbolThreadFactory(() => {
      const index = stopped.push(false) - 1;
      return { postMessage: () => undefined, on: () => undefined, onExit: () => undefined, terminate: () => { stopped[index] = true; } };
    });
    return stopped;
  }
  const bytes = () => sharedBytes(new Uint8Array([37, 80, 68, 70]));

  it("stops the search's thread once its grace ends, failing the call, and starts another for the next call", async () => {
    const stopped = silentThreads();
    const search = new SymbolThread(LONG, { abortGraceMs: 50 });
    const controller = new AbortController();
    const call = search.call("frames", { bytes: bytes(), pages: [1] }, { signal: controller.signal });
    controller.abort();
    expect(stopped).toEqual([false]);
    await expect(call).rejects.toThrow("Le fil de calcul des symboles a été arrêté.");
    expect(stopped).toEqual([true]);
    // A call already aborted when it is made is bounded the same way, in a thread of its own.
    await expect(search.call("frames", { bytes: bytes(), pages: [1] }, { signal: AbortSignal.abort() }))
      .rejects.toThrow("Le fil de calcul des symboles a été arrêté.");
    expect(stopped).toEqual([true, true]);
  });

  it("gives the searches' threads that grace", () => {
    expect(SEARCH_ABORT_GRACE_MS).toBeLessThanOrEqual(1_000);
  });
});
