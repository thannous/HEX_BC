"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { useHandMeasuresScope, type HandMeasuresTarget } from "@/components/takeoff/hand-measures/handMeasuresContext";
import type { HandMeasuresUnavailable } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { useSharedBands } from "@/components/takeoff/shared-bands/sharedBandsContext";
import { isRightRefusal } from "@/components/takeoff/item-detail/useCompletions";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { sameCountPage } from "@/lib/takeoff/count-marks-view";
import { createPlanShapesClient, type PlanShapesClient } from "@/lib/takeoff/plan-shapes/client";
import {
  PLAN_SHAPE_EDIT_REFUSALS, PLAN_SHAPE_READ_ONLY_LABELS, planShapeEditRefusal, visiblePlanShapes, type PlanShapeCommand,
  type PlanShapeGesture, type PlanShapeKind, type PlanShapesView, type PlanShapeView,
} from "@/lib/takeoff/plan-shapes/contracts";
import { planShapeBoxContains, roundPlanShapeBox } from "@/lib/takeoff/plan-shapes/geometry";
import { handMeasureCommandPage } from "@/lib/takeoff/plan-traces/hand-measures";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";

import {
  PlanShapesContext, type PlanShapeCountState, type PlanShapesContextValue, type PlanShapesFrame, type PlanShapesNotice, type PlanShapesStatus,
  type PlanShapePreview, type PlanShapesWrite,
} from "./planShapesContext";

/** The sentences of the shapes' tool, in French as the interface is. */
export const PLAN_SHAPE_SENTENCES = {
  loading: "Chargement des formes du plan…",
  readFailed: "Les formes du plan n’ont pas pu être lues : touchez « Forme » pour réessayer.",
  refused: "Droits insuffisants : poser des formes sur ce plan n’est pas autorisé.",
  noPlan: "Les formes se posent sur un plan lu ou confirmé dans la préparation du métré de cette affaire.",
  unverified: "Le PDF affiché n’est pas vérifié contre le périmètre validé de ce plan : aucune forme ne s’y lit ni ne s’y pose.",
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
  countAsked: "Un repère retenu est tout près du centre de la forme : dites s’il s’agit du même objet.",
  proposedInside: "Un repère proposé est déjà dans la forme : vérifiez-le dans « Repères du poste ».",
  partial: "Les repères de cette page ne sont pas tous lus : la forme ne peut pas être comptée d’ici.",
} as const;

const newKey = () => crypto.randomUUID();

type CountMarksNow = ReturnType<typeof useCountMarks>;

/** What counting a shape is for the poste shown and its marks on the page shown (PlanShapesContextValue.countState). */
function shapeCountState(input: { marks: CountMarksNow; itemId: string | null; unit: string | null; page: number; shape: PlanShapeView })
  : PlanShapeCountState | null {
  const { marks, itemId, unit, page, shape } = input;
  if (!itemId || shape.itemId !== itemId || !isTakeoffCountUnit(unit)) return null;
  if (!marks || marks.status !== "ready" || !marks.answer || marks.page !== page) return null;
  const inside = marks.shown.filter((mark) => planShapeBoxContains(shape.box, mark));
  // Only a retained mark counts in the poste's total; a proposal within the shape is verified, never doubled.
  if (inside.some((mark) => mark.state === "retained")) return "counted";
  if (inside.some((mark) => mark.state === "proposed" || mark.state === "to_attribute" || mark.state === "pending")) return "proposed";
  return marks.loaded?.nextAfter ? "partial" : "count";
}

/**
 * What a gesture on a shape found it to be, to tell whether someone else changed it before a replay: its content and its
 * last change (who, when), so that a change undone by a colleague still reads as a change.
 */
const shapeSeen = (shape: PlanShapeView | undefined) => (shape
  ? JSON.stringify([shape.kind, shape.box, shape.label, shape.itemId, shape.changedBy, shape.changedAt]) : null);

/** Where a gesture was made: the copy and the page shown then. Its notice belongs there. */
type Origin = { copy: string | null; page: number };
/** What a write gives back: written, the shapes as read again after it (null when that read failed or was set aside). */
type Written = PlanShapesWrite & { fresh?: PlanShapesView | null };

