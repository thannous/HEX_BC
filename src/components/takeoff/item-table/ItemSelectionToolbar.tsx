"use client";

import { Button } from "@/components/ui/button";
import { formatItemCount } from "@/lib/takeoff/item-table-labels";

/**
 * The gestures on the ticked items, on one line above the table: the count and its scope, the whole filter in one tick,
 * then every gesture as an outline button — none of them is the page's one primary action. The three bulk decisions and
 * « Vider la sélection » stay in place, disabled at zero, before anything is ticked, and their counts take figures of one
 * width: the first tick moves nothing under the pen (not even the table, by a line the toolbar would gain), and the
 * person sees what a selection will allow. « Réintégrer » comes only with a line set aside, after them.
 */
export function ItemSelectionToolbar({ counts, scopeLabel, filterTotal, entries, busy, onSelectFilter, onClear, onAccept,
  onSetAside, onRemeasure, onReinstate, onEntry }: {
  counts: { total: number; accept_measured: number; set_aside: number; remeasure: number; reinstate: number };
  scopeLabel: string;
  filterTotal: number;
  entries: number;
  busy: boolean;
  onSelectFilter: () => void;
  onClear: () => void;
  onAccept: () => void;
  onSetAside: () => void;
  onRemeasure: () => void;
  onReinstate: () => void;
  onEntry: () => void;
}) {
  const touch = "pointer-coarse:h-11";
  return (
    <div className="flex flex-wrap items-center gap-1 tabular-nums" role="toolbar" aria-label="Gestes sur la sélection">
      <span className="mr-2 text-sm" data-testid="poste-selection-count">
        {formatItemCount(counts.total, "poste sélectionné", "postes sélectionnés")} · {scopeLabel}
      </span>
      {filterTotal > 0 ? (
        <Button variant="ghost" size="sm" className={touch} onClick={onSelectFilter}>
          Sélectionner les {formatItemCount(filterTotal, "résultat", "résultats")} du filtre
        </Button>
      ) : null}
      <Button size="sm" variant="outline" className={touch} disabled={counts.accept_measured === 0 || busy} onClick={onAccept}>
        Accepter les mesurés sans anomalie ({counts.accept_measured})
      </Button>
      <Button size="sm" variant="outline" className={touch} disabled={counts.set_aside === 0 || busy} onClick={onSetAside}>
        Écarter la sélection ({counts.set_aside})
      </Button>
      <Button size="sm" variant="outline" className={touch} disabled={counts.remeasure === 0 || busy} onClick={onRemeasure}>
        Demander une nouvelle mesure ({counts.remeasure})
      </Button>
      <Button variant="ghost" size="sm" className={touch} disabled={counts.total === 0} onClick={onClear}>Vider la sélection</Button>
      {entries > 0 ? (
        <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={onEntry}>
          Enregistrer les saisies ({entries})
        </Button>
      ) : null}
      {counts.reinstate > 0 ? (
        <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={onReinstate}>
          Réintégrer ({counts.reinstate})
        </Button>
      ) : null}
    </div>
  );
}
