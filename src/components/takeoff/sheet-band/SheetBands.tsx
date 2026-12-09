"use client";

import { Link2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { Button } from "@/components/ui/button";
import { WorkspaceNote } from "@/components/workspace";
import type { SheetBandCommand, SheetBandEntry, SheetBandLevel, SheetBandSheet, SheetBandsView } from "@/lib/takeoff/sheet-band-contracts";
import { createSheetBandsClient, type SheetBandsClient } from "@/lib/takeoff/sheet-band-client";
import { cn } from "@/lib/utils";

/**
 * « Bande commune Z1/Z2 » (sheet-band.ts): on a sheet of the poste whose level is drawn on sheets that overlap, the band
 * the sheets both draw is hatched on the plan, the member confirms it in one tap (or refuses it), and each mark of the
 * poste retained on two sheets at one place is ringed and linked to its twin, with « Ce sont deux éléments différents » to
 * keep both. The level's total says how many marks are to count once (to deduct): the poste's quantity and its send still
 * add the sheets, so nothing here says a total is already deducted. A sheet without registration anchors offers to
 * recompute them, for free.
 */

export type ShownSheet = { answerId: string; jobId: string; page: number };

/** The level of the sheet shown, its band (one the sheet is part of, with a band), and which of its two sheets it is. */
export type SheetBandShown = { level: SheetBandLevel; band: SheetBandEntry | null; side: "first" | "second" };

const isSheet = (sheet: SheetBandSheet, shown: ShownSheet) => sheet.answerId === shown.answerId && sheet.page === shown.page;

export function shownBand(view: SheetBandsView | null, sheet: ShownSheet | null): SheetBandShown | null {
  if (!view || !sheet) return null;
  for (const level of view.levels) {
    if (!level.sheets.some((entry) => isSheet(entry, sheet))) continue;
    const band = level.bands.find((entry) => (entry.status === "registered" || entry.status === "proposed")
      && (isSheet(entry.first, sheet) || isSheet(entry.second, sheet))) ?? null;
    const missing = level.sheets.some((entry) => entry.missingAnchors || entry.scan);
    if (!band && !missing) continue;
    return { level, band, side: band && isSheet(band.second, sheet) ? "second" : "first" };
  }
  return null;
}

type SheetBandsState = { view: SheetBandsView | null; failed: boolean; pending: boolean; notice: string | null };

/** The bands of the analysis of the reading shown, read again when the poste, the reading or `refresh` changes. */
export function useSheetBands({ projectId, itemId, jobId, refresh, client: given }: { projectId: string; itemId: string;
  jobId: string | null; refresh: number; client?: SheetBandsClient }) {
  const client = useMemo(() => given ?? createSheetBandsClient(projectId), [given, projectId]);
  const [state, setState] = useState<SheetBandsState>({ view: null, failed: false, pending: false, notice: null });
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!jobId) return;
    let live = true;
    client.read({ itemId, jobId }).then(
      (view) => { if (live) setState((value) => ({ ...value, view, failed: false, pending: false })); },
      () => { if (live) setState((value) => ({ ...value, failed: true, pending: false })); },
    );
    return () => { live = false; };
  }, [client, itemId, jobId, refresh, reads]);
  const decide = useCallback(async (command: SheetBandCommand) => {
    setState((value) => ({ ...value, pending: true, notice: null }));
    try {
      const result = await client.decide(command);
      const notice = command.kind !== "anchors" ? null : recomputeNotice(result);
      setState((value) => ({ ...value, notice }));
      setReads((value) => value + 1);
      return true;
    } catch {
      setState((value) => ({ ...value, failed: true, pending: false }));
      return false;
    }
  }, [client]);
  return { view: jobId ? state.view : null, failed: state.failed, pending: state.pending, notice: state.notice, decide };
}

/** What a recompute did: the sheets given a registration, then each one skipped and why. */
export function recomputeNotice(result: { computed?: number; skipped?: ReadonlyArray<{ sheet: string; reason: string }> }) {
  const computed = result.computed ?? 0;
  const done = computed ? `Recalage recalculé pour ${computed} feuille${computed > 1 ? "s" : ""}.` : "Aucun recalage recalculé.";
  const skipped = (result.skipped ?? []).map(({ sheet, reason }) => `${sheet} : ${reason}.`);
  return [done, ...skipped].join(" ");
}

