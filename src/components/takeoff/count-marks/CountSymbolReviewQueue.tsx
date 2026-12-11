"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import type { SymbolSearchResponse } from "@/lib/takeoff/count-marks-symbol-contracts";

type ReviewSheet = { answerId: string; page: number; plan: SymbolSearchResponse["report"]["plans"][number] };
const GuidingSymbols = createContext(false);
const ReviewQueue = createContext<{
  queue: ReviewSheet[] | null;
  preferredMarkId: string | null;
  zoom: number | null;
  setQueue: (sheets: ReviewSheet[] | null, preferredMarkId?: string) => void;
  setZoom: (zoom: number) => void;
} | null>(null);

export function CountSymbolReviewProvider({ itemId, children }: { itemId: string; children: ReactNode }) {
  const [review, setReview] = useState<{ itemId: string; sheets: ReviewSheet[]; preferredMarkId: string | null; zoom: number | null } | null>(null);
  const current = review?.itemId === itemId ? review : null;
  const setQueue = useCallback((sheets: ReviewSheet[] | null, preferredMarkId?: string) => {
    setReview((existing) => sheets ? { itemId, sheets, preferredMarkId: preferredMarkId ?? null,
      zoom: existing?.itemId === itemId ? existing.zoom : null } : null);
  }, [itemId]);
  const setZoom = useCallback((zoom: number) => {
    setReview((existing) => existing?.itemId === itemId && existing.zoom !== zoom ? { ...existing, zoom } : existing);
  }, [itemId]);
  useEffect(() => {
    setReview((current) => current && current.itemId !== itemId ? null : current);
  }, [itemId]);
  return <GuidingSymbols.Provider value={Boolean(current?.sheets.length)}>
    <ReviewQueue.Provider value={{ queue: current?.sheets ?? null, preferredMarkId: current?.preferredMarkId ?? null,
    zoom: current?.zoom ?? null, setQueue, setZoom }}>{children}</ReviewQueue.Provider>
  </GuidingSymbols.Provider>;
}

export const useCountSymbolReviewQueue = () => useContext(ReviewQueue);

/** The poste follows opening and closing the review; only its plan needs the current zoom. */
export const useGuidingSymbols = () => useContext(GuidingSymbols);
