"use client";

import { useEffect, useEffectEvent, useMemo, useState } from "react";
import useSWR from "swr";

import type { AnalysisReview } from "@/lib/takeoff/analysis-review";
import type { ItemDetailLineRead } from "@/lib/takeoff/item-detail";

type Input = {
  analysis?: AnalysisReview;
  otherPlans?: { read: (itemId: string) => Promise<ItemDetailLineRead | null> };
  projectId: string;
  viewerKey?: string;
  itemId: string;
  version: number;
  menuSource: number;
};

/** The review shows one plan. Its menu also needs the item's readings on the other plans of the affaire. */
export function useReviewPlanMenu({ analysis, otherPlans, projectId, viewerKey, itemId, version, menuSource }: Input) {
  // « Changer de plan » reads the item across the affaire. A new list reader after an add is not a new
  // item. Compare the server's item and plans by value, independently of the surrounding list revision.
  // Keep the command version and fall back to the reader when the opening page cannot attest this item.
  const [visit] = useState(menuSource);
  const reviewedLine = analysis?.initial.page.lines.find((entry) => entry.itemId === itemId);
  const menu = useSWR(analysis && otherPlans ? ["poste-plans", viewerKey, projectId, visit, analysis.jobId, analysis.planKey,
    analysis.versionId, itemId, version, reviewedLine ? [reviewedLine, analysis.initial.plans, analysis.initial.canReview] : menuSource] : null,
    async () => ({ source: menuSource, item: await otherPlans!.read(itemId).catch(() => null) }),
    { revalidateOnFocus: false, shouldRetryOnError: false });
  const poste = menu.data?.item;
  const planNames = useMemo(() => Object.fromEntries((poste?.plans ?? []).map(({ key, name }) => [key, name])), [poste]);
  // Keep the source even on failure. If a newer opening arrived in flight, retry once after
  // that failure settles. A failure from the newest opening must not start a retry loop.
  const staleMenu = Boolean(menu.data && menu.data.source !== menuSource);
  const recover = staleMenu && !poste?.line && !menu.isValidating;
  const recoverMenu = useEffectEvent(() => { void menu.mutate(); });
  useEffect(() => { if (recover) recoverMenu(); }, [recover, menuSource]);
  // The refreshed analysis attests only its own plan. If the member asks for the others, check
  // their current readings before offering a quantity or a link into a possibly replaced job.
  const check = analysis && menu.data && (staleMenu || !poste?.line) ? {
    source: menuSource, busy: menu.isValidating || recover, failed: !staleMenu && !poste?.line,
    possible: analysis.initial.plans.some(({ key }) => key !== analysis.planKey),
    read: () => { void menu.mutate(); },
  } : undefined;
  return {
    poste: poste?.line && poste.line.itemId === itemId ? { line: poste.line, planNames } : null,
    check,
  };
}
