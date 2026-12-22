// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

import { EstimatePdfRefusal } from "./commercial-pdf-refusal";
import { prepareCommercialPdfThread, renderCommercialPdf, setCommercialPdfThreadFactory } from "./commercial-pdf-thread-server";
import { layOutPdfInProcess, sourceWorkerThread } from "./commercial-pdf-thread.test-utils";
import type { CommercialPdfInput } from "./commercial-pdf-work";

function offer(lines: number, terms = "Clause fictive."): CommercialPdfInput {
  return {
    contract: {
      schemaVersion: 1,
      version: { id: "44444444-4444-4444-8444-444444444444", tenantId: "22222222-2222-4222-8222-222222222222",
        projectId: "33333333-3333-4333-8333-333333333333", number: 1, contentRevision: 1, calcEngineVersion: 1,
        dateDevis: "2026-10-13", validiteJours: 45, currency: "EUR", contractorRole: "principal", taxRateBp: 2000 },
      project: { name: "Chantier fictif", reference: null, estimateReference: "FICTIF_V1", clientName: "Client fictif", siteAddress: null },
      issuer: { userId: "11111111-1111-4111-8111-111111111111", displayName: "Émetteur fictif", displayRole: null, phone: null, email: null },
      company: { name: "Société fictive", tagline: "Plomberie fictive", address: { street: "1 rue Fictive", postalCode: "75000", city: "Paris" },
        registeredOffice: { street: "1 rue Fictive", postalCode: "75000", city: "Paris" }, phone: { landline: "01 00 00 00 00", mobile: "06 00 00 00 00" },
        legal: { siret: "000", vat: "FR000" } },
      rows: Array.from({ length: lines }, (_, position) => ({ kind: "line" as const,
        id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(position).padStart(12, "0")}`, parentId: null, position, depth: 0,
        title: `Ligne fictive ${position + 1}`, quantity: 1, unit: "u", unitSaleHtCents: 100, saleHtCents: 100 })),
      totals: { saleHtCents: lines * 100, taxCents: lines * 20, calculatedTtcCents: lines * 120, payableTtcCents: lines * 120,
        roundingAdjustmentCents: 0 },
      exclusions: null,
    },
    layout: { preset: "client_detailed", detailLevel: "lines", priceMode: "unit_and_total", density: "standard", showNumbering: true,
      showSectionSubtotals: true, conditionsPlacement: "auto", includeTerms: true },
    terms: { templateId: "88888888-8888-4888-8888-888888888888", title: "CGV fictives", body: terms, version: 1,
      legalReviewedAt: "2026-10-01T12:00:00.000Z", capturedAt: "2026-10-13T12:00:00.000Z" },
    templateA: true,
  };
}

describe("commercial PDF thread", () => {
  afterEach(() => {
    vi.useRealTimers();
    setCommercialPdfThreadFactory(null);
  });

  it("lays out offers in one worker thread, with the same bytes, while this process keeps answering", async () => {
    layOutPdfInProcess();
    const [first, second] = [await renderCommercialPdf(offer(3)), await renderCommercialPdf(offer(400))];

    const start = vi.fn(sourceWorkerThread);
    setCommercialPdfThreadFactory(start);
    prepareCommercialPdfThread();
    // The thread has loaded react-pdf: only the layouts are measured below.
    expect(await renderCommercialPdf(offer(3))).toEqual(first);
    let ticks = 0;
    const ticking = setInterval(() => { ticks++; }, 5);
    const answers = await Promise.all([renderCommercialPdf(offer(400)), renderCommercialPdf(offer(3))]);
    clearInterval(ticking);

    expect(answers).toEqual([second, first]);
    expect(ticks).toBeGreaterThan(10);
    expect(start).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("carries a refusal and its message out of the thread, and serves the next offer", async () => {
    setCommercialPdfThreadFactory(sourceWorkerThread);
    const refused = renderCommercialPdf(offer(1, "Ligne de clause.\n".repeat(400)));
    await expect(refused).rejects.toBeInstanceOf(EstimatePdfRefusal);
    await expect(refused).rejects.toThrow("Les CGV dépassent une page A4");
    const invalid = renderCommercialPdf({ ...offer(1), contract: { schemaVersion: 9 } as never });
    await expect(invalid).rejects.toThrow();
    await expect(invalid).rejects.not.toBeInstanceOf(EstimatePdfRefusal);
    expect((await renderCommercialPdf(offer(1))).subarray(0, 5).toString()).toBe("%PDF-");
  }, 60_000);

  it("fails the waiting offers when the thread dies, and starts another for the next one", async () => {
    const threads: ReturnType<typeof sourceWorkerThread>[] = [];
    setCommercialPdfThreadFactory(() => {
      const thread = sourceWorkerThread();
      threads.push(thread);
      return thread;
    });
    const waiting = renderCommercialPdf(offer(1));
    await threads[0]!.worker.terminate();
    await expect(waiting).rejects.toThrow("s’est arrêté");
    expect((await renderCommercialPdf(offer(1))).subarray(0, 5).toString()).toBe("%PDF-");
    expect(threads).toHaveLength(2);
  }, 60_000);

  describe("over a thread the test answers for", () => {
    function answeredThread() {
      const answers: Array<(answer: { id: number; ok: false; refused: boolean; message: string }) => void> = [];
      const requests: number[] = [];
      const thread = { terminate: vi.fn(), holdProcess: vi.fn(), postMessage: ({ id }: { id: number }) => void requests.push(id),
        onAnswer: (listener: (typeof answers)[number]) => void answers.push(listener), onExit: () => undefined };
      const answer = (message: string) => answers[0]!({ id: requests.shift()!, ok: false, refused: false, message });
      return { thread, answer };
    }

    it("stops a thread left without an offer, never one that works, and holds the process only meanwhile", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { thread, answer } = answeredThread();
      setCommercialPdfThreadFactory(() => thread);
      prepareCommercialPdfThread();
      vi.advanceTimersByTime(50_000);
      expect(thread.holdProcess).toHaveBeenLastCalledWith(false);
      const working = renderCommercialPdf(offer(1));
      vi.advanceTimersByTime(100_000);
      expect(thread.terminate).not.toHaveBeenCalled();
      expect(thread.holdProcess).toHaveBeenLastCalledWith(true);
      answer("Erreur fictive.");
      await expect(working).rejects.toThrow("Erreur fictive.");
      expect(thread.holdProcess).toHaveBeenLastCalledWith(false);
      vi.advanceTimersByTime(60_000);
      expect(thread.terminate).toHaveBeenCalledTimes(1);
    });

    it("fails the offers of a layout that never ends, and starts another thread for the next one", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const [hung, next] = [answeredThread(), answeredThread()];
      const start = vi.fn().mockReturnValueOnce(hung.thread).mockReturnValueOnce(next.thread);
      setCommercialPdfThreadFactory(start);
      const first = renderCommercialPdf(offer(1));
      vi.advanceTimersByTime(90_000);
      const second = renderCommercialPdf(offer(1));
      const failed = Promise.allSettled([first, second]);
      vi.advanceTimersByTime(30_000);
      expect(await failed).toEqual([1, 2].map(() => ({ status: "rejected", reason: new Error("La mise en page du PDF n’a pas abouti dans le temps prévu.") })));
      expect(hung.thread.terminate).toHaveBeenCalledTimes(1);

      const served = renderCommercialPdf(offer(1));
      next.answer("Erreur fictive.");
      await expect(served).rejects.toThrow("Erreur fictive.");
      expect(start).toHaveBeenCalledTimes(2);
    });

    it("lets the freeze go on when no thread can start: only the offer reports it", async () => {
      setCommercialPdfThreadFactory(() => { throw new Error("Aucun fil disponible."); });
      expect(() => prepareCommercialPdfThread()).not.toThrow();
      await expect(renderCommercialPdf(offer(1))).rejects.toThrow("Aucun fil disponible.");
    });
  });
});
