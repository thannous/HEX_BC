"use client";

import { useId, useMemo } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { EstimateQualityFlagsByItemId } from "@/lib/estimate-quality";
import { getParentKey } from "@/lib/estimates/editor-item-tree";
import type { Database } from "@/types/database";

type OutlineItem = Pick<Database["public"]["Tables"]["estimate_items"]["Row"], "id" | "item_type" | "title">;

export type MissingPriceOutlineProps = {
  itemsByParent: ReadonlyMap<string, readonly OutlineItem[]>;
  qualityFlagsByItemId: EstimateQualityFlagsByItemId;
  onFocusLine: (itemId: string) => void;
  isFiltered: boolean;
  onToggleFilter: () => void;
};

export function MissingPriceOutline({
  itemsByParent,
  qualityFlagsByItemId,
  onFocusLine,
  isFiltered,
  onToggleFilter,
}: MissingPriceOutlineProps) {
  const titleId = useId();
  const lots = useMemo(() => {
    return (itemsByParent.get(getParentKey(null)) ?? [])
      .filter((item) => item.item_type === "section")
      .map((lot) => {
        let count = 0;
        let firstItemId: string | null = null;
        function visit(sectionId: string) {
          for (const item of itemsByParent.get(sectionId) ?? []) {
            if (item.item_type === "section") {
              visit(item.id);
            } else if (item.item_type === "line" && qualityFlagsByItemId[item.id]?.includes("missing_price")) {
              count += 1;
              firstItemId ??= item.id;
            }
          }
        }
        visit(lot.id);
        return { ...lot, count, firstItemId };
      });
  }, [itemsByParent, qualityFlagsByItemId]);

  if (lots.length === 0) return null;

  return (
    <section aria-labelledby={titleId} className="mt-4">
      <h4 id={titleId} className="text-xs font-medium text-foreground-secondary">
        Sommaire par lot
      </h4>
      <ul className="mt-2 space-y-1">
        {lots.map(({ id, title, count, firstItemId }) => {
          const content = (
            <>
              <span className="min-w-0 break-words">{title || "Sans titre"}</span>
              <Badge variant={count > 0 ? "warning" : "neutral"} size="sm">
                {count} prix manquant{count > 1 ? "s" : ""}
              </Badge>
            </>
          );
          return (
            <li key={id}>
              {firstItemId ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="md"
                  className="min-h-10 w-full justify-between gap-2 whitespace-normal px-2 text-left"
                  onClick={() => onFocusLine(firstItemId)}
                >
                  {content}
                </Button>
              ) : (
                <div className="flex min-h-10 items-center justify-between gap-2 px-2 text-sm text-muted-foreground">
                  {content}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <Button
        type="button"
        variant={isFiltered ? "secondary" : "outline"}
        size="md"
        className="mt-2 min-h-10"
        aria-pressed={isFiltered}
        onClick={onToggleFilter}
      >
        Filtrer les prix manquants
      </Button>
    </section>
  );
}
