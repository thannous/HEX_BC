"use client";

import { Button } from "@/components/ui/button";
import { formatItemCount } from "@/lib/takeoff/item-table-labels";

/**
 * The gestures on the ticked items, on one line above the table: the count and its scope, the whole filter in one tick,
 * then every gesture as an outline button — none of them is the page's one primary action. The three bulk decisions and
 * « Vider la sélection » stay in place, disabled at zero, before anything is ticked, and the person sees what a
 * selection will allow. No tick moves them under the pen: the count of ticked items, which grows with its plural and
 * its figures, has a line of its own above them, and each gesture's count keeps the room of three figures (GestureCount).
 * « Réintégrer » comes only with a line set aside, after them.
 */
/** A gesture's count, in the room of « (999) » whatever it is, so the gestures after it never move as it grows. */
function GestureCount({ value }: { value: number }) {
  return <span className="inline-block min-w-[5ch] text-start">({value})</span>;
}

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
      <span className="basis-full text-sm" data-testid="poste-selection-count">
        {formatItemCount(counts.total, "poste sélectionné", "postes sélectionnés")} · {scopeLabel}
      </span>
      {filterTotal > 0 ? (
        <Button variant="ghost" size="sm" className={touch} onClick={onSelectFilter}>
          Sélectionner les {formatItemCount(filterTotal, "résultat", "résultats")} du filtre
        </Button>
      ) : null}
      <Button size="sm" variant="outline" className={touch} disabled={counts.accept_measured === 0 || busy} onClick={onAccept}>
        Accepter les mesurés sans anomalie <GestureCount value={counts.accept_measured} />
      </Button>
      <Button size="sm" variant="outline" className={touch} disabled={counts.set_aside === 0 || busy} onClick={onSetAside}>
        Écarter la sélection <GestureCount value={counts.set_aside} />
      </Button>
      <Button size="sm" variant="outline" className={touch} disabled={counts.remeasure === 0 || busy} onClick={onRemeasure}>
        Demander une nouvelle mesure <GestureCount value={counts.remeasure} />
      </Button>
      <Button variant="ghost" size="sm" className={touch} disabled={counts.total === 0} onClick={onClear}>Vider la sélection</Button>
      {entries > 0 ? (
        <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={onEntry}>
          Enregistrer les saisies <GestureCount value={entries} />
        </Button>
      ) : null}
      {counts.reinstate > 0 ? (
        <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={onReinstate}>
          Réintégrer <GestureCount value={counts.reinstate} />
        </Button>
      ) : null}
    </div>
  );
}
