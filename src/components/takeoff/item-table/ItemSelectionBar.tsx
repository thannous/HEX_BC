"use client";

import { Button } from "@/components/ui/button";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";
import { formatItemCount } from "@/lib/takeoff/item-table-labels";

/** A gesture's count, in the room of « (99) » whatever it is, so the gestures after it stay put as it grows. */
function GestureCount({ value }: { value: number }) {
  return <span className="inline-block min-w-[3.5ch] text-start">({value})</span>;
}

/**
 * The gestures on the ticked items, at the foot of the screen: shown from the first tick (or the first value typed), over
 * nothing the pen is on. From then on the three bulk decisions stay in place, disabled at zero, so another tick changes
 * their counts only. « Enregistrer les saisies » and « Réintégrer », which come with their lines, stand after them.
 */
export function ItemSelectionBar({ counts, scopeLabel, entries, busy, onClear, onAccept, onSetAside, onRemeasure, onReinstate, onEntry }: {
  counts: { total: number; accept_measured: number; set_aside: number; remeasure: number; reinstate: number };
  /** The plan the selection is limited to; null for the whole affaire. */
  scopeLabel: string | null;
  entries: number;
  busy: boolean;
  onClear: () => void;
  onAccept: () => void;
  onSetAside: () => void;
  onRemeasure: () => void;
  onReinstate: () => void;
  onEntry: () => void;
}) {
  return (
    // The count and the gestures share their lines: one on a tablet held flat, two once values wait to be saved.
    <StickyActionBar label="Gestes sur la sélection"
      className="justify-end gap-x-2 px-4 tabular-nums [&>:last-child]:contents [&>[aria-live]]:basis-auto" status={counts.total > 0 ? (
      <span data-testid="poste-selection-count">
        {[formatItemCount(counts.total, "poste sélectionné", "postes sélectionnés"), scopeLabel].filter(Boolean).join(" · ")}
      </span>
    ) : null}>
      {counts.total > 0 ? (
        <>
          <Button variant="ghost" size="sm" onClick={onClear}>Vider la sélection</Button>
          <Button size="sm" variant="outline" disabled={counts.accept_measured === 0 || busy} onClick={onAccept}>
            Accepter les mesurés sans anomalie <GestureCount value={counts.accept_measured} />
          </Button>
          <Button size="sm" variant="outline" disabled={counts.set_aside === 0 || busy} onClick={onSetAside}>
            Écarter la sélection <GestureCount value={counts.set_aside} />
          </Button>
          <Button size="sm" variant="outline" disabled={counts.remeasure === 0 || busy} onClick={onRemeasure}>
            Demander une nouvelle mesure <GestureCount value={counts.remeasure} />
          </Button>
        </>
      ) : null}
      {entries > 0 ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={onEntry}>
          Enregistrer les saisies <GestureCount value={entries} />
        </Button>
      ) : null}
      {counts.reinstate > 0 ? (
        <Button size="sm" variant="outline" disabled={busy} onClick={onReinstate}>
          Réintégrer <GestureCount value={counts.reinstate} />
        </Button>
      ) : null}
    </StickyActionBar>
  );
}
