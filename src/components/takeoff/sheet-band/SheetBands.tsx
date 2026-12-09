"use client";

import { Link2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { Button } from "@/components/ui/button";
import { WorkspaceNote } from "@/components/workspace";
import type { SheetBandCommand, SheetBandLevel, SheetBandSheet, SheetBandsView } from "@/lib/takeoff/sheet-band-contracts";
import { createSheetBandsClient, type SheetBandsClient } from "@/lib/takeoff/sheet-band-client";
import { cn } from "@/lib/utils";

/**
 * « Bande commune Z1/Z2 » (sheet-band.ts): on a sheet of the poste whose level is drawn on two sheets that overlap, the
 * band both sheets draw is hatched on the plan, the member confirms it in one tap (or refuses it), and each mark of the
 * poste retained on both sheets at one place is ringed and linked to its twin, with « Ce sont deux éléments différents » to
 * keep both. The level's total for the poste counts each doublon once while the band is automatic or confirmed; nothing
 * reaches the estimate without the member's validation (the entry, unchanged).
 */

export type ShownSheet = { answerId: string; jobId: string; page: number };

/** The band of the sheet shown, and which of its two sheets it is. */
export type SheetBandShown = { level: SheetBandLevel; side: "first" | "second" };

export function shownBand(view: SheetBandsView | null, sheet: ShownSheet | null): SheetBandShown | null {
  if (!view || !sheet) return null;
  for (const level of view.levels) {
    if (level.status !== "registered" && level.status !== "proposed") continue;
    if (level.first.answerId === sheet.answerId && level.first.page === sheet.page) return { level, side: "first" };
    if (level.second.answerId === sheet.answerId && level.second.page === sheet.page) return { level, side: "second" };
  }
  return null;
}

type SheetBandsState = { view: SheetBandsView | null; failed: boolean; pending: boolean };

/** The bands of the analysis of the reading shown, read again when the poste, the reading or `refresh` changes. */
export function useSheetBands({ projectId, itemId, jobId, refresh, client: given }: { projectId: string; itemId: string;
  jobId: string | null; refresh: number; client?: SheetBandsClient }) {
  const client = useMemo(() => given ?? createSheetBandsClient(projectId), [given, projectId]);
  const [state, setState] = useState<SheetBandsState>({ view: null, failed: false, pending: false });
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!jobId) return;
    let live = true;
    client.read({ itemId, jobId }).then(
      (view) => { if (live) setState({ view, failed: false, pending: false }); },
      () => { if (live) setState((value) => ({ ...value, failed: true, pending: false })); },
    );
    return () => { live = false; };
  }, [client, itemId, jobId, refresh, reads]);
  const decide = useCallback(async (command: SheetBandCommand) => {
    setState((value) => ({ ...value, pending: true }));
    try {
      await client.decide(command);
      setReads((value) => value + 1);
      return true;
    } catch {
      setState((value) => ({ ...value, failed: true, pending: false }));
      return false;
    }
  }, [client]);
  return { view: jobId ? state.view : null, failed: state.failed, pending: state.pending, decide };
}

const metres = (value: number) => `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m`;
const sheetName = (sheet: SheetBandSheet) => sheet.zone ?? sheet.name;
const ref = (sheet: SheetBandSheet) => ({ planLogicalId: sheet.planLogicalId, planContentSha256: sheet.planContentSha256, page: sheet.page });

const STATE_TEXT: Record<SheetBandLevel["state"], string> = {
  automatic: "Repérée sans ambiguïté sur les deux feuilles : ce qu’elle porte est compté une fois.",
  confirmed: "Bande confirmée : ce qu’elle porte est compté une fois.",
  to_confirm: "Bande proposée par le recalage des deux feuilles. Confirmez-la pour compter une fois ce qu’elle porte.",
  to_confirm_again: "Les feuilles ont changé depuis votre décision : confirmez de nouveau la bande.",
  rejected: "Bande refusée : rien n’y est compté une fois.",
  none: "",
};

