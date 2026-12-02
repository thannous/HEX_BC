"use client";

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import type { SymbolSearchResponse } from "@/lib/takeoff/count-marks-symbol-contracts";

type ReviewSheet = { answerId: string; page: number; plan: SymbolSearchResponse["report"]["plans"][number] };
const ReviewQueue = createContext<{
  queue: ReviewSheet[] | null;
  setQueue: (sheets: ReviewSheet[] | null) => void;
} | null>(null);

export function CountSymbolReviewProvider({ itemId, children }: { itemId: string; children: ReactNode }) {
  const [review, setReview] = useState<{ itemId: string; sheets: ReviewSheet[] } | null>(null);
  const queue = review?.itemId === itemId ? review.sheets : null;
  const setQueue = useCallback((sheets: ReviewSheet[] | null) => {
    setReview(sheets ? { itemId, sheets } : null);
  }, [itemId]);
  useEffect(() => {
    setReview((current) => current && current.itemId !== itemId ? null : current);
  }, [itemId]);
  return <ReviewQueue.Provider value={{ queue, setQueue }}>{children}</ReviewQueue.Provider>;
}

export const useCountSymbolReviewQueue = () => useContext(ReviewQueue);
