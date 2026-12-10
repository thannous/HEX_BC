"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { useHandMeasuresScope, type HandMeasuresTarget } from "@/components/takeoff/hand-measures/handMeasuresContext";
import type { HandMeasuresUnavailable } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { isRightRefusal } from "@/components/takeoff/item-detail/useCompletions";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { canRemoveRecordedCountMark, sameCountPage } from "@/lib/takeoff/count-marks-view";
import { createPlanShapesClient, type PlanShapesClient } from "@/lib/takeoff/plan-shapes/client";
import {
  PLAN_SHAPE_EDIT_REFUSALS, PLAN_SHAPE_READ_ONLY_LABELS, planShapeEditRefusal, visiblePlanShapes, type PlanShapeBox, type PlanShapeCommand,
  type PlanShapeGesture, type PlanShapeKind, type PlanShapesView, type PlanShapeView,
} from "@/lib/takeoff/plan-shapes/contracts";
import { planShapeBoxContains, roundPlanShapeBox } from "@/lib/takeoff/plan-shapes/geometry";
import { handMeasureCommandPage } from "@/lib/takeoff/plan-traces/hand-measures";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";

import {
  PlanShapesContext, type PlanShapesContextValue, type PlanShapesFrame, type PlanShapesNotice, type PlanShapesStatus, type PlanShapesWrite,
} from "./planShapesContext";

/** The sentences of the shapes' tool, in French as the interface is. */
export const PLAN_SHAPE_SENTENCES = {
  loading: "Chargement des formes du plan…",
  readFailed: "Les formes du plan n’ont pas pu être lues : touchez « Forme » pour réessayer.",
  refused: "Droits insuffisants : poser des formes sur ce plan n’est pas autorisé.",
  noPlan: "Les formes se posent sur un plan lu ou confirmé dans la préparation du métré de cette affaire.",
  notShown: "Le plan n’est pas encore affiché.",
  pageChanged: "La page affichée n’est pas celle où ces formes ont été posées : elles se consultent seulement.",
  noGeometry: "La géométrie de cette page est inconnue : aucune forme ne peut y être posée.",
  writeFailed: "Impossible d’enregistrer les formes du plan.",
  stale: "Les formes de cette page ont changé entre-temps : recommencez le geste.",
  posed: "Forme posée, à rattacher.",
  removed: "Forme retirée.",
  frozen: "Ce plan a déjà été envoyé au devis pour le poste de cette forme : elle ne change plus.",
  linkedHere: "Forme rattachée à ce poste.",
  linkedElsewhere: "Forme rattachée à « {poste} » : elle se voit désormais sur ce poste.",
  unlinked: "Forme détachée : elle est de nouveau à rattacher.",
  counted: "Repère ajouté au centre de la forme, non enregistré : enregistrez les repères du poste.",
} as const;

const newKey = () => crypto.randomUUID();

/**
 * The shapes of the copy of a plan the poste shown is read on, for its layer, its tool and its card: read once per copy
 * (every page, every poste: what a poste sees is chosen here, visiblePlanShapes), written by one command per gesture
 * under the page's revision. A stale revision is read again and the gesture replayed once under a new intention key;
 * a refusal is said with the command's own sentence and the shapes read again. The tool leaves when a hand measure, a
 * mark's placement or the search's rectangle takes the plan, and takes the plan from them when it turns on (« Symboles
 * identiques » puts it down as it arms, IdenticalSymbolsLayer). Nothing here is a quantity.
 */
