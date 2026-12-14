"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { DisplaySendBlocker } from "@/lib/estimates/send-blocker-display";
import { fetchEstimateSendBlockers } from "@/lib/estimates/version-lifecycle-client";

type Scope = { versionId: string; updatedAt: string };
export type InitialDeliveryBlockers = Promise<(Scope & { blockers: DisplaySendBlocker[] }) | null>;
type Reading = Scope & { page?: InitialDeliveryBlockers; flags: DisplaySendBlocker[]; pdfReady: boolean };
const opened = new WeakSet<InitialDeliveryBlockers>();

/** A correction link belongs to the revision which supplied its title. The server
 * refresh after a PDF or a refused send can return a new revision or just new flags. */
export function useEstimateDeliveryBlockers(
  versionId: string, updatedAt: string, draft: boolean, initial?: InitialDeliveryBlockers
) {
  const [reading, setReading] = useState<Reading | null>(null);
  const [refusedFor, setRefusedFor] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const opening = useRef<InitialDeliveryBlockers | null>(null);
  const confirmPdf = useRef<string | null>(null);

  useEffect(() => {
    if (!draft) {
      confirmPdf.current = null;
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    // A cached page restored from history needs a fresh check. Only the synchronous
    // effect replay of this same mount can claim its initial promise twice.
    const page = initial && (!opened.has(initial) || opening.current === initial) ? initial : null;
    if (initial) opened.add(initial);
    opening.current = page;

    async function read() {
      await Promise.resolve();
      if (signal.aborted) return;
      opening.current = null;
      try {
        const prepared = page ? await Promise.resolve(page).catch(() => null) : null;
        if (signal.aborted) return;
        const flags = prepared?.versionId === versionId && prepared.updatedAt === updatedAt
          ? prepared.blockers
          : await fetchEstimateSendBlockers(versionId, updatedAt, signal);
        if (signal.aborted) return;
        // A PDF generated elsewhere on this page may also lift a refusal.
        if (flags.length === 0) setRefusedFor(null);
        const generated = confirmPdf.current === versionId;
        confirmPdf.current = null;
        setReading(previous => ({
          versionId, updatedAt, page: initial, flags,
          pdfReady: flags.length === 0 && (generated || Boolean(previous?.pdfReady &&
            previous.versionId === versionId && previous.updatedAt === updatedAt)),
        }));
      } catch {
        if (signal.aborted) return;
        confirmPdf.current = null;
        setReading(null);
      }
    }
    void read();
    return () => {
      controller.abort();
      active.current = null;
    };
  }, [draft, versionId, updatedAt, initial]);

  const beforeRefresh = useCallback((reason: "pdf" | "status" | "refused") => {
    active.current?.abort();
    setRefusedFor(reason === "refused" ? versionId : null);
    confirmPdf.current = reason === "pdf" ? versionId : null;
    setReading(null);
  }, [versionId]);

  const dismissNotice = useCallback(() => {
    confirmPdf.current = null;
    setRefusedFor(null);
    setReading(previous => previous?.pdfReady ? { ...previous, pdfReady: false } : previous);
  }, []);

  const current = draft && reading?.versionId === versionId && reading.updatedAt === updatedAt &&
    reading.page === initial ? reading : null;
  return {
    refused: draft && refusedFor === versionId,
    sendBlockers: current?.flags.length ? current.flags : null,
    notice: current?.pdfReady ? "PDF généré : le devis peut être marqué envoyé." : null,
    beforeRefresh, dismissNotice,
  };
}
