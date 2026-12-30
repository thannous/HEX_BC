"use client";

import { ArrowRight, Check, LayoutGrid, Search, Trash2, Undo2, X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";

import { COUNT_MARKS_PANEL_ID, useCountMarks, type CountMarksPlanFrame } from "@/components/takeoff/count-marks/countMarksContext";
import { KeyChip } from "@/components/takeoff/count-marks/CountMarksFoot";
import { useCountZoneReview, useStartCountZoneReview, type CountZoneReviewValue } from "@/components/takeoff/count-marks/CountZoneReviewScope";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { revealWorkspaceWindow } from "@/components/workspace";
import { DESIGN_TOKENS } from "@/lib/design-tokens";
import { isDrawnCountMark, symbolSearchDoubts, type CountMarkPageSize, type CountMarkShown, type CountRegion } from "@/lib/takeoff/count-marks-view";
import { countMarkZoneQuestions, reviewZoneGrid, reviewZoneLeft, type CountMarkQuestionKind, type ReviewZone } from "@/lib/takeoff/count-marks-zones";
import { PLAN_BRING, type PlanBox } from "@/lib/takeoff/plan-bring";
import { symbolDoubtPhrase } from "@/lib/takeoff/symbol-doubt-words";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

/**
 * The review by zones in « Repères du poste »: the zone shown on the plan and its gestures, « Garder », « Écarter », and
 * the marks looked at alone; then the sheet itself, small, cut in its zones, each with what it still holds. The plan and
 * the map say the rest: the foot under it keeps the mark selected, the save and « Page n vérifiée ».
 */

/** How wide the sheet's picture is painted on the map, twice its size on screen so it stays sharp. */
const MAP_PIXELS = 720;
/** The least a zone of the map measures along a side, in rem: a very long sheet is stretched rather than cut in slivers. */
const MAP_CELL = 1.75;

/** Whether the keyboard was left on nothing: the element that held it went away. */
export function focusLost() {
  const focused = document.activeElement;
  return !focused || focused === document.body || !focused.isConnected;
}

/** « Revoir par zones », while the sheet has enough marks waiting in more than one zone. */
export function CountZoneReviewButton({ primary }: { primary: boolean }) {
  const start = useStartCountZoneReview();
  if (!start) return null;
  return (
    <Button size="md" variant={primary ? "primary" : "outline"} className="h-11 w-full shrink-0 gap-2 px-4" onClick={start}>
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

const zoneState = (zone: ReviewZone, reviewed: boolean) => {
  const left = reviewZoneLeft(zone);
  if (left) return `${left} à relire`;
  const done = [reviewed || zone.retained || zone.removed ? "relue" : "aucun repère", zone.retained ? plural(zone.retained, "gardé", "gardés") : null,
    zone.removed ? plural(zone.removed, "écarté", "écartés") : null];
  return done.filter(Boolean).join(", ");
};

function ZoneMap({ review, size, tall }: { review: CountZoneReviewValue; size: CountMarkPageSize;
  /** While a zone waits; once the sheet is reviewed, what remains is under it: verified, saved. */
  tall: boolean }) {
  const map = useRef<HTMLDivElement>(null);
  const { zones, zone, go, left: waiting, last, reviewed } = review;
  const { columns, rows } = reviewZoneGrid(size);
  const current = zone.index;
  // The keyboard starts on the zone shown and follows it while it is on the map. A gesture that took away the button it was
  // on (« Garder », « Zone suivante », « Annuler ») gives it back there; anywhere else, the member's focus stays.
  const started = useRef(false);
  useEffect(() => {
    if (started.current && !focusLost() && !map.current?.contains(document.activeElement)) return;
    started.current = true;
    map.current?.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true });
  }, [current, waiting, last?.count, last?.zone]);
  return (
    <div ref={map} role="group" aria-label="Zones de la feuille" data-testid="reperes-zones-carte"
      className="relative grid max-w-full shrink-0 grow basis-56 self-start overflow-hidden rounded-tag border border-border-strong"
      style={{ aspectRatio: `${size.width} / ${size.height}`, maxWidth: `calc(${tall ? 17 : 8}rem * ${size.width / size.height})`,
        minWidth: `${columns * MAP_CELL}rem`, minHeight: `${rows * MAP_CELL}rem`,
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
      <SheetPicture size={size} />
      {zones.map((each) => {
        const left = reviewZoneLeft(each);
        const shown = each.index === current, seen = reviewed(each);
        return (
          // eslint-disable-next-line mergeone/no-raw-primitive -- a cell of the sheet's map: it fills its share of the drawing, no button size fits
          <button key={each.index} type="button" tabIndex={shown ? 0 : -1} aria-current={shown ? "true" : undefined}
            aria-label={`Zone ${each.name}, ${zoneState(each, seen)}`} data-zone={each.name} data-left={left} onClick={() => go(each.index)}
            className={cn("relative flex items-center justify-center border border-border-strong/60 text-sm font-semibold tabular-nums",
              "hover:bg-primary/10 focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
              shown && "z-10 bg-primary/10 ring-2 ring-inset ring-primary")}>
            {left ? <span className="min-w-6 rounded-full border border-warning bg-paper px-1 py-px text-center text-foreground">{left}</span>
              : each.retained || each.removed || seen ? <span className={cn("flex size-6 items-center justify-center rounded-full",
                each.retained ? "bg-success text-success-foreground" : "border border-border-strong bg-paper text-muted-foreground")}>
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
    case "disagreement": return "Les lectures du plan ne sont pas d'accord.";
    case "doubt": return `Copie douteuse : ${symbolDoubtPhrase(symbolSearchDoubts(mark.mark))}.`;
    default: return null;
  }
}

/** An icon alone: its words are its name and its tooltip. */
const named = (words: string) => ({ "aria-label": words, title: words });

/** « Annuler B2 · 6 gardés »; a gesture that neither kept nor dismissed is only the last one. */
const undoWords = ({ zone, count, kind }: NonNullable<CountZoneReviewValue["last"]>) => zone && kind
  ? `Annuler ${zone} - ${count} ${kind === "kept" ? "gardé" : "écarté"}${count > 1 ? "s" : ""}` : "Annuler le dernier geste";

export function CountZoneReview() {
  const review = useCountZoneReview();
  const marks = useCountMarks();
  // Its window may stand under others in a column that scrolls: brought into view as the review opens.
  useEffect(() => revealWorkspaceWindow(COUNT_MARKS_PANEL_ID), []);
  const size = marks?.pageSize;
  if (!review || !marks || !size) return null;
  const { zone, keeps, dismisses, full, held, settling, last, left, next, readAgain } = review;
  const active = zone.look.includes(marks.activeId ?? "") ? marks.shown.find(({ markId }) => markId === marks.activeId) : undefined;
  const question = active && questionWords(active, countMarkZoneQuestions(marks.shown, size).get(active.markId), marks.itemLabels);
  const big = "h-11 min-w-0 flex-1 gap-2 px-2";
  // Held for a moment on a zone just reached (ZONE_SETTLE_MS): the button keeps the keyboard and its look.
  const act = { disabled: held || settling, focusableWhenDisabled: true, className: cn(big, settling && !held && "aria-disabled:opacity-100") };
  const nextZone = next === null || full ? null : (
    <Button size="md" variant={reviewZoneLeft(zone) ? "outline" : "primary"} className={big} onClick={review.goNext}>
      Zone suivante<ArrowRight aria-hidden="true" className="size-4" />
    </Button>
  );
  // The marks « Garder » leaves: beside « Écarter » when nothing else is left in the zone.
  const look = zone.look.length && !full ? (
    <Button size="md" variant={zone.clear.length || active ? "outline" : "primary"} className={big} title="Un par un" onClick={() => review.look(1)}>
      <Search aria-hidden="true" className="size-4" />Vérifier {zone.look.length}<KeyChip>↓</KeyChip>
    </Button>
  ) : null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-2 px-4 pt-1 pb-2" data-testid="reperes-zones" data-zone={zone.name}>
      {/* The gestures first: in a short window they are what must be seen, and the plan already shows the zone. */}
      <div className="flex min-w-0 grow-[2] basis-56 flex-col gap-2">
        <div className="flex items-center">
          <p className="min-w-0 flex-1 text-sm text-muted-foreground" role="status">
            <span className="text-md font-semibold text-foreground">Zone {zone.name}</span>{" - "}
            {left ? zoneState(zone, review.reviewed(zone)) : "feuille relue"}
          </p>
          {last ? (
            <Button size="md" variant="ghost" className="h-11 min-w-11 shrink-0 gap-1 px-2" disabled={held} focusableWhenDisabled onClick={review.undo}
              {...named(undoWords(last))}>
              <Undo2 aria-hidden="true" className="size-4" />{last.zone}
            </Button>
          ) : null}
          <Button size="icon" variant="ghost" className="-mr-2 size-11 shrink-0" onClick={review.stop} {...named("Quitter la revue par zones")}>
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
        {readAgain ? <p className="flex items-center justify-between gap-2 text-sm text-foreground" role="alert">
          Des repères n&apos;ont pas pu être lus.
          <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={readAgain}>Réessayer</Button>
        </p> : marks.loaded?.nextAfter ? <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner aria-label="Chargement" className="size-3" />Lecture de tous les repères de la feuille…</p> : null}
        {full && left ? <p className="text-sm text-foreground" data-testid="reperes-zones-plein">Enregistrez vos gestes pour continuer.</p> : null}
        {keeps.length || dismisses.length || look ? (
          <div role="group" aria-label={`Gestes sur la zone ${zone.name}`} className="flex gap-2">
            {keeps.length ? (
              <Button size="md" {...act} onClick={review.keep}>
                <Check aria-hidden="true" className="size-4" />Garder {keeps.length}<KeyChip>C</KeyChip>
              </Button>
            ) : look}
            {dismisses.length ? (
              <Button size="md" variant="outline" {...act} onClick={review.dismiss}>
                <Trash2 aria-hidden="true" className="size-4" />Écarter {dismisses.length}<KeyChip>X</KeyChip>
              </Button>
            ) : nextZone}
          </div>
        ) : null}
        {keeps.length && look ? <div className="flex">{look}</div> : null}
        {question ? <p className="text-sm text-foreground" data-testid="reperes-zones-question">{question}</p> : null}
        {!reviewZoneLeft(zone) && nextZone ? <div className="flex">{nextZone}</div> : null}
      </div>
      <ZoneMap review={review} size={size} tall={left > 0} />
    </div>
  );
}

/** Whether a part of the page holds a zone whole, to a hair (the rounding of the view's numbers). */
const holds = (part: CountRegion | null, zone: PlanBox) => part !== null
  && zone.x0 >= part.x0 - 0.002 && zone.y0 >= part.y0 - 0.002 && zone.x1 <= part.x1 + 0.002 && zone.y1 <= part.y1 + 0.002;

/**
 * The zone under review on the plan: the rest of the sheet veiled, so what « Garder » and « Écarter » act on is what is
 * seen, and a ring around each mark they leave to be looked at alone.
 */
function ZoneShown({ zone, asked, shown, frame }: { zone: ReviewZone; asked: number; shown: readonly CountMarkShown[]; frame: CountMarksPlanFrame }) {
  const { box, look } = zone;
  // The zone is shown each time it is asked for; laid anew since (a panel opened, the frame resized), it is shown again
  // once a panel covers part of it, unless the member moved the plan.
  const brought = useRef<{ asked: number; movedAt: number } | null>(null);
  const show = useEffectEvent(() => {
    const last = brought.current;
    if (last?.asked === asked && (frame.movedAt() !== last.movedAt || holds(frame.clear(), box))) return;
    if (frame.bring) frame.bring(box, { share: PLAN_BRING.zoneShare });
    else frame.centre({ x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 });
    brought.current = { asked, movedAt: frame.movedAt() };
  });
  useEffect(() => show(), [asked, frame.placement]);
  const share = (value: number) => `${value * 100}%`;
  const veil = "pointer-events-none absolute bg-surface/70";
  const ringed = new Set(look);
  return (
    <div aria-hidden="true" data-testid="reperes-zone-plan" data-zone={zone.name} className="pointer-events-none absolute inset-0">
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

export function CountZoneLayer() {
  const review = useCountZoneReview();
  const marks = useCountMarks();
  return review && marks?.planFrame ? <ZoneShown zone={review.zone} asked={review.asked} shown={marks.shown} frame={marks.planFrame} /> : null;
}