export function PlanShapesScope({ projectId, target, page, unavailable = null, client: given, onRefused, children }: {
  projectId: string;
  /** The poste shown and the exact copy of its plan, as the hand measures have it; null where none may carry shapes. */
  target: HandMeasuresTarget | null;
  page: number;
  /**
   * Why no shape may lie on the plan shown, when there is no target: the hand tools' own reasons, of which the shapes say
   * the one without the poste's unit (`pick`), since they lie on a poste of any unit.
   */
  unavailable?: Pick<HandMeasuresUnavailable, "reason" | "pick"> | null;
  client?: PlanShapesClient;
  onRefused?: (caught: unknown) => boolean;
  children: ReactNode;
}) {
  const client = useMemo(() => given ?? createPlanShapesClient(projectId), [given, projectId]);
  const identity = target ? `${target.plan.logicalId.toLowerCase()}|${target.plan.contentSha256}` : null;
  const itemId = target?.itemId.toLowerCase() ?? null;
  const [view, setView] = useState<PlanShapesView | null>(null);
  const [status, setStatus] = useState<PlanShapesStatus>(identity ? "loading" : "none");
  const [frame, setFrame] = useState<PlanShapesFrame | null>(null);
  const [tool, setToolState] = useState(false);
  const [kind, setKind] = useState<PlanShapeKind>("circle");
  const [selection, setSelection] = useState<{ id: string; naming: boolean } | null>(null);
  const selectedId = selection?.id ?? null;
  const setSelectedId = useCallback((id: string | null) => setSelection(id ? { id, naming: false } : null), []);
  const [pending, setPending] = useState(0);
  const [notice, setNotice] = useState<PlanShapesNotice | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reads = useRef(0);
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const refusedRef = useRef(onRefused);
  refusedRef.current = onRefused;
  // The poste shown changes nothing read: only the copy does (identity).
  const targetRef = useRef(target);
  targetRef.current = target;

  const read = useCallback(async (): Promise<PlanShapesView | null> => {
    const asked = targetRef.current;
    const askedIdentity = identity;
    if (!asked || !askedIdentity) return null;
    const seq = ++reads.current;
    try {
      const next = await client.read({ planLogicalId: asked.plan.logicalId, planContentSha256: asked.plan.contentSha256, itemId: asked.itemId });
      if (seq !== reads.current || identityRef.current !== askedIdentity) return null;
      setView(next);
      setStatus("ready");
      return next;
    } catch (error) {
      if (seq !== reads.current || identityRef.current !== askedIdentity) return null;
      if (isRightRefusal(error) || (isTakeoffApiError(error) && error.status === 404)) {
        setStatus("refused");
        if (isRightRefusal(error)) refusedRef.current?.(error);
        return null;
      }
      setStatus("error");
      return null;
    }
  }, [client, identity]);

  // Another copy: what was shown of the former is let go, then the new one is read.
  useEffect(() => {
    setView(null);
    setSelectedId(null);
    setNotice(null);
    setLinking(null);
    setStatus(identity ? "loading" : "none");
    if (!identity) setToolState(false);
    void read();
  }, [identity, read, attempt, setSelectedId]);
  // Another page or poste: the selection was of what was shown.
  useEffect(() => setSelectedId(null), [page, itemId, setSelectedId]);

  // One tool takes the plan at a time: a hand measure, a mark's placement or the search's rectangle turned on, the shape
  // tool leaves.
  const hand = useHandMeasuresScope();
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const handTool = Boolean(hand?.tool || hand?.scaleFirst);
  const marking = Boolean(marks && marks.mode.kind !== "idle");
  const framing = Boolean(search?.selecting);
  const planTaken = handTool || marking || framing;
  useEffect(() => {
    if (planTaken) setToolState(false);
  }, [planTaken]);

  const pageView = view?.pages.find((entry) => entry.page === page) ?? null;
  const pointingBlocked = !frame ? null : pageView && !sameCountPage(pageView.geometry, frame.size) ? PLAN_SHAPE_SENTENCES.pageChanged
    : !pageView && !frame.geometry ? PLAN_SHAPE_SENTENCES.noGeometry : null;
  const readOnly = !view || view.edit.allowed ? null : view.edit.reason ? PLAN_SHAPE_READ_ONLY_LABELS[view.edit.reason] : PLAN_SHAPE_SENTENCES.refused;
  const reason = status === "none" ? unavailable?.pick ?? unavailable?.reason ?? PLAN_SHAPE_SENTENCES.noPlan
    : status === "loading" ? PLAN_SHAPE_SENTENCES.loading
      : status === "error" ? PLAN_SHAPE_SENTENCES.readFailed
        : status === "refused" ? PLAN_SHAPE_SENTENCES.refused
          : readOnly ?? pointingBlocked ?? (frame && frame.page === page ? null : PLAN_SHAPE_SENTENCES.notShown);
  const canEdit = reason === null;
  // The tool leaves when it can no longer pose (a page changed under it, a right lost).
  useEffect(() => {
    if (!canEdit) setToolState(false);
  }, [canEdit]);

  const sent = view?.sentItemIds;
  const removedItems = view?.removedItemIds;
  const frozen = useCallback((shape: PlanShapeView) => Boolean(shape.itemId && sent?.includes(shape.itemId)), [sent]);
  const unlinked = useCallback((shape: PlanShapeView) => !shape.itemId || Boolean(removedItems?.includes(shape.itemId)), [removedItems]);
  const shapes = useMemo(() => (pageView ? visiblePlanShapes(pageView.shapes, itemId, view?.removedItemIds ?? []) : []),
    [itemId, pageView, view?.removedItemIds]);

  const commandPage = useCallback(() => (target && frame ? handMeasureCommandPage({ plan: target.plan, page,
    registered: pageView?.geometry ?? null, frameGeometry: frame.geometry }) : null), [frame, page, pageView, target]);

  /**
   * One command on the page shown: the shapes read again once it is written. Not written, its sentence is said on the card,
   * or only given back (`quiet`) to the window the gesture was made in.
   */
  const send = useCallback(async (gestures: PlanShapeGesture[], quiet = false): Promise<PlanShapesWrite> => {
    const pageNow = commandPage();
    if (!pageNow) return { ok: false, message: PLAN_SHAPE_SENTENCES.notShown };
    const command: PlanShapeCommand = { command_version: 1, intent_key: newKey(), page: pageNow,
      seen_revision: pageView?.revision ?? 0, gestures };
    setPending((count) => count + 1);
    try {
      let result = await client.edit(command);
      if (result.outcome === "stale") {
        // Someone wrote on the page meanwhile: the gesture is replayed once on what it now holds.
        const fresh = await read();
        const revision = fresh?.pages.find((entry) => entry.page === pageNow.page)?.revision ?? 0;
        result = await client.edit({ ...command, intent_key: newKey(), seen_revision: revision });
        if (result.outcome === "stale") {
          if (!quiet) setNotice({ text: PLAN_SHAPE_SENTENCES.stale, tone: "danger" });
          void read();
          return { ok: false, message: PLAN_SHAPE_SENTENCES.stale };
        }
      }
      await read();
      return { ok: true };
    } catch (error) {
      if (isRightRefusal(error)) refusedRef.current?.(error);
      const refusal = isTakeoffApiError(error) ? planShapeEditRefusal(error.code) : null;
      const text = refusal ? PLAN_SHAPE_EDIT_REFUSALS[refusal]
        : isTakeoffApiError(error) && error.status >= 400 && error.status < 500 ? error.message : PLAN_SHAPE_SENTENCES.writeFailed;
      if (!quiet) setNotice({ text, tone: "danger" });
      // What the page holds may have changed: what is shown follows it.
      if (isTakeoffApiError(error) && (error.status === 404 || error.status === 409)) void read();
      return { ok: false, message: text };
    } finally {
      setPending((count) => count - 1);
    }
  }, [client, commandPage, pageView?.revision, read]);

  const pose = useCallback((box: PlanShapeBox) => {
    if (!canEdit) return;
    const id = newKey();
    void send([{ type: "add", id, kind, box: roundPlanShapeBox(box), label: null, item_id: null }]).then((written) => {
      if (written.ok) setNotice({ text: PLAN_SHAPE_SENTENCES.posed, tone: "success", undo: id, name: id });
    });
  }, [canEdit, kind, send]);

  const shapeById = useCallback((id: string) => view?.pages.flatMap((entry) => entry.shapes).find((shape) => shape.id === id) ?? null, [view]);

  const remove = useCallback((id: string) => {
    const shape = shapeById(id);
    if (!shape) return;
    void send([{ type: "remove", id }]).then((written) => {
      if (!written.ok) return;
      setSelection((current) => (current?.id === id ? null : current));
      setNotice({ text: PLAN_SHAPE_SENTENCES.removed, tone: "neutral",
        restore: { kind: shape.kind, box: shape.box, label: shape.label, itemId: shape.itemId } });
    });
  }, [send, shapeById]);

  const rename = useCallback((id: string, label: string | null) => {
    const trimmed = label?.trim() || null;
    return send([{ type: "label", id, label: trimmed }]).then((written) => written.ok);
  }, [send]);

  // « 1 par forme » on a poste counted in pieces: a mark of the poste at the shape's centre, through the marks' own session
  // (its word asked beside a retained mark, saved with the poste's marks), never a second count.
  const unit = target?.unit ?? null;
  const marksOpen = Boolean(marks && marks.status === "ready" && marks.answer && marks.page === page);
  const countable = useCallback((shape: PlanShapeView) => Boolean(itemId && shape.itemId === itemId && isTakeoffCountUnit(unit) && marksOpen),
    [itemId, marksOpen, unit]);
  const liveMarks = marks?.shown;
  const counted = useCallback((shape: PlanShapeView) => (liveMarks ?? []).some((mark) => canRemoveRecordedCountMark(mark.state)
    && planShapeBoxContains(shape.box, mark)), [liveMarks]);
  /** Whether the mark went into the marks' session (or asked its word there). */
  const countShape = useCallback((shape: PlanShapeView) => Boolean(marks && countable(shape) && !counted(shape)
    && marks.addAt({ x: (shape.box[0] + shape.box[2]) / 2, y: (shape.box[1] + shape.box[3]) / 2 })), [countable, counted, marks]);
  const count = useCallback((id: string) => {
    const shape = shapes.find((entry) => entry.id === id);
    if (shape && countShape(shape)) setNotice({ text: PLAN_SHAPE_SENTENCES.counted, tone: "success" });
  }, [countShape, shapes]);

  const attach = useCallback(async (id: string, to: string | null, label?: string | null): Promise<PlanShapesWrite> => {
    const shape = shapeById(id);
    if (!shape) return { ok: false, message: PLAN_SHAPE_EDIT_REFUSALS.TAKEOFF_SHAPES_SHAPE_NOT_FOUND };
    const next = to?.toLowerCase() ?? null;
    const written = await send([{ type: "link", id, item_id: next }], true);
    if (!written.ok) return written;
    const here = next !== null && next === itemId;
    // Linked elsewhere, the shape leaves this poste's plan: its selection goes with it.
    if (next && !here) setSelection((current) => (current?.id === id ? null : current));
    // Linked to the poste shown counted in pieces: counted at once, the mark said with the link.
    const countedNow = here && countShape({ ...shape, itemId: next });
    const said = !next ? PLAN_SHAPE_SENTENCES.unlinked : here ? PLAN_SHAPE_SENTENCES.linkedHere
      : PLAN_SHAPE_SENTENCES.linkedElsewhere.replace("{poste}", label ?? "ce poste");
    setNotice({ text: countedNow ? `${said} ${PLAN_SHAPE_SENTENCES.counted}` : said, tone: "success", relink: { id, itemId: shape.itemId } });
    return written;
  }, [countShape, itemId, send, shapeById]);

  const undoNotice = useCallback(() => {
    const held = notice;
    if (!held) return;
    setNotice(null);
    if (held.undo) {
      void send([{ type: "remove", id: held.undo }]);
    } else if (held.relink) {
      void send([{ type: "link", id: held.relink.id, item_id: held.relink.itemId }]);
    } else if (held.restore) {
      const { kind: restoredKind, box, label, itemId: restoredItem } = held.restore;
      void send([{ type: "add", id: newKey(), kind: restoredKind, box, label, item_id: restoredItem }]);
    }
  }, [notice, send]);

  const setTool = useCallback((on: boolean) => {
    if (on) {
      if (!canEdit) return;
      // The plan is the shape tool's: a hand measure, a mark's placement or the search's rectangle under way leaves.
      hand?.setTool(null);
      marks?.cancelMode();
      if (search?.selecting) search.cancel();
      setSelectedId(null);
    }
    setToolState(on);
  }, [canEdit, hand, marks, search, setSelectedId]);

  const value = useMemo<PlanShapesContextValue>(() => ({
    status, itemId, page, view, shapes, unavailable: reason, canEdit, frozen, unlinked, frame, setFrame,
    tool, setTool, planTaken, kind, setKind, pose, selectedId, naming: Boolean(selection?.naming),
    select: (id, options) => setSelection(id ? { id, naming: Boolean(options?.naming) } : null), remove, rename, linking, askLink: setLinking,
    attach, countable, counted, count, busy: pending > 0, notice,
    inform: (text) => setNotice({ text, tone: "neutral" }), dismissNotice: () => setNotice(null), undoNotice,
    retry: () => setAttempt((count) => count + 1),
  }), [attach, canEdit, count, countable, counted, frame, frozen, itemId, kind, linking, notice, page, pending, planTaken, pose, reason, remove, rename, selectedId, selection?.naming,
    setTool, shapes, status, tool, undoNotice, unlinked, view]);

  return <PlanShapesContext.Provider value={value}>{children}</PlanShapesContext.Provider>;
}