/** The note over the plan: the band's state, its one-tap confirmation, the level's total and the doublons. */
export function SheetBandNote({ shown, canEdit, pending, failed, onDecide }: { shown: SheetBandShown; canEdit: boolean; pending: boolean;
  failed: boolean; onDecide: (command: SheetBandCommand) => void }) {
  const { level } = shown;
  const [open, setOpen] = useState(false);
  const band = (decision: "confirmed" | "rejected" | "cleared") => onDecide({ kind: "band", first: ref(level.first),
    second: ref(level.second), decision, translation: decision === "cleared" ? null : level.translation,
    band: decision === "cleared" ? null : level.band });
  const asking = level.state === "to_confirm" || level.state === "to_confirm_again";
  const linked = level.pairs.filter((pair) => !pair.distinct);
  const apart = level.pairs.filter((pair) => pair.distinct);
  const total = level.retained > 0
    ? `Total au ${level.level} sur ${sheetName(level.first)} et ${sheetName(level.second)} : ${level.counted} repère${level.counted > 1 ? "s" : ""}`
      + (level.sentence ? `, ${level.sentence}` : "") : null;
  return (
    <WorkspaceNote tone={asking ? "warning" : "neutral"}>
      <div className="flex flex-col gap-2" data-testid="bande-commune" data-state={level.state}>
        <p className="font-semibold">
          Bande commune {level.label} · {level.level}{level.width_m !== null ? ` · ${metres(level.width_m)} de large` : ""}
        </p>
        <p>{STATE_TEXT[level.state]}</p>
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            {asking ? <Button size="sm" disabled={pending} onClick={() => band("confirmed")}>Confirmer la bande</Button> : null}
            {level.state === "automatic" || asking ? (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => band("rejected")}>Ce n’est pas la bande commune</Button>
            ) : null}
            {level.state === "confirmed" || level.state === "rejected" ? (
              <Button size="sm" variant="outline" disabled={pending} onClick={() => band("cleared")}>
                {level.state === "confirmed" ? "Annuler la confirmation" : "Revenir sur ce refus"}
              </Button>
            ) : null}
          </div>
        ) : null}
        {total ? <p data-testid="bande-commune-total">{total}.</p> : null}
        {level.pairs.length ? (
          <div className="flex flex-col gap-1">
            <Button size="sm" variant="link" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
              {linked.length} doublon{linked.length > 1 ? "s" : ""} de bande{apart.length ? `, ${apart.length} gardé${apart.length > 1 ? "s" : ""} distinct${apart.length > 1 ? "s" : ""}` : ""}
            </Button>
            {open ? (
              <ul className="flex flex-col gap-1" aria-label="Doublons de bande">
                {level.pairs.map((pair, index) => (
                  <li key={`${pair.first.markId}|${pair.second.markId}`} className="flex flex-wrap items-center gap-2">
                    <span>
                      Repère {index + 1} : sur {sheetName(level.first)} et sur {sheetName(level.second)}, à {metres(pair.distance_m)} l’un de l’autre
                      {pair.distinct ? " — gardés distincts" : ""}
                    </span>
                    {canEdit ? (
                      <Button size="sm" variant="outline" disabled={pending} onClick={() => onDecide({ kind: "distinct",
                        markId: pair.first.markId, otherMarkId: pair.second.markId, distinct: !pair.distinct })}>
                        {pair.distinct ? "C’est le même élément" : "Ce sont deux éléments différents"}
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
        {failed ? <p role="alert" className="text-danger">La bande commune n’a pas pu être lue ou enregistrée. Réessayez.</p> : null}
      </div>
    </WorkspaceNote>
  );
}

/** Over the plan: the band hatched on the sheet shown, and the poste's marks drawn on both sheets ringed and linked. */
export function SheetBandLayer({ frame, shown }: { frame: ItemDetailPageFrame; shown: SheetBandShown }) {
  const { level, side } = shown;
  const box = level.shown?.[side] ?? null;
  const other = side === "first" ? level.second : level.first;
  const counts = level.state === "automatic" || level.state === "confirmed";
  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  return (
    <div className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="bande-commune-calque">
      {box ? (
        <div data-testid="bande-commune-hachures" data-state={level.state} aria-hidden="true"
          title={`Bande commune ${level.label}`}
          className={cn("absolute border-2 text-primary/40", counts ? "border-primary/70" : "border-dashed border-warning")}
          style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`,
            height: `${(box[3] - box[1]) * 100}%`,
            backgroundImage: "repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 12px)" }} />
      ) : null}
      {level.pairs.map((pair) => {
        const mine = pair[side];
        return (
          <span key={`${pair.first.markId}|${pair.second.markId}`} data-testid="doublon-de-bande" data-mark={mine.markId}
            data-distinct={String(pair.distinct)} role="img"
            aria-label={pair.distinct ? `Repère gardé distinct de celui de ${sheetName(other)}`
              : `Doublon de bande : le même élément est retenu sur ${sheetName(other)}${counts ? ", compté une fois" : ""}`}
            className={cn("absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-start justify-end rounded-full border-2",
              pair.distinct ? "border-dashed border-foreground-secondary" : "border-primary")}
            style={{ left: `${mine.x * 100}%`, top: `${mine.y * 100}%` }}>
            {pair.distinct ? null : (
              <span className="-mr-2 -mt-2 flex items-center gap-1 rounded-tag bg-surface px-1 text-micro text-primary shadow-sm">
                <Link2 className="size-3" aria-hidden="true" />{sheetName(other)}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}
