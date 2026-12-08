"use client";

import { RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  formatPlanLayerPosteTotals,
  planLayerColorForItem,
} from "@/lib/takeoff/plan-layers/contracts";

import { usePlanLayers } from "./PlanLayersScope";

const AREA_FR = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2 });

export function PlanLayersPanel({
  onOpenItem,
}: {
  onOpenItem?: (itemId: string) => void;
}) {
  const layers = usePlanLayers();
  if (!layers) return null;

  const {
    sheet,
    activeItemId,
    data,
    loading,
    error,
    prefs,
    hiddenSet,
    setShowOtherPostes,
    setShowRooms,
    setShowCounts,
    setShowLengths,
    setShowSurfaces,
    setShowLabels,
    toggleItem,
    isolateItem,
    showAllItems,
    hideAllItems,
    refresh,
  } = layers;

  if (!sheet) {
    return (
      <p className="text-xs text-muted-foreground">
        Affichez une copie de plan pour consulter les calques de la feuille.
      </p>
    );
  }

  const activeLower = activeItemId.toLowerCase();
  const otherItems = (data?.items ?? []).filter((item) => item.itemId.toLowerCase() !== activeLower);
  const rooms = data?.rooms ?? [];
  const totalRoomArea = rooms.reduce((sum, room) => sum + room.areaM2, 0);
  const visibleOtherCount = prefs.showOtherPostes
    ? otherItems.filter((item) => !hiddenSet.has(item.itemId.toLowerCase())).length
    : 0;

  return (
    <div className="space-y-2 text-xs" data-testid="plan-layers-panel">
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground">
          Page {sheet.page} · superposition en lecture seule
        </p>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          loading={loading}
          aria-label="Actualiser les calques"
          onClick={refresh}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
          Actualiser
        </Button>
      </div>

      {error && (
        <div role="alert" className="rounded-control border border-danger-border bg-danger-subtle p-2 text-danger">
          {error}
        </div>
      )}

      <div className="space-y-2 rounded-control border border-border-subtle bg-surface-subtle p-2">
        <div className="flex items-center justify-between gap-2 font-medium">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.showOtherPostes}
              onChange={(event) => setShowOtherPostes(event.target.checked)}
            />
            <span>Autres postes de la feuille</span>
          </label>
          <Badge variant="neutral">{otherItems.length}</Badge>
        </div>

        <div className="flex items-center justify-between gap-2 font-medium">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.showRooms}
              onChange={(event) => setShowRooms(event.target.checked)}
            />
            <span>Pièces mesurées</span>
          </label>
          <Badge variant="neutral">
            {rooms.length > 0 ? `${rooms.length} · ${AREA_FR.format(totalRoomArea)}\u00a0m²` : "0"}
          </Badge>
        </div>
      </div>

      <fieldset className="space-y-1 rounded-control border border-border-subtle p-2">
        <legend className="px-1 font-medium text-muted-foreground">Types affichés</legend>
        <div className="grid grid-cols-2 gap-2">
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.showCounts}
              disabled={!prefs.showOtherPostes}
              onChange={(event) => setShowCounts(event.target.checked)}
            />
            <span>Comptages</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.showLengths}
              disabled={!prefs.showOtherPostes}
              onChange={(event) => setShowLengths(event.target.checked)}
            />
            <span>Longueurs</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.showSurfaces}
              disabled={!prefs.showOtherPostes && !prefs.showRooms}
              onChange={(event) => setShowSurfaces(event.target.checked)}
            />
            <span>Surfaces</span>
          </label>
          <label className="flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              checked={prefs.showLabels}
              disabled={!prefs.showOtherPostes && !prefs.showRooms}
              onChange={(event) => setShowLabels(event.target.checked)}
            />
            <span>Étiquettes</span>
          </label>
        </div>
      </fieldset>

      {(data?.truncated.countMarks || data?.truncated.rooms) && (
        <p role="status" className="rounded-control border border-warning-border bg-warning-subtle p-2 text-warning">
          Affichage plafonné sur cette page très dense
          {data.truncated.countMarks ? " (repères comptés tronqués)" : ""}
          {data.truncated.rooms ? " (pièces tronquées)" : ""}.
        </p>
      )}

      <div className="space-y-1">
        <div className="flex items-center justify-between gap-2">
          <p className="font-medium">
            Postes sur cette page ({visibleOtherCount}/{otherItems.length})
          </p>
          {otherItems.length > 1 && (
            <div className="flex items-center gap-1">
              <Button type="button" size="xs" variant="ghost" onClick={showAllItems}>
                Tout afficher
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={hideAllItems}>
                Tout masquer
              </Button>
            </div>
          )}
        </div>

        {loading && !data ? (
          <p role="status" className="text-muted-foreground">
            Chargement des calques de la feuille…
          </p>
        ) : otherItems.length === 0 ? (
          <p className="text-muted-foreground">
            Aucun autre poste n’a encore de repère ou de tracé sur cette page.
          </p>
        ) : (
          <>
            <p className="text-muted-foreground">Alt-clic sur un poste pour l’isoler.</p>
            <ul aria-label="Autres postes sur cette page" className="max-h-64 space-y-1 overflow-y-auto pr-1">
              {otherItems.map((item) => {
                const checked = prefs.showOtherPostes && !hiddenSet.has(item.itemId.toLowerCase());
                const color = planLayerColorForItem(item.itemId);
                const totals = formatPlanLayerPosteTotals(item);
                return (
                  <li
                    key={item.itemId}
                    className="flex items-center justify-between gap-2 rounded-control border border-border-subtle bg-surface p-2"
                  >
                    <label
                      className="flex min-w-0 flex-1 cursor-pointer items-start gap-2"
                      onClick={(event) => {
                        if (event.altKey) {
                          event.preventDefault();
                          isolateItem(item.itemId);
                        }
                      }}
                    >
                      <input
                        type="checkbox"
                        className="mt-1 shrink-0"
                        checked={checked}
                        aria-label={`Afficher ${item.label}`}
                        onChange={() => toggleItem(item.itemId)}
                      />
                      <span
                        aria-hidden="true"
                        className="mt-1 size-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: color }}
                      />
                      <span className="min-w-0">
                        <span className="block break-words font-medium text-foreground">{item.label}</span>
                        {totals && <span className="block tabular-nums text-muted-foreground">{totals}</span>}
                      </span>
                    </label>
                    {onOpenItem && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        aria-label={`Ouvrir ${item.label}`}
                        onClick={() => onOpenItem(item.itemId)}
                      >
                        Ouvrir
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      {rooms.length > 0 && (
        <details className="rounded-control border border-border-subtle p-2">
          <summary className="cursor-pointer font-medium">
            Pièces mesurées ({rooms.length} · {AREA_FR.format(totalRoomArea)} m²)
          </summary>
          <ul aria-label="Pièces mesurées sur cette page" className="mt-2 space-y-1">
            {rooms.map((room) => (
              <li key={room.itemId} className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 break-words">
                  {room.designation}
                  {room.finishTag ? ` · ${room.finishTag}` : ""}
                </span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {AREA_FR.format(room.areaM2)} m²
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
