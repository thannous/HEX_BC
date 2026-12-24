import { Badge } from "@/components/ui/badge";
import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list";
import type { EstimateApprovalChangesSinceLastCycle } from "@/lib/estimates/approval-types";
import { plural } from "@/lib/text/plural";

import { formatCurrencyDelta } from "./shared";

/** « 2 ajoutés · 1 retiré »: only what changed, null when nothing did. */
function diffCounts(added: number, updated: number, removed: number, feminine = "") {
  return [
    added ? plural(added, `ajouté${feminine}`) : null,
    updated ? plural(updated, `modifié${feminine}`) : null,
    removed ? plural(removed, `retiré${feminine}`) : null,
  ].filter(Boolean).join(" · ") || null;
}

export function ChangesSummarySection({
  changes,
}: Readonly<{
  changes: EstimateApprovalChangesSinceLastCycle | null;
}>) {
  if (!changes) {
    return null;
  }

  const facts: Array<[string, string | null]> = [
    ["Lots", diffCounts(changes.addedLotsCount, changes.updatedLotsCount, changes.removedLotsCount)],
    ["Lignes", diffCounts(changes.addedLinesCount, changes.updatedLinesCount, changes.removedLinesCount, "e")],
    ["Corrections", [
      changes.treatedItemsCount ? plural(changes.treatedItemsCount, "traitée") : null,
      changes.toDiscussCount ? `${changes.toDiscussCount} à discuter` : null,
    ].filter(Boolean).join(" · ") || null],
    ["Périmètres touchés", changes.touchedLabels.join(", ") || null],
    ...changes.settingsChanges.map((change): [string, string] => [change.label, `${change.before} → ${change.after}`]),
  ];
  const items = facts.flatMap(([term, value]): DefinitionItem[] => value ? [{ term, value, mono: false }] : []);

  return (
    <section className="mt-4 border-t border-border-subtle pt-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 text-sm font-semibold text-foreground">
          Ce qui a changé depuis le cycle {changes.sourceCycleNumber}
        </p>
        <Badge variant="neutral" size="sm">
          Écart HT {formatCurrencyDelta(changes.totalHtDeltaCents)}
        </Badge>
      </div>
      {items.length > 0 ? <DefinitionList className="mt-2" items={items} /> : null}
    </section>
  );
}