/** A shape of a page of what was read. */
const shapeOn = (read: PlanShapesView | null, page: number, id: string) => read?.pages.find((entry) => entry.page === page)
  ?.shapes.find((shape) => shape.id === id);

/**
 * The shapes of the copy of a plan the poste shown is read on, for its layer, its tool and its card: read once per copy
 * (every page, every poste: what a poste sees is chosen here, visiblePlanShapes), written by one command per gesture
 * under the page's revision. A stale revision is read again and the gesture replayed once under a new intention key;
 * a refusal is said with the command's own sentence and the shapes read again. The tool leaves when a hand measure, a
 * mark's placement or the search's rectangle takes the plan, and takes the plan from them when it turns on (« Symboles
 * identiques » puts it down as it arms, IdenticalSymbolsLayer). Nothing here is a quantity.
 */
export function PlanShapesScope({ projectId, target: offered, unverified = false, page, unavailable = null, client: given, onRefused,
  children }: {
  projectId: string;
  /** The poste shown and the exact copy of its plan, whatever the poste's unit; null where none may carry shapes. */
  target: HandMeasuresTarget | null;
  /**
   * A plan framed by a perimeter whose PDF shown is not (yet) checked to be the validated copy's bytes: no shape is read
   * nor posed on it, as no tracé is.
   */
  unverified?: boolean;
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
  const target = unverified ? null : offered;
  const identity = target ? `${target.plan.logicalId.toLowerCase()}|${target.plan.contentSha256}` : null;
  const itemId = target?.itemId.toLowerCase() ?? null;
  const [view, setView] = useState<PlanShapesView | null>(null);
  const [status, setStatus] = useState<PlanShapesStatus>(identity ? "loading" : "none");
  const [frame, setFrame] = useState<PlanShapesFrame | null>(null);
  const [tool, setToolState] = useState(false);
  const [eraser, setEraser] = useState<{ identity: string | null; itemId: string | null; page: number } | null>(null);
  const [kind, setKind] = useState<PlanShapeKind>("circle");
  const [selection, setSelection] = useState<{ id: string; naming: boolean } | null>(null);
  const selectedId = selection?.id ?? null;
  const [labelChanged, setLabelChanged] = useState(false);
  const setSelectedId = useCallback((id: string | null) => setSelection(id ? { id, naming: false } : null), []);
  const [pending, setPending] = useState(0);
  const [held, setHeld] = useState<(PlanShapesNotice & Origin) | null>(null);
  const [linking, setLinking] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const reads = useRef(0);
  // The latest revision known of each page (read, or given back by a write), and the commands in the order they were made:
  // one at a time, each under the revision the one before it left, so quick gestures never race one another.
  const revisions = useRef(new Map<number, number>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  // The shapes as last read, for the commands (the view state lags a render behind a read).
  const known = useRef<PlanShapesView | null>(null);
  const identityRef = useRef(identity);
  identityRef.current = identity;
  const refusedRef = useRef(onRefused);
  refusedRef.current = onRefused;
  // The poste shown changes nothing read: only the copy does (identity).
  const targetRef = useRef(target);
  targetRef.current = target;
  const whereRef = useRef<Origin>({ copy: identity, page });
  whereRef.current = { copy: identity, page };
  /**
   * Says a notice on the card for the gesture made at `from` (the copy and page shown now, by default): an answer that
   * comes back after the member moved to another page or copy is not said, since what it offers to undo, name or link
   * would be sent to the page shown (a shape restored on the wrong page).
   */
  const say = useCallback((next: PlanShapesNotice | null, from?: Origin) => {
    const origin = from ?? whereRef.current;
    if (next && (origin.copy !== whereRef.current.copy || origin.page !== whereRef.current.page)) return;
    setHeld(next ? { ...next, ...origin } : null);
  }, []);
  // Only the notice of the copy and page shown is shown.
  const notice = held && held.copy === identity && held.page === page ? held : null;

  const read = useCallback(async (): Promise<PlanShapesView | null> => {
    const asked = targetRef.current;
    const askedIdentity = identity;
    // A read for a copy no longer shown (asked by a write that ended late) reads nothing: it would set aside the read of
    // the copy shown, which would then never land.
    if (!asked || !askedIdentity || identityRef.current !== askedIdentity) return null;
    const seq = ++reads.current;
    try {
      const next = await client.read({ planLogicalId: asked.plan.logicalId, planContentSha256: asked.plan.contentSha256, itemId: asked.itemId });
      if (seq !== reads.current || identityRef.current !== askedIdentity) return null;
      revisions.current = new Map(next.pages.map((entry) => [entry.page, entry.revision]));
      known.current = next;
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
    revisions.current = new Map();
    known.current = null;
    setSelectedId(null);
    setHeld(null);
    setLinking(null);
    setStatus(identity ? "loading" : "none");
    if (!identity) setToolState(false);
    void read();
  }, [identity, read, attempt, setSelectedId]);
  // Another page or poste: the selection was of what was shown.
  useEffect(() => setSelectedId(null), [page, itemId, setSelectedId]);
  // Another page: what the card offers to undo, name or link was done on the former one, whose commands it would send to
  // this one (a shape restored on the wrong page). An answer still on its way is not said either (`say`).
  useEffect(() => setHeld(null), [page]);

  // One tool takes the plan at a time: a hand measure, a mark's placement or the search's rectangle turned on, the shape
  // tool leaves.
  const hand = useHandMeasuresScope();
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  const bands = useSharedBands();
  const handTool = Boolean(hand?.tool || hand?.scaleFirst);
  const marking = Boolean(marks && marks.mode.kind !== "idle");
  const framing = Boolean(search?.selecting);
  const [yielding, setYielding] = useState(false);
  const anotherTool = handTool || marking || framing || yielding;
  useEffect(() => {
    if (anotherTool) setToolState(false);
  }, [anotherTool]);

  const pageView = view?.pages.find((entry) => entry.page === page) ?? null;
  const pointingBlocked = !frame ? null : pageView && !sameCountPage(pageView.geometry, frame.size) ? PLAN_SHAPE_SENTENCES.pageChanged
    : !pageView && !frame.geometry ? PLAN_SHAPE_SENTENCES.noGeometry : null;
  const readOnly = !view || view.edit.allowed ? null : view.edit.reason ? PLAN_SHAPE_READ_ONLY_LABELS[view.edit.reason] : PLAN_SHAPE_SENTENCES.refused;
  const reason = status === "none" ? (unverified && offered ? PLAN_SHAPE_SENTENCES.unverified : null) ?? unavailable?.pick
      ?? unavailable?.reason ?? PLAN_SHAPE_SENTENCES.noPlan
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

  // The eraser never abandons a draft or acts on a new sheet. A transient write pauses it until the view is fresh.
  const hasTrace = Boolean(hand?.canEdit && hand.page === page && hand.traces.length);
  const hasShape = canEdit && shapes.some(shape => !frozen(shape));
  const draft = hand?.laid || hand?.pausedTrace || hand?.pick.picked || hand?.overlap || hand?.follow.shown ||
    hand?.fill.shown || (hand?.tool === "scale" && hand.scaleDraft.from) || bands?.drawing || bands?.drawn;
  const eraserUnavailable = pending || hand?.settling || linking ? "Une opération est en cours."
    : labelChanged ? "Enregistrez le libellé de la forme ou fermez sa fiche."
    : draft ? "Terminez ou annulez le dessin en cours."
    : hasTrace || hasShape ? null
    : shapes.length && canEdit ? PLAN_SHAPE_SENTENCES.frozen
    : hand?.traces.length && !hand.canEdit ? hand.readOnly ?? hand.pointingBlocked ?? "Tracés en lecture seule."
    : reason ?? "Aucune forme ni aucun tracé à retirer sur cette page.";
  const erasing = Boolean(eraser && eraser.identity === identity && eraser.itemId === itemId && eraser.page === page &&
    !tool && !handTool && !marking && !framing && !bands?.drawing && !linking && !selectedId && (hasShape || hasTrace));
  const planTaken = anotherTool || erasing;
  useEffect(() => {
    if (!erasing) setEraser(null);
  }, [erasing]);

  const setErasing = useCallback((on: boolean) => {
    if (!on) { setEraser(null); return; }
    if (eraserUnavailable) return;
    if (handTool) hand?.setTool(null);
    if (hand?.selectedId) hand.select(null);
    if (marking) marks?.cancelMode();
    if (marks?.activeId) marks.select(null);
    if (search?.selecting) search.cancel();
    if (bands?.selectedId) bands.select(null);
    setSelectedId(null);
    setToolState(false);
    setEraser({ identity, itemId, page });
  }, [bands, eraserUnavailable, hand, handTool, identity, itemId, marking, marks, page, search, setSelectedId]);

  const commandPage = useCallback(() => (target && frame ? handMeasureCommandPage({ plan: target.plan, page,
    registered: pageView?.geometry ?? null, frameGeometry: frame.geometry }) : null), [frame, page, pageView, target]);

  type CommandPage = NonNullable<ReturnType<typeof commandPage>>;
  /**
   * One command, under the latest revision known of its page; a stale revision is read again and the gesture replayed
   * once, unless a shape it changes is no longer as the gesture found it (`seen`, taken when the gesture was made).
   */
  const write = useCallback(async (pageNow: CommandPage, gestures: PlanShapeGesture[], quiet: boolean, seen: (string | null)[],
    from: Origin, preview?: PlanShapePreview): Promise<Written> => {
    const copy = identityRef.current;
    const command: PlanShapeCommand = { command_version: 1, intent_key: newKey(), page: pageNow,
      seen_revision: revisions.current.get(pageNow.page) ?? 0, gestures };
    const targets = gestures.flatMap((gesture) => (gesture.type === "add" ? [] : [gesture.id]));
    const stale = () => {
      if (!quiet) say({ text: PLAN_SHAPE_SENTENCES.stale, tone: "danger" }, from);
      return { ok: false as const, message: PLAN_SHAPE_SENTENCES.stale };
    };
    // A preview was confirmed on a particular revision. Never replay it onto a newer page.
    if (preview && (preview.revision !== command.seen_revision || copy !== from.copy || whereRef.current.page !== from.page ||
        known.current?.viewerId !== preview.viewer || !known.current.edit.allowed)) return stale();
    // No answer (the network, a timeout, the server's failure): the same command once more, whose intention key makes it a
    // replay if it was written. A refusal (4xx) is final.
    const edit = (sent: PlanShapeCommand) => client.edit(sent).catch((error: unknown) => {
      if (isTakeoffApiError(error) && error.status >= 400 && error.status < 500) throw error;
      return client.edit(sent);
    });
    try {
      let result = await edit(command);
      if (result.outcome === "stale") {
        // Someone else wrote on the page meanwhile: the gesture is replayed once on what it now holds, unless a shape it
        // changes is no longer as it was.
        const fresh = await read();
        if (preview || !fresh || targets.some((id, index) => shapeSeen(shapeOn(fresh, pageNow.page, id)) !== seen[index])) return stale();
        const revision = fresh.pages.find((entry) => entry.page === pageNow.page)?.revision ?? 0;
        result = await edit({ ...command, intent_key: newKey(), seen_revision: revision });
        if (result.outcome === "stale") {
          void read();
          return stale();
        }
      }
      if (identityRef.current === copy) revisions.current.set(pageNow.page, result.revision);
      return { ok: true, fresh: await read() };
    } catch (error) {
      if (isRightRefusal(error)) refusedRef.current?.(error);
      const refusal = isTakeoffApiError(error) ? planShapeEditRefusal(error.code) : null;
      const text = refusal ? PLAN_SHAPE_EDIT_REFUSALS[refusal]
        : isTakeoffApiError(error) && error.status >= 400 && error.status < 500 ? error.message : PLAN_SHAPE_SENTENCES.writeFailed;
      if (!quiet) say({ text, tone: "danger" }, from);
      // What the page holds may have changed: what is shown follows it.
      if (isTakeoffApiError(error) && (error.status === 404 || error.status === 409)) void read();
      return { ok: false, message: text };
    }
  }, [client, read, say]);

  /**
   * One command on the page shown when the gesture was made, after the commands made before it: the shapes read again once
   * it is written. Not written, its sentence is said on the card, or only given back (`quiet`) to the window the gesture
   * was made in.
   */
  const send = useCallback((gestures: PlanShapeGesture[], quiet = false, preview?: PlanShapePreview): Promise<Written> => {
    const pageNow = commandPage();
    if (!pageNow) return Promise.resolve({ ok: false, message: PLAN_SHAPE_SENTENCES.notShown });
    // The shapes the gesture changes, as it found them: a replay on a shape someone else changed would undo their work.
    const seen = gestures.flatMap((gesture) => (gesture.type === "add" ? []
      : [shapeSeen(shapeOn(known.current, pageNow.page, gesture.id))]));
    const from = { ...whereRef.current };
    setPending((count) => count + 1);
    const run = () => write(pageNow, gestures, quiet, seen, from, preview);
    const done = queue.current.then(run, run);
    queue.current = done.catch(() => undefined);
    return done.finally(() => setPending((count) => count - 1));
  }, [commandPage, write]);

  const pose = useCallback<PlanShapesContextValue["pose"]>((box, preview) => {
    if (!canEdit || (preview && (pending || planTaken || tool || selectedId || linking ||
        known.current?.viewerId !== preview.viewer))) return;
    const id = newKey();
    const from = { ...whereRef.current };
    const gesture = { type: "add", id, kind: preview?.kind ?? kind, box: roundPlanShapeBox(box),
      label: preview?.label ?? null, item_id: null } as const;
    void send([gesture], false, preview).then((written) => {
      if (written.ok) say({ text: PLAN_SHAPE_SENTENCES.posed, tone: "success", undo: id, name: id }, from);
    });
  }, [canEdit, kind, linking, pending, planTaken, say, selectedId, send, tool]);

  const shapeById = useCallback((id: string) => view?.pages.flatMap((entry) => entry.shapes).find((shape) => shape.id === id) ?? null, [view]);

  const remove = useCallback((id: string) => {
    const shape = shapeById(id);
    if (!shape) return;
    const from = { ...whereRef.current };
    void send([{ type: "remove", id }]).then((written) => {
      if (!written.ok) return;
      setSelection((current) => (current?.id === id ? null : current));
      say({ text: PLAN_SHAPE_SENTENCES.removed, tone: "neutral",
        restore: { kind: shape.kind, box: shape.box, label: shape.label, itemId: shape.itemId } }, from);
    });
  }, [say, send, shapeById]);

  const rename = useCallback((id: string, label: string | null) => {
    const trimmed = label?.trim() || null;
    return send([{ type: "label", id, label: trimmed }]).then((written) => {
      // Saving a label may finish after the member has already selected another object.
      if (written.ok) setSelection((current) => current?.id === id && current.naming ? { ...current, naming: false } : current);
      return written.ok;
    });
  }, [send]);

  // « 1 par forme » on a poste counted in pieces: a mark of the poste at the shape's centre, through the marks' own session
  // (its word asked beside a retained mark, saved with the poste's marks), never a second count.
  const unit = target?.unit ?? null;
  const countState = useCallback((shape: PlanShapeView) => shapeCountState({ marks, itemId, unit, page, shape }),
    [itemId, marks, page, unit]);
  // What counting reads when it happens, after a write's wait: the poste, the page and the marks shown then.
  const latest = useRef({ marks, itemId, unit, page });
  latest.current = { marks, itemId, unit, page };
  // One more each time the member leaves the poste, the page or the reading shown (or the screen): a gesture counts only
  // if the member stayed, even if they came back meanwhile.
  const answerId = marks?.answer?.answerId ?? null;
  const stays = useRef(0);
  useEffect(() => () => { stays.current += 1; }, [itemId, page, answerId]);
  /**
   * Counts a shape for the poste and the page the gesture was made on (`at`), with the marks shown now: nothing when the
   * member left that poste, page or reading meanwhile. Says what became of it, or why it was not counted.
   */
  const countShape = useCallback((shape: PlanShapeView, at: { itemId: string | null; page: number; stay: number }) => {
    const now = latest.current;
    if (stays.current !== at.stay || now.itemId !== at.itemId || now.page !== at.page) return null;
    const state = shapeCountState({ ...now, shape });
    if (state === "proposed") return PLAN_SHAPE_SENTENCES.proposedInside;
    if (state === "partial") return PLAN_SHAPE_SENTENCES.partial;
    if (state !== "count" || !now.marks?.answer) return null;
    const outcome = now.marks.addAt({ x: (shape.box[0] + shape.box[2]) / 2, y: (shape.box[1] + shape.box[3]) / 2 },
      { answerId: now.marks.answer.answerId, page: at.page });
    return outcome === "added" ? PLAN_SHAPE_SENTENCES.counted : outcome === "asked" ? PLAN_SHAPE_SENTENCES.countAsked : null;
  }, []);
  const here = useCallback(() => ({ itemId: latest.current.itemId, page: latest.current.page, stay: stays.current }), []);
  const count = useCallback((id: string) => {
    const shape = shapes.find((entry) => entry.id === id);
    const said = shape ? countShape(shape, here()) : null;
    if (said) say({ text: said, tone: said === PLAN_SHAPE_SENTENCES.counted ? "success" : "neutral" });
  }, [countShape, here, say, shapes]);

  const attach = useCallback(async (id: string, to: string | null, label?: string | null): Promise<PlanShapesWrite> => {
    const shape = shapeById(id);
    if (!shape) return { ok: false, message: PLAN_SHAPE_EDIT_REFUSALS.TAKEOFF_SHAPES_SHAPE_NOT_FOUND };
    const next = to?.toLowerCase() ?? null;
    const at = here();
    const from = { ...whereRef.current };
    const written = await send([{ type: "link", id, item_id: next }], true);
    if (!written.ok) return { ok: false, message: written.message };
    const shown = next !== null && next === at.itemId;
    // Linked elsewhere, the shape leaves this poste's plan: its selection goes with it.
    if (next && !shown) setSelection((current) => (current?.id === id ? null : current));
    // Linked to the poste shown counted in pieces: counted at once, if the member stayed on it, and only as the shapes read
    // again after the link give it (a colleague may have linked it elsewhere since, or removed it; an unread page counts
    // nothing). Said with the link.
    const reread = written.fresh ? shapeOn(written.fresh, at.page, id) : undefined;
    const counting = shown && reread?.itemId === next ? countShape(reread, at) : null;
    const said = !next ? PLAN_SHAPE_SENTENCES.unlinked : shown ? PLAN_SHAPE_SENTENCES.linkedHere
      : PLAN_SHAPE_SENTENCES.linkedElsewhere.replace("{poste}", label ?? "ce poste");
    say({ text: counting ? `${said} ${counting}` : said, tone: "success", relink: { id, itemId: shape.itemId } }, from);
    return { ok: true };
  }, [countShape, here, say, send, shapeById]);

  const undoNotice = useCallback(() => {
    // Only the notice of the page shown, whose commands go to that page.
    const shown = notice;
    if (!shown) return;
    setHeld(null);
    if (shown.undo) {
      void send([{ type: "remove", id: shown.undo }]);
    } else if (shown.relink) {
      void send([{ type: "link", id: shown.relink.id, item_id: shown.relink.itemId }]);
    } else if (shown.restore) {
      const { kind: restoredKind, box, label, itemId: restoredItem } = shown.restore;
      void send([{ type: "add", id: newKey(), kind: restoredKind, box, label, item_id: restoredItem }]);
    }
  }, [notice, send]);

  const setTool = useCallback((on: boolean) => {
    if (on) {
      if (!canEdit) return;
      setEraser(null);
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
    tool, setTool, erasing, eraserUnavailable, setErasing, planTaken, setYielding, kind, setKind, pose, selectedId, naming: Boolean(selection?.naming),
    setLabelChanged, select: (id, options) => setSelection(id ? { id, naming: Boolean(options?.naming) } : null), remove, rename, linking, askLink: setLinking,
    attach, countState, count, busy: pending > 0, notice,
    inform: (text) => say({ text, tone: "neutral" }), dismissNotice: () => setHeld(null), undoNotice,
    retry: () => setAttempt((count) => count + 1),
  }), [attach, canEdit, count, countState, eraserUnavailable, erasing, setErasing, frame, frozen, itemId, kind, linking, notice, page, pending, planTaken, pose, reason, remove, rename, say,
    selectedId, selection?.naming, setTool, shapes, status, tool, undoNotice, unlinked, view]);

  return <PlanShapesContext.Provider value={value}>{children}</PlanShapesContext.Provider>;
}
