"use client";

import { useCallback, type RefObject } from "react";

import type { BreadcrumbItem } from "@/components/layout/breadcrumbs";
import type { PageTrailItem } from "@/components/shell/page-status";
import { itemTablePageOffset, itemTableReturnHref } from "@/lib/takeoff/item-detail-address";

/**
 * The detail's way back: the table's address with the item shown in focus (on the page of the table that holds it, the
 * whole list's first page in a review), and the trail's parent step (« Métrés », or the suivi a review came from) as
 * that way back. The step is named and linked where the way back leads; a plain press on it goes through `back` (the
 * opener remembered, the page replaced in the history), a new tab follows the link. `statusTrail` is the shell's status
 * bar's (its step marked `back`), `shownTrail` the plan's top row's.
 */
export function useItemDetailWayBack({ projectId, tableQuery, itemId, index, pageLimit, navigation, onBack, trail, returnTo }: {
  projectId: string;
  tableQuery: string;
  itemId: string;
  /** The item's place in the table's list; null in a review, whose list is not the table's. */
  index: number | null;
  pageLimit: number;
  /** Counts the screen's moves: the way back is one, so a move still waiting does not land after it. */
  navigation: RefObject<number>;
  onBack: (href: string) => void;
  trail?: BreadcrumbItem[];
  returnTo?: { label: string; href: string } | null;
}) {
  const backHref = itemTableReturnHref(projectId, tableQuery, index === null ? { itemId, offset: 0 }
    : { itemId, offset: itemTablePageOffset(index, pageLimit) });
  const back = useCallback(() => {
    navigation.current += 1;
    onBack(backHref);
  }, [backHref, navigation, onBack]);
  const backAt = trail ? trail.slice(0, -1).findLastIndex((item) => item.href) : -1;
  const backStep = (item: BreadcrumbItem) => ({ label: returnTo?.label ?? item.label, href: returnTo?.href ?? backHref });
  const statusTrail: PageTrailItem[] | undefined = trail?.map((item, index) => (index === backAt ? { ...backStep(item), back: true } : item));
  const shownTrail = trail?.map((item, index) => (index === backAt ? { ...backStep(item), onNavigate: (event: { preventDefault: () => void }) => {
    event.preventDefault();
    back();
  } } : item));
  return { back, statusTrail, shownTrail, backs: backAt >= 0 };
}
