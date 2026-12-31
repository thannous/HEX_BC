"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ShownPageLabels } from "@/components/plan-traces/readShownPageLabels";
import { useHandMeasures } from "@/components/takeoff/hand-measures/handMeasuresContext";
import type { HandCarry } from "@/components/takeoff/hand-measures/useHandCarry";
import { KeyChip } from "@/components/takeoff/count-marks/CountMarksFoot";
import { Button } from "@/components/ui/button";
import { bareKeyMayDecide, workspaceContent } from "@/components/workspace";
import type { ItemDetailLine } from "@/lib/takeoff/item-detail";
import { isItemDetailFieldTarget } from "@/lib/takeoff/item-detail-keys";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import {
  agreedClue, clueFromLabel, preselectedMatch, rankPostesForClue, sheetPlaces, type PlanClue, type PosteMatch, type PreselectionMeasure,
} from "@/lib/takeoff/poste-preselection";
import { interiorAwayFrom, labelAt, labelsAlong, nearestOnPolylines } from "@/lib/takeoff/poste-preselection-labels";
import { cn } from "@/lib/utils";

import styles from "./item-detail.module.css";

/**
 * « Postes compatibles » (TI-807), at the head of « Liste des postes »: what the member points on the plan (the run
 * « Suivre un trait » selected, the stroke « Tracer » lays, a printed label tapped with « Suivre un trait ») is read in the
 * pipe labels printed beside it (readShownPageLabels.ts), and the postes of the list it may go to come first, ranked, each
 * with why (« EU Ø100 · PVC · ml »: poste-preselection.ts). The first is preselected: its button, or O, opens it on the
 * same page with what was pointed (useHandCarry.ts: the run selected again, the stroke in progress), and the member takes
 * it as always (« Prendre ce parcours », « Terminer », then « Retenir »). Nothing is taken, saved or retained here. With
 * nothing readable, the list stays as it is and says why in one line. The choice and its source stay shown on the next
 * postes until the member clears them or makes another.
 */

/** Shown at most; the others are counted. */
const SHOWN = 6;

type Pointed =
  | { kind: "trait"; page: number; polylines: PlanTracePoint[][]; anchor: PlanTracePoint; useAxis?: boolean; chosenAmong: boolean; single: boolean }
  | { kind: "label"; page: number; point: PlanTracePoint }
  | { kind: "stroke"; page: number; polylines: PlanTracePoint[][]; measure: PreselectionMeasure };

const SOURCE_WORDS: Record<Pointed["kind"], string> = { trait: "près du trait sélectionné", label: "libellé pointé", stroke: "près du tracé en cours" };
/**
 * A path between two taps (« Autre chemin » included) or « Tous les traits de ce style » is not carried: the poste would
 * select it again from one point as a single run, and its length would change in silence. The member selects it again there.
 */
// O without a poste preselected (preselectedMatch): a tie, or too little read to tell one.
const SEVERAL_FIT = "Plusieurs postes conviennent : choisissez-en un dans la liste.";
const TOO_LITTLE_READ = "Le plan n'en dit pas assez pour présélectionner : choisissez le poste dans la liste.";
const NOT_CARRIED = "Un chemin entre deux points ou des traits de même style ne se reportent pas : refaites la sélection dans le poste.";

/** A choice made in « Postes compatibles », and what the poste opens with. */
export type PreselectionChoice = {
  itemId: string;
  label: string;
  reasons: string;
  /** Where it was read: « « EU - PVC Ø100 » près du trait sélectionné, page 2 ». */
  source: string;
  carry: Pick<HandCarry, "page" | "tool" | "anchor" | "useAxis" | "points"> | null;
  /** Why what was pointed is not carried, when it is not. */
  note?: string;
};
export type PreselectionDecision = Omit<PreselectionChoice, "carry">;

let carries = 0;

/**
 * The detail's memory of a choice: the decision shown until cleared or replaced, and the carry for the poste it opens. A
 * carry belongs to that one switch: once a poste other than the one left or the one chosen is shown, it goes.
 */
