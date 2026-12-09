"use client";

import { useCallback, useMemo, useRef, useState } from "react";

import {
  PLAN_TRACE_EDIT_REFUSALS,
  type PlanTraceAddGesture,
  type PlanTraceCommand,
  type PlanTraceOverlapReason,
} from "@/lib/takeoff/plan-traces/api-contracts";
import type { PlanTraceHandScale, PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { planTraceScale } from "@/lib/takeoff/plan-traces/scale";
import { checkTraceOverlaps, overlapCheckTooLarge, type OverlapKind, type OverlapTrace, type TraceOverlapCheck }
  from "@/lib/takeoff/plan-traces/trace-overlap";
import { planTraceValue, sumPlanTraceValues, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { pointsToMetres, squarePointsToSquareMetres } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

/**
 * The warning before a tracé is kept over one already kept on its page, for any poste (trace-overlap.ts): the screen's
 * part of the check the server makes again on the command. A gesture that keeps tracés (« Terminer », « Enregistrer la
 * zone », « Prendre », « Rétablir ») hands its adds and how to send them (`go`) to `gate`: sent at once when they overlap
 * nothing; else held, shown on the plan and in the stroke card, until the member keeps them « quand même » (a reason
 * when another poste is concerned), keeps them without the common part, or cancels. A surface, filled or traced by hand,
 * over its own poste's surface is refused with D88's sentence, as the server refuses it.
 */

export type HandOverlapAccepted = NonNullable<PlanTraceCommand["overlaps_accepted"]>;
/** How a gesture sends what it keeps: the adds (the same, or cut), what was accepted, each add's original identity. */
export type HandOverlapGo = (adds: PlanTraceAddGesture[], accepted: HandOverlapAccepted, origins: ReadonlyMap<string, string>) => void;

/** The warning as the card and the layer show it. */
export type HandOverlapShown = {
  /** One per warning: a new one starts its choices afresh. */
  serial: number;
  kind: OverlapKind;
  /** Each poste whose tracé is overlapped, this poste first: its designation (null: this poste) and what is shared. */
  postes: Array<{ itemId: string; label: string | null; shared: PlanTraceValue | null }>;
  /** What is shared, counted once. */
  shared: PlanTraceValue | null;
  /** Where, on the plan: the common stretches or pieces, and the tracés overlapped (another poste's are not drawn otherwise). */
  pieces: Array<{ kind: OverlapKind; points: PlanTracePoint[] }>;
  others: Array<{ kind: OverlapKind; points: PlanTracePoint[] }>;
  /** Another poste is concerned: « Retenir quand même » asks why. */
  needsReason: boolean;
  /** What « Retirer la partie commune » keeps, or null where nothing would be left or the shape cannot be cut. */
  left: { count: number; value: PlanTraceValue | null } | null;
  keep: (reason: PlanTraceOverlapReason | null) => void;
  trim: () => void;
  cancel: () => void;
};

type Pending = { serial: number; page: number; adds: PlanTraceAddGesture[]; checks: TraceOverlapCheck[]; go: HandOverlapGo };
type ValueContext = { scale: VectorPageRecord["scale"] | null; hand: PlanTraceHandScale | null; size: PlanPageSize | null };

/** What an add shares, in metres or square metres at the scale its own shape may use; « Sans échelle » as a refusal. */
function sharedValue(kind: OverlapKind, shared: number, shape: PlanTracePoint[], context: ValueContext): PlanTraceValue | null {
  if (!context.size) return null;
  const scale = planTraceScale({ scale: context.scale, hand: context.hand, size: context.size, shape: { kind, points: shape } });
  if (!scale.usable) return { measure: kind, refused: scale.sentence };
  return kind === "length" ? { measure: "length", metres: pointsToMetres(shared, scale.denominator), scale }
    : { measure: "surface", squareMetres: squarePointsToSquareMetres(shared, scale.denominator), scale };
}

const sumOf = (values: Array<PlanTraceValue | null>) => {
  const known = values.filter((value): value is PlanTraceValue => value !== null);
  if (!known.length) return null;
  const sum = sumPlanTraceValues(known);
  const first = known.find((value) => !("refused" in value));
  if ("refused" in sum || !first || "refused" in first) return known[0]!;
  return first.measure === "length" ? { ...first, metres: sum.total } : { ...first, squareMetres: sum.total };
};

export function useHandOverlap(input: {
  page: number;
  itemId: string;
  /** The tracés kept on the page shown, every poste's, with those this screen saved not read back yet. */
  live: readonly OverlapTrace[];
  labels: Readonly<Record<string, string>>;
  context: ValueContext;
  /** Says a sentence on the card (and to assistive tech). */
  say: (text: string, tone: "warning" | "neutral") => void;
  newKey: () => string;
}) {
  const { page, itemId, live, labels, context, say, newKey } = input;
  const [pending, setPending] = useState<Pending | null>(null);
  const serial = useRef(0);

  /** Sends the adds at once when they overlap nothing; else holds them for the member's choice. */
  const gate = useCallback((adds: PlanTraceAddGesture[], go: HandOverlapGo) => {
    const size = context.size;
    // More points than the page keeps: not compared here (the server refuses the command with its sentence).
    const checks = size && !overlapCheckTooLarge(adds, live) ? checkTraceOverlaps(adds.map((add) => ({ id: add.id, itemId: add.item_id,
      kind: add.kind, origin: add.origin, points: add.points })), live, size) : [];
    if (!checks.length) {
      setPending(null);
      go(adds, [], new Map());
      return;
    }
    if (checks.some((check) => check.refused)) {
      setPending(null);
      say(PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_FILL_OVERLAP, "warning");
      return;
    }
    serial.current += 1;
    setPending({ serial: serial.current, page, adds, checks, go });
  }, [context.size, live, page, say]);

  const gateRef = useRef(gate);
  gateRef.current = gate;
  const clear = useCallback(() => setPending(null), []);

  const shown = useMemo((): HandOverlapShown | null => {
    if (!pending || pending.page !== page) return null;
    const { adds, checks, go } = pending;
    const addOf = (id: string) => adds.find((add) => add.id.toLowerCase() === id.toLowerCase())!;
    const kind = checks[0]!.kind;
    const byPoste = new Map<string, Array<PlanTraceValue | null>>();
    for (const check of checks) {
      for (const entry of check.with) {
        byPoste.set(entry.itemId, [...(byPoste.get(entry.itemId) ?? []), sharedValue(check.kind, entry.shared, addOf(check.id).points, context)]);
      }
    }
    const postes = [...byPoste].map(([poste, values]) => ({ itemId: poste, label: poste === itemId.toLowerCase() || poste === itemId ? null
      : labels[poste] ?? "Un autre poste", shared: sumOf(values) })).sort((left, right) => Number(left.label !== null) - Number(right.label !== null));
    const overlapped = new Set(checks.flatMap((check) => check.with.map((entry) => entry.traceId)));
    // What each add keeps once cut: itself when it overlaps nothing, else its pieces left (identities given at the cut).
    const cut = adds.flatMap((add) => {
      const check = checks.find((entry) => entry.id.toLowerCase() === add.id.toLowerCase());
      return !check ? [{ add, whole: true }] : (check.trimmed ?? []).map((points) => ({ add: { ...add, points }, whole: false }));
    });
    const valueOf = (add: PlanTraceAddGesture) => (context.size ? planTraceValue({ kind: add.kind, points: add.points },
      { scale: context.scale, hand: context.hand, size: context.size }) : null);
    return {
      serial: pending.serial,
      kind,
      postes,
      shared: sumOf(checks.map((check) => sharedValue(check.kind, check.shared, addOf(check.id).points, context))),
      pieces: checks.flatMap((check) => check.with.flatMap((entry) => entry.pieces.map((points) => ({ kind: check.kind, points })))),
      others: live.filter((trace) => overlapped.has(trace.id)).map((trace) => ({ kind: trace.kind, points: [...trace.points] })),
      needsReason: checks.some((check) => check.with.some((entry) => !entry.samePoste)),
      left: cut.length ? { count: cut.length, value: sumOf(cut.map(({ add }) => valueOf(add))) } : null,
      keep: (reason) => {
        setPending(null);
        go(adds, checks.map((check) => ({ id: check.id, reason: check.with.some((entry) => !entry.samePoste) ? reason : null })), new Map());
      },
      trim: () => {
        if (!cut.length) return;
        setPending(null);
        const sent = cut.map(({ add, whole }) => ({ from: add.id, add: whole ? add : { ...add, id: newKey() } }));
        const origins = new Map(sent.map(({ add, from }) => [add.id, from]));
        // Checked again: the pieces of a run that doubles back over itself overlap each other, and say so here rather
        // than in the server's answer. What a second cut keeps still names the run it comes from.
        gateRef.current(sent.map(({ add }) => add), (adds2, accepted2, origins2) => go(adds2, accepted2,
          new Map(adds2.map((add) => {
            const via = origins2.get(add.id) ?? add.id;
            return [add.id, origins.get(via) ?? via];
          }))));
      },
      cancel: () => setPending(null),
    };
  }, [context, itemId, labels, live, newKey, page, pending]);

  return { gate, shown, clear, pending: pending !== null };
}
