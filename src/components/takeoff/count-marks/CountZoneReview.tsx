"use client";

import { ArrowRight, Check, LayoutGrid, Search, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/countMarksContext";
import { KeyChip } from "@/components/takeoff/count-marks/CountMarksFoot";
import { useCountZoneReview, useStartCountZoneReview, type CountZoneReviewValue } from "@/components/takeoff/count-marks/CountZoneReviewScope";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import { isDrawnCountMark, symbolSearchDoubts, type CountMarkPageSize, type CountMarkShown } from "@/lib/takeoff/count-marks-view";
import { countMarkZoneQuestions, reviewZoneGrid, reviewZoneLeft, type CountMarkQuestionKind, type ReviewZone } from "@/lib/takeoff/count-marks-zones";
import { symbolDoubtPhrase } from "@/lib/takeoff/symbol-doubt-words";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

/**
 * The review by zones in « Repères du poste »: the sheet itself, small, cut in its zones, each with what it still holds;
 * then the zone shown on the plan and its gestures, « Garder », « Écarter », and the marks looked at alone. The plan and the
 * map say the rest: the foot under it keeps the mark selected, the save and « Page n vérifiée ».
 */

/** How wide the sheet's picture is painted on the map, twice its size on screen so it stays sharp. */
const MAP_PIXELS = 720;

/** « Revoir par zones », while the sheet has enough marks waiting in more than one zone. */
export function CountZoneReviewButton({ primary }: { primary: boolean }) {
  const start = useStartCountZoneReview();
  if (!start) return null;
  return (
    <Button size="md" variant={primary ? "primary" : "outline"} className="h-11 flex-1 gap-2 px-4" onClick={start}>
      <LayoutGrid aria-hidden="true" className="size-4" />Revoir par zones
    </Button>
  );
}

/** The sheet drawn small under the map, once it is drawn on the plan: the member finds a zone by its drawing. */
function SheetPicture({ size }: { size: CountMarkPageSize }) {
  const marks = useCountMarks();
  const picture = useRef<HTMLCanvasElement>(null);
  const taken = useRef(false);
  const frame = marks?.planFrame;
  const sheet = frame?.drawing && frame.drawing.answerId === marks?.answer?.answerId ? frame.drawing.canvas : null;
  const painted = frame?.painted;
  useLayoutEffect(() => {
    // Once: a zoom draws the sheet again, its small picture does not change.
    const context = picture.current?.getContext("2d");
    if (taken.current || !painted || !sheet?.current?.width || !context) return;
    const { width, height } = context.canvas;
    context.fillStyle = DESIGN_TOKENS.paper;
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = "high";
    context.drawImage(sheet.current, 0, 0, width, height);
    taken.current = true;
  }, [painted, sheet]);
  return <canvas ref={picture} width={MAP_PIXELS} height={Math.round(MAP_PIXELS * size.height / size.width)} aria-hidden="true"
    className="absolute inset-0 size-full rounded-tag bg-paper opacity-60" />;
}

const zoneState = (zone: ReviewZone) => {
  const left = reviewZoneLeft(zone);
  return left ? `${left} à relire` : zone.retained ? `relue, ${plural(zone.retained, "repère retenu", "repères retenus")}` : "aucun repère à relire";
};

function ZoneMap({ review, size }: { review: CountZoneReviewValue; size: CountMarkPageSize }) {
  const map = useRef<HTMLDivElement>(null);
  const { zones, zone, go } = review;
  const { columns, rows } = reviewZoneGrid(size);
  const current = zone.index;
  // The keyboard follows the zone shown while it is on the map; it starts there.
  const started = useRef(false);
  useEffect(() => {
    if (started.current && !map.current?.contains(document.activeElement)) return;
    started.current = true;
    map.current?.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true });
  }, [current]);
  return (
    <div ref={map} role="group" aria-label="Zones de la feuille" data-testid="reperes-zones-carte"
      className="relative grid max-w-full shrink-0 grow basis-56 self-start overflow-hidden rounded-tag border border-border-strong"
      style={{ aspectRatio: `${size.width} / ${size.height}`, maxWidth: `calc(17rem * ${size.width / size.height})`,
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
      <SheetPicture size={size} />
      {zones.map((each) => {
        const left = reviewZoneLeft(each);
        const shown = each.index === current;
        return (
          // eslint-disable-next-line mergeone/no-raw-primitive -- a cell of the sheet's map: it fills its share of the drawing, no button size fits
          <button key={each.index} type="button" tabIndex={shown ? 0 : -1} aria-current={shown ? "true" : undefined}
            aria-label={`Zone ${each.name}, ${zoneState(each)}`} data-zone={each.name} data-left={left} onClick={() => go(each.index)}
            className={cn("relative flex items-center justify-center border border-border-strong/60 text-sm font-semibold tabular-nums",
              "hover:bg-primary/10 focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              shown && "z-10 bg-primary/10 ring-2 ring-inset ring-primary")}>
            {left ? <span className="min-w-6 rounded-full border border-warning bg-paper px-1 py-px text-center text-foreground">{left}</span>
              : each.retained ? <span className="flex size-6 items-center justify-center rounded-full bg-success text-success-foreground">
                <Check aria-hidden="true" className="size-4" /></span> : null}
          </button>
        );
      })}
    </div>
  );
}

/** What a mark looked at alone asks, when the foot's own words do not say it. */
function questionWords(mark: CountMarkShown, kind: CountMarkQuestionKind | undefined, labels: Record<string, string>) {
  switch (kind) {
    case "twin": return "Un autre repère est au même endroit.";
    case "elsewhere": {
      const other = mark.mark?.others.find(({ state }) => state === "retained");
      return `Déjà retenu pour « ${(other && labels[other.itemId]) ?? "un autre poste"} ».`;
    }
    case "disagreement": return "Les lectures du plan ne sont pas d’accord.";
    case "doubt": return `Copie douteuse : ${symbolDoubtPhrase(symbolSearchDoubts(mark.mark))}.`;
    default: return null;
  }
}

export function CountZoneReview() {
  const review = useCountZoneReview();
  const marks = useCountMarks();
  const size = marks?.pageSize;
  if (!review || !marks || !size) return null;
  const { zone, held, last, left, next } = review;
  const active = zone.look.includes(marks.activeId ?? "") ? marks.shown.find(({ markId }) => markId === marks.activeId) : undefined;
  const question = active && questionWords(active, countMarkZoneQuestions(marks.shown, size).get(active.markId), marks.itemLabels);
  const big = "h-11 min-w-0 flex-1 gap-2 px-2";
  return (
    <div className="flex flex-wrap gap-4 border-b border-border px-4 py-3" data-testid="reperes-zones" data-zone={zone.name}>
      <ZoneMap review={review} size={size} />
      <div className="flex min-w-0 grow-[2] basis-56 flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <p className="min-w-0 text-sm text-muted-foreground" role="status">
            <span className="text-md font-semibold text-foreground">Zone {zone.name}</span>{" · "}
            {left ? zoneState(zone) : "feuille relue"}
          </p>
          <Button size="icon" variant="ghost" className="size-11 shrink-0" aria-label="Quitter la revue par zones" onClick={review.stop}>
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
        {marks.loaded?.nextAfter ? <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner aria-label="Chargement" className="size-3" />Lecture de tous les repères de la feuille…</p> : null}
        {zone.clear.length || zone.dismissed.length ? (
          <div role="group" aria-label={`Gestes sur la zone ${zone.name}`} className="flex gap-2">
            {zone.clear.length ? (
              <Button size="md" className={big} disabled={held} onClick={review.keep}>
                <Check aria-hidden="true" className="size-4" />Garder {zone.clear.length}<KeyChip>G</KeyChip>
              </Button>
            ) : null}
            {zone.dismissed.length ? (
              <Button size="md" variant="outline" className={big} disabled={held} onClick={review.dismiss}>
                <Trash2 aria-hidden="true" className="size-4" />Écarter {zone.dismissed.length}<KeyChip>X</KeyChip>
              </Button>
            ) : null}
          </div>
        ) : null}
        {zone.look.length ? (
          <Button size="md" variant={zone.clear.length || active ? "outline" : "primary"} className="h-11 gap-2 px-2" onClick={() => review.look(1)}>
            <Search aria-hidden="true" className="size-4" />{zone.look.length} à vérifier un par un<KeyChip>↓</KeyChip>
          </Button>
        ) : null}
        {question ? <p className="text-sm text-foreground" data-testid="reperes-zones-question">{question}</p> : null}
        {!reviewZoneLeft(zone) && next !== null ? (
          <Button size="md" className="h-11 gap-2 px-2" onClick={() => review.go(next)}>
            Zone suivante<ArrowRight aria-hidden="true" className="size-4" />
          </Button>
        ) : null}
        {last ? (
          <Button size="md" variant="ghost" className="h-11 w-fit gap-2 px-2" disabled={held} onClick={review.undo}>
            <Undo2 aria-hidden="true" className="size-4" />Annuler {last.name} · {last.count} {last.kind === "kept"
              ? (last.count > 1 ? "gardés" : "gardé") : (last.count > 1 ? "écartés" : "écarté")}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The zone under review on the plan: the rest of the sheet veiled, so what « Garder » and « Écarter » act on is what is
 * seen, and a ring around each mark they leave to be looked at alone.
 */
export function CountZoneLayer() {
  const review = useCountZoneReview();
  const shown = useCountMarks()?.shown;
  if (!review || !shown) return null;
  const { box, look } = review.zone;
  const share = (value: number) => `${value * 100}%`;
  const veil = "pointer-events-none absolute bg-surface/70";
  const ringed = new Set(look);
  return (
    <div aria-hidden="true" data-testid="reperes-zone-plan" data-zone={review.zone.name} className="pointer-events-none absolute inset-0">
      <span className={veil} style={{ left: 0, top: 0, width: "100%", height: share(box.y0) }} />
      <span className={veil} style={{ left: 0, top: share(box.y1), width: "100%", bottom: 0 }} />
      <span className={veil} style={{ left: 0, top: share(box.y0), width: share(box.x0), height: share(box.y1 - box.y0) }} />
      <span className={veil} style={{ left: share(box.x1), top: share(box.y0), right: 0, height: share(box.y1 - box.y0) }} />
      <span className="pointer-events-none absolute border-2 border-primary" style={{ left: share(box.x0), top: share(box.y0),
        width: share(box.x1 - box.x0), height: share(box.y1 - box.y0) }} />
      {shown.filter((mark) => ringed.has(mark.markId) && isDrawnCountMark(mark)).map((mark) => (
        <span key={mark.markId} className="pointer-events-none absolute size-8 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-warning"
          style={{ left: share(mark.x), top: share(mark.y) }} />
      ))}
    </div>
  );
}