export function usePreselectionChoice(itemId: string) {
  const [state, setState] = useState<{ decision: PreselectionDecision | null; carry: HandCarry | null; from: string | null; arrived: boolean }>(
    { decision: null, carry: null, from: null, arrived: false });
  if (state.carry && itemId === state.carry.itemId && !state.arrived) setState({ ...state, arrived: true });
  if (state.carry && itemId !== state.carry.itemId && (state.arrived || itemId !== state.from)) setState({ ...state, carry: null });
  const choose = useCallback((choice: PreselectionChoice, plan: string | null) => {
    const { carry, ...decision } = choice;
    setState({ decision, from: itemId, arrived: false,
      carry: carry && plan && choice.itemId !== itemId ? { ...carry, key: `report-${++carries}`, itemId: choice.itemId, plan } : null });
  }, [itemId]);
  const carried = useCallback((key: string) => setState((current) => (current.carry?.key === key ? { ...current, carry: null } : current)), []);
  const clear = useCallback(() => setState((current) => ({ ...current, decision: null })), []);
  return { decision: state.decision, carry: state.carry, choose, carried, clear };
}

const toPage = (points: readonly PlanTracePoint[], size: { width: number; height: number }) =>
  points.map((point) => ({ x: point.x * size.width, y: point.y * size.height }));
const toNormal = (point: { x: number; y: number }, size: { width: number; height: number }) => ({ x: point.x / size.width, y: point.y / size.height });

/**
 * The clue of what was pointed, read in the page's labels; null when none is readable there. Labels printed over each other
 * are illegible (readLabelBlocks marks them `superposed`): a tap on them reads nothing (« superposed »), and a run reads
 * the others beside it.
 */
function clueOf(pointed: Pointed, page: Extract<ShownPageLabels, { status: "read" }>, size: { width: number; height: number },
  planName: string | null): PlanClue | "superposed" | null {
  const places = sheetPlaces(planName, page.lines);
  if (pointed.kind === "label") {
    const label = labelAt(page.labels, toPage([pointed.point], size)[0]!);
    if (label?.superposed) return "superposed";
    return label ? agreedClue([clueFromLabel(label.text, { measure: "length", places })]) : null;
  }
  const legible = page.labels.filter((label) => !label.superposed);
  const along = labelsAlong(legible, pointed.polylines.map((points) => toPage(points, size))).slice(0, 12);
  const measure = pointed.kind === "stroke" ? pointed.measure : "length";
  return agreedClue(along.map((label) => clueFromLabel(label.text, { measure, places })));
}