const metres = (value: number) => `${value.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} m`;
const sheetName = (sheet: SheetBandSheet) => sheet.zone ?? sheet.name;
const ref = (sheet: SheetBandSheet) => ({ planLogicalId: sheet.planLogicalId, planContentSha256: sheet.planContentSha256, page: sheet.page });
/** A target the finger reaches: 44 px on a coarse pointer (a tablet), the compact size under a mouse. */
const TOUCH = "pointer-coarse:min-h-11";

const STATE_TEXT: Record<SheetBandEntry["state"], string> = {
  automatic: "Repérée sans ambiguïté sur les deux feuilles : ce qu’elle porte est à compter une fois.",
  confirmed: "Bande confirmée : ce qu’elle porte est à compter une fois.",
  to_confirm: "Bande proposée par le recalage des deux feuilles. Confirmez-la pour compter une fois ce qu’elle porte.",
  to_confirm_again: "Une décision antérieure portait sur d’autres feuilles ou un autre recalage : confirmez de nouveau la bande.",
  rejected: "Bande refusée : rien n’y est compté une fois.",
  none: "",
};

/** The note over the plan: the band's state, its one-tap confirmation, the level's total and its doublons. */
export function SheetBandNote({ shown, itemId, canEdit, pending, failed, notice, onDecide }: { shown: SheetBandShown; itemId: string;
  canEdit: boolean; pending: boolean; failed: boolean; notice?: string | null; onDecide: (command: SheetBandCommand) => void }) {
  const { level, band: entry } = shown;
  const [open, setOpen] = useState(false);
  const decideBand = (band: SheetBandEntry, decision: "confirmed" | "rejected" | "cleared") => onDecide({ kind: "band",
    first: ref(band.first), second: ref(band.second), decision, translation: decision === "cleared" ? null : band.translation,
    band: decision === "cleared" ? null : band.band });
  const asking = entry !== null && (entry.state === "to_confirm" || entry.state === "to_confirm_again");
  const pairs = level.bands.flatMap((band) => band.pairs.map((pair) => ({ band, pair })));
  const toCount = pairs.filter(({ pair }) => pair.counted).length;
  const apart = pairs.filter(({ pair }) => pair.distinct).length;
  const missing = level.sheets.filter((sheet) => sheet.missingAnchors);
  const total = level.retained > 0
    ? `${level.retained} repère${level.retained > 1 ? "s" : ""} retenu${level.retained > 1 ? "s" : ""} au ${level.level} sur `
      + `${level.sheets.map(sheetName).join(" et ")}` + (level.sentence ? `, ${level.sentence}` : "") : null;
  return (
    <WorkspaceNote tone={asking ? "warning" : "neutral"}>
      <div className="flex flex-col gap-2" data-testid="bande-commune" data-state={entry?.state ?? "none"}>
        <p className="font-semibold">
          Bande commune {entry?.label ?? level.label} · {level.level}{entry?.width_m != null ? ` · ${metres(entry.width_m)} de large` : ""}
        </p>
        {entry ? <p>{STATE_TEXT[entry.state]}</p> : null}
        {entry && canEdit ? (
          <div className="flex flex-wrap gap-2">
            {asking ? <Button size="sm" className={TOUCH} disabled={pending} onClick={() => decideBand(entry, "confirmed")}>Confirmer la bande</Button> : null}
            {entry.state === "automatic" || asking ? (
              <Button size="sm" variant="outline" className={TOUCH} disabled={pending} onClick={() => decideBand(entry, "rejected")}>
                Ce n’est pas la bande commune
              </Button>
            ) : null}
            {entry.state === "confirmed" || entry.state === "rejected" ? (
              <Button size="sm" variant="outline" className={TOUCH} disabled={pending} onClick={() => decideBand(entry, "cleared")}>
                {entry.state === "confirmed" ? "Annuler la confirmation" : "Revenir sur ce refus"}
              </Button>
            ) : null}
          </div>
        ) : null}
        {missing.length ? (
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {missing.map(sheetName).join(" et ")} : aucun recalage enregistré, la bande ne peut pas être cherchée.
            </span>
            {canEdit ? (
              <Button size="sm" variant="outline" className={TOUCH} disabled={pending}
                onClick={() => onDecide({ kind: "anchors", itemId, jobId: missing[0].jobId })}>
                Recalculer le recalage
              </Button>
            ) : null}
          </div>
        ) : null}
        {level.sheets.filter((sheet) => sheet.scan).map((sheet) => (
          <p key={`${sheet.answerId}:scan`}>{sheetName(sheet)} : plan numérisé, sans texte à recaler ; pas de bande avec cette feuille.</p>
        ))}
        {total ? <p data-testid="bande-commune-total">{total}.</p> : null}
        {pairs.length ? (
          <div className="flex flex-col gap-1">
            <Button size="sm" variant="outline" className={cn("self-start", TOUCH)} aria-expanded={open} onClick={() => setOpen((value) => !value)}>
              {toCount} doublon{toCount > 1 ? "s" : ""} à compter une fois{apart ? `, ${apart} gardé${apart > 1 ? "s" : ""} distinct${apart > 1 ? "s" : ""}` : ""}
            </Button>
            {open ? (
              <ul className="flex flex-col gap-2" aria-label="Doublons de bande">
                {pairs.map(({ band, pair }, index) => (
                  <li key={`${pair.first.markId}|${pair.second.markId}`} className="flex flex-wrap items-center gap-2">
                    <span>
                      Repère {index + 1} : sur {sheetName(band.first)} et sur {sheetName(band.second)}, à {metres(pair.distance_m)} l’un de l’autre
                      {pair.distinct ? " — gardés distincts" : pair.counted ? " — à compter une fois" : ""}
                    </span>
                    {canEdit ? (
                      <Button size="sm" variant="outline" className={TOUCH} disabled={pending} onClick={() => onDecide({ kind: "distinct",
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
        {notice ? <p data-testid="bande-commune-message">{notice}</p> : null}
        {failed ? <p role="alert" className="text-danger">La bande commune n’a pas pu être lue ou enregistrée. Réessayez.</p> : null}
      </div>
    </WorkspaceNote>
  );
}

/** Over the plan: the band hatched on the sheet shown, and the poste's marks drawn on two sheets ringed and linked. */
export function SheetBandLayer({ frame, shown, sheet }: { frame: ItemDetailPageFrame; shown: SheetBandShown; sheet: ShownSheet }) {
  const { band, side } = shown;
  const box = band?.shown?.[side] ?? null;
  const counts = band?.state === "automatic" || band?.state === "confirmed";
  const rings = shown.level.bands.flatMap((entry) => {
    const mine = isSheet(entry.first, sheet) ? "first" : isSheet(entry.second, sheet) ? "second" : null;
    if (!mine) return [];
    const other = mine === "first" ? entry.second : entry.first;
    return entry.pairs.map((pair) => ({ pair, at: pair[mine], other }));
  });
  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  return (
    <div className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="bande-commune-calque">
      {box && band ? (
        <div data-testid="bande-commune-hachures" data-state={band.state} aria-hidden="true"
          title={`Bande commune ${band.label}`}
          className={cn("absolute border-2 text-primary/40", counts ? "border-primary/70" : "border-dashed border-warning")}
          style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`, width: `${(box[2] - box[0]) * 100}%`,
            height: `${(box[3] - box[1]) * 100}%`,
            backgroundImage: "repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 12px)" }} />
      ) : null}
      {rings.map(({ pair, at, other }) => (
        <span key={`${pair.first.markId}|${pair.second.markId}`} data-testid="doublon-de-bande" data-mark={at.markId}
          data-distinct={String(pair.distinct)} role="img"
          aria-label={pair.distinct ? `Repère gardé distinct de celui de ${sheetName(other)}`
            : `Doublon de bande : le même élément est retenu sur ${sheetName(other)}${pair.counted ? ", à compter une fois" : ""}`}
          className={cn("absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-start justify-end rounded-full border-2",
            pair.distinct ? "border-dashed border-foreground-secondary" : "border-primary")}
          style={{ left: `${at.x * 100}%`, top: `${at.y * 100}%` }}>
          {pair.distinct ? null : (
            <span className="-mr-2 -mt-2 flex items-center gap-1 rounded-tag bg-surface px-1 text-micro text-primary shadow-sm">
              <Link2 className="size-3" aria-hidden="true" />{sheetName(other)}
            </span>
          )}
        </span>
      ))}
    </div>
  );
}