export function PostePreselection({ lines, itemId, planName, decision, onChoose, onClear, onReveal }: {
  /** The list as it is loaded, in its order. */
  lines: readonly ItemDetailLine[];
  /** The poste shown. */
  itemId: string;
  /** The name of the plan shown: its level or zone, when it names one. */
  planName: string | null;
  decision: PreselectionDecision | null;
  onChoose: (choice: PreselectionChoice) => void;
  onClear: () => void;
  /** Asked once per new clue that proposes postes: the list is shown (a window closed opens). */
  onReveal?: () => void;
}) {
  const hand = useHandMeasures();
  const following = hand?.tool === "follow";
  // Each held by its hook for as long as it stands (a selection, a tap): a hover changes neither.
  const shown = following ? hand.follow.shown : null;
  const tappedAt = following ? hand.follow.tappedAt : null;
  const page = hand?.page ?? 0;
  // The stroke's points laid, never its tip following the pointer.
  const laid = hand?.tool === "trace" && hand.measure === "length" && hand.laid >= 2 ? JSON.stringify(hand.draft.slice(0, hand.laid)) : null;
  const pointed = useMemo<Pointed | null>(() => (shown ? { kind: "trait", page, polylines: shown.polylines, anchor: shown.anchor,
    useAxis: shown.axis?.taken, chosenAmong: (shown.kind === "run" || shown.kind === "axis") && shown.candidate > 0,
    single: shown.kind === "run" || shown.kind === "axis" }
    : tappedAt ? { kind: "label", page, point: tappedAt }
      : laid ? { kind: "stroke", page, polylines: [JSON.parse(laid) as PlanTracePoint[]], measure: "length" } : null), [laid, page, shown, tappedAt]);

  const reader = hand?.frame?.printedLabels ?? null;
  const size = hand?.frame?.size ?? null;
  const [read, setRead] = useState<{ reader: NonNullable<typeof reader>; result: ShownPageLabels | "failed" } | null>(null);
  const needed = pointed !== null;
  useEffect(() => {
    if (!reader || !needed) return;
    let live = true;
    void reader().then((result) => { if (live) setRead({ reader, result }); }, () => { if (live) setRead({ reader, result: "failed" }); });
    return () => { live = false; };
  }, [needed, reader]);
  const labels = read && read.reader === reader ? read.result : null;

  const reading = useMemo(() => (pointed && size && labels && labels !== "failed" && labels.status === "read"
    ? clueOf(pointed, labels, size, planName) : null), [labels, planName, pointed, size]);
  const superposed = reading === "superposed";
  const clue = superposed ? null : reading;
  // The list's postes as the ranking reads them, read again only when what it reads changes (the detail makes a new array
  // each render): a list read again with the same postes but another designation, section or unit ranks again.
  const toPoste = ({ itemId: id, label, sectionPath, expectedUnit }: ItemDetailLine) => ({ itemId: id, label, sectionPath, expectedUnit });
  const listKey = JSON.stringify(lines.map(toPoste));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by what the ranking reads, not by the array that carries it
  const postes = useMemo(() => lines.map(toPoste), [listKey]);
  const matches = useMemo<PosteMatch[]>(() => rankPostesForClue(clue, postes), [clue, postes]);
  const labelOf = useMemo(() => new Map(postes.map((poste) => [poste.itemId, poste.label])), [postes]);

  const choose = useCallback((match: PosteMatch) => {
    if (!pointed || !clue) return;
    const source = `« ${clue.printed} » ${SOURCE_WORDS[pointed.kind]}, page ${pointed.page}`;
    // The run is selected again from its own point nearest the tap: whatever the pointer's reach, the same run. One chosen
    // among several (« Trait suivant » at a junction or a crossing) is selected again from a point inside it away from the
    // tap: the tap's point, or halfway along it when they cross there, is shared with the others, where the first of them
    // would be selected again.
    const polylines = pointed.kind === "trait" && size ? pointed.polylines.map((points) => toPage(points, size)) : null;
    const tapped = pointed.kind === "trait" && size ? toPage([pointed.anchor], size)[0]! : null;
    const inside = pointed.kind === "trait" && polylines && tapped ? pointed.chosenAmong ? interiorAwayFrom(polylines, tapped)
      : nearestOnPolylines(polylines, tapped) : null;
    const anchor = inside && size ? toNormal(inside, size) : null;
    if (pointed.kind === "trait" && !pointed.single) {
      onChoose({ itemId: match.itemId, label: labelOf.get(match.itemId) ?? "Poste", reasons: match.reasons, source, carry: null,
        ...(match.itemId !== itemId ? { note: NOT_CARRIED } : {}) });
      return;
    }
    const carry = pointed.kind === "trait" ? { page: pointed.page, tool: "follow" as const, anchor: anchor ?? pointed.anchor,
      useAxis: pointed.useAxis, points: [] }
      : pointed.kind === "label" ? { page: pointed.page, tool: "follow" as const, anchor: null, points: [] }
        : { page: pointed.page, tool: "trace" as const, anchor: null, points: pointed.polylines[0] ?? [] };
    onChoose({ itemId: match.itemId, label: labelOf.get(match.itemId) ?? "Poste", reasons: match.reasons, source, carry });
  }, [clue, itemId, labelOf, onChoose, pointed, size]);

  // O: the preselected poste, from the plan or the list, as its button does (a field, a dialog or a modifier keep it). Without
  // one (a tie, a size alone), O opens nothing and says to choose in the list.
  const first = matches[0] ?? null;
  const preselected = useMemo(() => preselectedMatch(matches), [matches]);
  const [unchosen, setUnchosen] = useState<readonly PosteMatch[] | null>(null);
  const latest = useRef({ preselected, matches, choose });
  latest.current = { preselected, matches, choose };
  useEffect(() => {
    if (!first) return;
    const listener = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "o" || event.repeat || event.shiftKey || isItemDetailFieldTarget(event.target)
        || !bareKeyMayDecide(event, document.getElementById("dashboard-main-content") ?? document.body)
        || (event.target instanceof Element && event.target.closest("[role=dialog], [role=alertdialog]"))) return;
      event.preventDefault();
      if (latest.current.preselected) latest.current.choose(latest.current.preselected);
      else setUnchosen(latest.current.matches);
    };
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [first]);

  // Once per poste preselected: a list the member closed while the same poste stays first stays closed.
  const revealed = useRef<string | null>(null);
  const revealKey = first && pointed ? `${pointed.kind}|${pointed.page}|${first.itemId}` : null;
  useEffect(() => {
    if (!revealKey || revealed.current === revealKey) return;
    revealed.current = revealKey;
    onReveal?.();
  }, [onReveal, revealKey]);

  const status = !pointed ? null
    : !reader || labels === "failed" ? "Libellés du plan non lus : la liste reste dans son ordre."
      : !labels ? "Lecture des libellés de la page…"
        : labels.status === "none" ? labels.reason === "hidden_layer" ? "La page masque un calque : ses libellés ne sont pas lus, la liste reste dans son ordre."
          : "Aucun texte lisible sur cette page : la liste reste dans son ordre."
          : superposed ? "Libellés superposés à cet endroit, illisibles : la liste reste dans son ordre."
          : !clue ? `Aucun libellé de réseau ou de diamètre lisible ${SOURCE_WORDS[pointed.kind]} : la liste reste dans son ordre.`
            : !matches.length ? `« ${clue.printed} » : aucun poste compatible dans la liste chargée.` : null;
  // A tap in an empty spot of a page whose labels were read (after a take, beside the plan) says nothing; a page whose
  // labels cannot be read says why, and a reading under way waits silently.
  const quiet = pointed?.kind === "label" && !clue && !superposed && (!labels || (labels !== "failed" && labels.status === "read")) && Boolean(reader);
  if ((!pointed || quiet) && !decision) return null;
  return (
    <div className="border-b border-border-subtle" data-testid="postes-compatibles">
      {decision ? (
        <div className="flex items-start gap-2 px-4 py-2 text-xs" data-testid="postes-compatibles-choix">
          <p className="m-0 min-w-0 flex-1 text-muted-foreground">
            <span className="font-medium text-foreground">Choisi : {decision.label}</span>
            {decision.itemId === itemId ? " (affiché)" : null} - {decision.reasons} - d&apos;après {decision.source}
            {decision.note ? <span className="block">{decision.note}</span> : null}
          </p>
          <Button variant="ghost" size="xs" onClick={onClear}>Effacer</Button>
        </div>
      ) : null}
      {pointed && !quiet ? (
        <section aria-label="Postes compatibles" className="px-2 pb-2">
          <p role="status" className="m-0 px-2 pt-2 text-xs text-muted-foreground">
            {status ?? <><span className="font-medium text-foreground">Postes compatibles</span> - lu {SOURCE_WORDS[pointed.kind]} :
              « {clue?.printed} »</>}
          </p>
          {matches.length ? (
            <ul className={cn(styles.postes, "mt-1")}>
              {matches.slice(0, SHOWN).map((match) => (
                <li key={match.itemId}>
                  <Button type="button" variant={match === preselected ? "outline" : "ghost"} size="sm" onClick={() => choose(match)}
                    aria-keyshortcuts={match === preselected ? "O" : undefined}
                    data-testid={match === preselected ? "poste-preselectionne" : undefined}
                    aria-current={match.itemId === itemId ? "true" : undefined}
                    className={cn(workspaceContent.row, styles.twoLines, "h-auto w-full justify-start gap-2 font-normal")}>
                    <span className="flex min-w-0 flex-1 flex-col items-start text-start">
                      <span className={cn(styles.label, "font-medium text-foreground")}>{labelOf.get(match.itemId)}</span>
                      <span className="typo-meta">{match.reasons}{match.itemId === itemId ? " - affiché" : ""}</span>
                    </span>
                    {match === preselected ? <span className="flex shrink-0 items-center gap-1 text-xs text-foreground-secondary">Présélectionné<KeyChip>O</KeyChip></span> : null}
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
          {matches.length && !preselected ? (
            <p className="m-0 px-2 text-xs text-foreground" aria-live="polite" data-testid="postes-compatibles-a-choisir">
              {unchosen === matches ? matches.length > 1 ? SEVERAL_FIT : TOO_LITTLE_READ : null}
            </p>
          ) : null}
          {matches.length && pointed.kind === "trait" && !pointed.single ? <p className="m-0 px-2 text-xs text-muted-foreground">{NOT_CARRIED}</p> : null}
          {matches.length > SHOWN ? <p className="m-0 px-2 text-xs text-muted-foreground">et {matches.length - SHOWN} autres postes compatibles</p> : null}
        </section>
      ) : null}
    </div>
  );
}
