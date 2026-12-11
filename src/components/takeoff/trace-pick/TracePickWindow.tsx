"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useSWRConfig } from "swr";

import { fetchItemListSnapshot } from "@/components/takeoff/AddManualPosteDialog";
import { useHandMeasuresScope } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { handBandExclusion, useSharedBands, zonesOfPage } from "@/components/takeoff/shared-bands/sharedBandsContext";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import { readManualPosteAllowed } from "@/lib/takeoff/manual-poste-client";
import { pipeSourceKey, pipeSourceRef, pipeSourceNote } from "@/lib/takeoff/plan-traces/pipe-source";
import { MANUAL_POSTE_LABEL_MAX } from "@/lib/takeoff/manual-poste-contracts";
import { HAND_MEASURE_SENTENCES, type HandMeasure } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  TRACE_PICK_DRAFT_ID, TRACE_PICK_MEASURE_WORDS, TRACE_PICK_SENTENCES, tracePickEntryChanged, tracePickName, tracePickPostes,
  tracePickRetain, tracePickSaved, tracePickSum, tracePickTracesSeen, tracePickView, type TracePicked, type TracePickRetain,
} from "@/lib/takeoff/plan-traces/trace-pick";
import { readTracePickEntry, retainTracePick, type TracePickEntryFacts } from "@/lib/takeoff/plan-traces/trace-pick-retain";
import { readSharedBands } from "@/lib/takeoff/shared-bands/store";
import { appliedPipeTrace, pipePosteMatches } from "@/lib/takeoff/plan-traces/trace-pick";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import type { PreselectionPoste } from "@/lib/takeoff/poste-preselection";

import { createTracePickPoste } from "./createTracePickPoste";
import { useTracePickClue } from "./useTracePickClue";

/**
 * The window of « Tracer puis choisir » (#1198, trace-pick.ts), open once a stroke of the tool is finished: what the tracé
 * measures, the postes of the affaire's list it may go to (every one, « Postes compatibles » first, the first chosen), and the
 * choice. « Ajouter »
 * lays it as a tracé of that poste; « Ajouter et retenir » also writes the poste's entry on this plan, its total said on the
 * button's line before the gesture (its tracés of this plan and this one), or why not (« Ajouter » alone then). « Créer
 * un poste » names a new poste (the label printed beside the tracé, its unit), then « Créer » or « Créer et retenir ».
 * « Effacer », Escape or closing the window lays nothing: « Rétablir » on the plan's card brings the stroke back for a while.
 * Nothing is written before the choice. A poste created whose tracé or entry is then refused stays created: the window says
 * so and keeps the stroke for « Réessayer »; closed then, it says the poste created without its tracé, and « Rétablir »
 * brings the stroke back to that poste. The entry is written only as announced: another total, or another entry found on
 * the plan, is offered again for a new gesture (retainNow).
 */

export type TracePickDone = { itemId: string; label: string; created: boolean; retained: string | null; attached?: boolean };

type Offer = Extract<TracePickRetain, { kind: "offer" }>;
/**
 * What remains once the tracé is laid but the entry was not written, said with what to do: « Réessayer de retenir » after a
 * refusal (`retry`), or a new gesture on what changed (`confirm`): another total, or another entry to replace. `facts`:
 * the poste's entry on this plan as last shown, which the write must still find.
 */
type After = { itemId: string; label: string; unit: string; measure: HandMeasure; created: boolean; announced: Offer;
  facts: TracePickEntryFacts; message: string; action: "retry" | "confirm" };
/** A poste created whose tracé is not laid yet (refused, unanswered, or the window closed): « Créer » lays it there. */
type Created = { itemId: string; label: string; unit: string; measure: HandMeasure; answered: boolean };
/** A creation sent whose poste may exist (`written`): sent again under the same intention, on the same analysis. */
type Attempt = { intent: string; written: "unanswered" | "accepted" | null; jobId: string | null };
type ListState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; postes: PreselectionPoste[] };

const NO_ENTRY: TracePickEntryFacts = { refusal: null, entry: null, revision: 0 };

export function TracePickWindow({ projectId, planName, planKey, canReview, createJob, onDone }: {
  projectId: string;
  planName: string | null;
  /** The plan's key in the entries (« Saisir une quantité », scope: this plan); null: no entry here. */
  planKey: string | null;
  canReview: boolean;
  /** The plan's current analysis, where a poste created on it may be answered there (read again with readManualPosteAllowed). */
  createJob: string | null;
  onDone: (done: TracePickDone) => void;
}) {
  const scope = useHandMeasuresScope();
  const bands = useSharedBands();
  const zonesOf = bands?.zonesOf ?? null;
  const { mutate } = useSWRConfig();
  const ids = useId();
  const picked = scope?.pick.picked ?? null;
  const view = scope?.view ?? null;
  const [after, setAfter] = useState<After | null>(null);


  const [step, setStep] = useState<"choose" | "create">("choose");
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const open = Boolean(picked || after || pending);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [name, setName] = useState("");
  const [unit, setUnit] = useState("");
  const attempt = useRef<Attempt>({ intent: crypto.randomUUID(), written: null, jobId: null });
  const [written, setWritten] = useState<Attempt["written"]>(null);
  const firstChoice = useRef<HTMLInputElement>(null);
  const nameField = useRef<HTMLInputElement>(null);

  // A new stroke is a new choice: the window starts afresh, its name and unit from the stroke. The stroke brought back by
  // « Rétablir » is the same one: what the window held for it (a poste created, its step) is kept.
  const [heldFor, setHeldFor] = useState<TracePicked | null>(null);
  if (picked && picked !== heldFor) {
    setHeldFor(picked);
    setStep("choose");
    setSelected(null);
    setError(null);
    setName("");
    setUnit(TRACE_PICK_MEASURE_WORDS[picked.kind].unit);
    setCreated(null);
    setWritten(null);
    attempt.current = { intent: crypto.randomUUID(), written: null, jobId: null };
  }

  // The postes of the affaire's list, every one (« non trouvé » included), read when the window opens; ranked below.
  const [list, setList] = useState<ListState>({ status: "loading" });
  const [listAsked, setListAsked] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setList({ status: "loading" });
    fetchItemListSnapshot(projectId).then((snapshot) => {
      if (!live) return;
      setList({ status: "ready", postes: (snapshot.current?.items ?? []).map((item) => ({ itemId: item.id, label: item.label,
        sectionPath: (item.sections ?? []).map((section) => section.title), expectedUnit: item.expectedUnit ?? null })) });
    }, (caught: unknown) => {
      if (live) setList({ status: "error", message: caught instanceof Error ? caught.message : "La liste des postes n’a pas pu être lue." });
    });
    return () => { live = false; };
  }, [listAsked, open, projectId]);

  const clue = useTracePickClue(picked, scope?.frame?.printedLabels, scope?.frame?.size ?? null, planName);
  const postes = list.status === "ready" ? list.postes : null;
  const choices = useMemo(() => (picked && postes ? tracePickPostes(postes.filter(poste => !picked.pipe || pipePosteMatches(poste, picked.pipe)), picked.kind, clue, view?.sentItemIds ?? []) : []),
    [clue, picked, postes, view?.sentItemIds]);
  const previous = picked?.pipe ? choices.find((p) => appliedPipeTrace(view, p.itemId, picked.page, picked.points)) : null;
  const chosen = choices.find((poste) => poste.itemId === selected) ?? previous ?? choices[0] ?? null;
  const reused = Boolean(picked?.pipe && chosen && appliedPipeTrace(view, chosen.itemId, picked.page, picked.points));

  const proposedName = picked?.pipe?.labels[0]?.slice(0, MANUAL_POSTE_LABEL_MAX) ?? tracePickName(clue);
  useEffect(() => {
    if (proposedName) setName((current) => current || proposedName);
  }, [proposedName]);

  // The chosen poste's entry on this plan, read for its « … et retenir »: what it shows is what the write must find.
  const [facts, setFacts] = useState<{ itemId: string; value: TracePickEntryFacts } | null>(null);
  const chosenId = chosen?.itemId ?? null;
  useEffect(() => {
    if (!open || !chosenId || !planKey) return;
    let live = true;
    void readTracePickEntry(projectId, chosenId, planKey, canReview).then((value) => { if (live) setFacts({ itemId: chosenId, value }); });
    return () => { live = false; };
  }, [canReview, chosenId, open, planKey, projectId]);

  // Whether the plan's analysis takes a poste created here (its entry possible on this plan); asked when « Créer » shows.
  // « Créer » waits for the answer; a read that failed is asked again, never taken for a refusal.
  const [allowed, setAllowed] = useState<{ job: string; value: boolean | "error" } | null>(null);
  const [allowedAsked, setAllowedAsked] = useState(0);
  useEffect(() => {
    if (step !== "create" || !createJob) return;
    let live = true;
    readManualPosteAllowed(projectId, createJob).then(({ allowed: value }) => { if (live) setAllowed({ job: createJob, value }); },
      () => { if (live) setAllowed({ job: createJob, value: "error" }); });
    return () => { live = false; };
  }, [allowedAsked, createJob, projectId, step]);
  const planTakes = !createJob ? false : allowed?.job === createJob ? allowed.value : null;
  const createReady = planTakes === true || planTakes === false || Boolean(created) || written !== null;

  const retainOf = (itemId: string, posteUnit: string, input: { refusal: string | null; entry: TracePickEntryFacts["entry"] }) => {
    if (!picked) return null;
    const { sum, pages } = tracePickSum(view, itemId === TRACE_PICK_DRAFT_ID ? null : itemId, picked);
    const band = handBandExclusion(tracePickView(view, itemId, picked), itemId, picked.kind, sum, zonesOf).excluded;
    return tracePickRetain({ unit: posteUnit, measure: picked.kind, sum, pages, band, documentPipe: Boolean(picked.pipe), ...input });
  };
  const readingEntry = "Lecture de la saisie de ce poste sur ce plan…";
  const chosenFacts = chosen && planKey && facts?.itemId === chosen.itemId ? facts.value : null;
  const addRetain = !chosen ? null : retainOf(chosen.itemId, chosen.unit, !planKey ? { refusal: HAND_MEASURE_SENTENCES.noReading, entry: null }
    : chosenFacts ?? { refusal: readingEntry, entry: null });
  const createRetain = retainOf(TRACE_PICK_DRAFT_ID, unit, {
    refusal: !canReview ? HAND_MEASURE_SENTENCES.reader : !planKey || planTakes === false ? TRACE_PICK_SENTENCES.listOnly
      : planTakes === "error" ? "L’analyse du plan n’a pas pu être lue : relisez-la." : planTakes === null ? "Lecture de l’analyse du plan…" : null,
    entry: null,
  });

  const refresh = () => mutate((key) => Array.isArray(key)
    && ((key[2] === projectId && (key[0] === "item-table" || key[0] === "unlisted-finds"))
      || (key[0] === "affaire-quantity-review" && key[1] === projectId))).catch(() => undefined);
  const finish = (done: TracePickDone) => {
    setAfter(null);
    setCreated(null);
    setWritten(null);
    setPending(false);
    attempt.current = { intent: crypto.randomUUID(), written: null, jobId: null };
    onDone(done);
  };

  /** The poste's total, the tracé laid, read on a view of the copy: what « … et retenir » would write now. */
  const totalOn = (target: Pick<After, "itemId" | "unit" | "measure">, written: PlanTracesView | null, entry: TracePickEntryFacts,
    zones: typeof zonesOf = zonesOf) => {
    const saved = tracePickSaved(written, target.itemId, target.measure);
    const band = handBandExclusion(written, target.itemId, target.measure, saved.sum, zones).excluded;
    return tracePickRetain({ unit: target.unit, measure: target.measure, sum: saved.sum, pages: saved.pages, band, refusal: entry.refusal,
      entry: entry.entry, documentPipe: Boolean(heldFor?.pipe) });
  };

  /**
   * The bands as the browser keeps them now, not as the click read them (another tab may have changed them meanwhile): what
   * the net written is read under, and sent with the entry for the server to derive it again.
   */
  const zonesNow = (on: PlanTracesView | null) => bands && on ? zonesOfPage(readSharedBands(projectId).bands, on.planContentSha256) : zonesOf;

  /**
   * The entry, once the tracé is laid: the total read again on the copy as written, never another than announced (a new one
   * is offered instead), under the entry's revision the member saw and the tracés it was read from: another entry found is
   * offered as a replacement, tracés changed meanwhile give the total read again, each for a new gesture.
   */
  const retainNow = async (target: Omit<After, "message" | "action">, written: PlanTracesView | null) => {
    const laid = target.created ? `Poste « ${target.label} » créé avec ce tracé` : `Tracé ajouté à « ${target.label} »`;
    const stop = (next: After) => {
      setAfter(next);
      setPending(false);
    };
    const zones = zonesNow(written);
    const now = totalOn(target, written, { ...target.facts, refusal: null }, zones);
    if (now.kind !== "offer") return stop({ ...target, message: `${laid}, mais rien n’est retenu : ${now.reason}`, action: "retry" });
    // A total, or the bands it names, other than announced: nothing written, the new one offered for a new gesture.
    if (now.quantity !== target.announced.quantity || now.note !== target.announced.note) {
      return stop({ ...target, announced: now, message: `${laid}. ${TRACE_PICK_SENTENCES.totalChanged}`, action: "confirm" });
    }
    const traces = tracePickTracesSeen(written, target.itemId, target.measure, zones);
    const pipe = heldFor?.pipe;
    const key = pipe && pipeSourceKey(written, target.itemId);
    if (pipe && (!key || !appliedPipeTrace(written, target.itemId, heldFor.page, heldFor.points))) {
      return stop({ ...target, message: "Le tracé à retenir a changé. Vérifiez la proposition sur le plan.", action: "retry" });
    }
    const note = pipe && key ? pipeSourceNote(now.note, heldFor.page, pipe.labels, await pipeSourceRef(key)) : now.note;
    const outcome = traces ? await retainTracePick(projectId, { itemId: target.itemId, planKey: planKey!, quantity: now.quantity,
      unit: target.unit, note, seenRevision: target.facts.revision, seenAnswerId: target.facts.answerId ?? null, traces })
      : { kind: "tracesChanged" as const };
    await refresh();
    if (outcome.kind === "applied") {
      finish({ itemId: target.itemId, label: target.label, created: target.created, retained: target.announced.shown });
      return;
    }
    if (outcome.kind === "refused") return stop({ ...target, message: `${laid}, mais rien n’est retenu : ${outcome.message}`, action: "retry" });
    // Another answer than the one shown when the total was offered: nothing written, the gesture asked again on it.
    if (outcome.kind === "answerChanged") {
      const offer = totalOn(target, written, outcome.facts, zones);
      if (offer.kind !== "offer") return stop({ ...target, facts: outcome.facts, message: `${laid}, mais rien n’est retenu : ${offer.reason}`, action: "retry" });
      return stop({ ...target, facts: outcome.facts, announced: offer, action: "confirm",
        message: `${laid}. ${TRACE_PICK_SENTENCES.answerChanged}` });
    }
    if (outcome.kind === "entryChanged") {
      const offer = totalOn(target, written, outcome.facts, zones);
      if (offer.kind !== "offer") return stop({ ...target, facts: outcome.facts, message: `${laid}, mais rien n’est retenu : ${offer.reason}`, action: "retry" });
      return stop({ ...target, facts: outcome.facts, announced: offer, action: "confirm",
        message: `${laid}. ${outcome.facts.entry ? tracePickEntryChanged(outcome.facts.entry, offer.shown) : TRACE_PICK_SENTENCES.entryGone}` });
    }
    const fresh = await scope!.pick.reread();
    const offer = totalOn(target, fresh, target.facts, zonesNow(fresh));
    if (offer.kind !== "offer") return stop({ ...target, message: `${laid}, mais rien n’est retenu : ${offer.reason}`, action: "retry" });
    return stop({ ...target, announced: offer, message: `${laid}. ${TRACE_PICK_SENTENCES.tracesChanged}`, action: "confirm" });
  };

  const add = async (retain: boolean) => {
    if (!scope || !chosen || pending) return;
    const announced = retain && addRetain?.kind === "offer" && chosenFacts ? addRetain : null;
    setPending(true);
    setError(null);
    const laid = await scope.pick.attach(chosen.itemId);
    if (!laid.ok) {
      setError(laid.message);
      setPending(false);
      return;
    }
    if (!announced || !chosenFacts) {
      await refresh();
      finish({ itemId: chosen.itemId, label: chosen.label, created: false, retained: null });
      return;
    }
    await retainNow({ itemId: chosen.itemId, label: chosen.label, unit: chosen.unit, measure: picked?.kind ?? "length", created: false,
      announced, facts: chosenFacts }, laid.view);
  };

  const create = async (retain: boolean) => {
    if (!scope || pending || !createReady || (retain && createRetain?.kind !== "offer")) return;
    const label = name.trim();
    if (picked?.pipe && !pipePosteMatches({ itemId: "", label, sectionPath: [], expectedUnit: unit }, picked.pipe)) {
      setError(`Le poste doit correspondre à la conduite ${picked.pipe.network} DN${picked.pipe.dn} imprimée.`);
      return;
    }
    if (!label) {
      setError("La désignation du poste est obligatoire.");
      nameField.current?.focus();
      return;
    }
    const announced = retain && createRetain?.kind === "offer" ? createRetain : null;
    const kindNow = picked?.kind ?? "length";
    setPending(true);
    setError(null);
    let poste = created;
    if (!poste) {
      // A creation sent before keeps its intention and its analysis: found if it was written, never added twice.
      const held = attempt.current;
      const jobId = held.written ? held.jobId : planTakes === true ? createJob : null;
      const made = await createTracePickPoste(projectId, { intentKey: held.intent, label, unit, jobId, written: held.written });
      if (!made.ok) {
        attempt.current = made.decided ? { intent: crypto.randomUUID(), written: null, jobId: null } : { ...held, written: made.written, jobId };
        setWritten(attempt.current.written);
        setError(made.message);
        setPending(false);
        return;
      }
      attempt.current = { intent: crypto.randomUUID(), written: null, jobId: null };
      setWritten(null);
      poste = { itemId: made.itemId, label, unit, measure: kindNow, answered: made.answered };
      setCreated(poste);
      await refresh();
    }
    const laid = await scope.pick.attach(poste.itemId);
    if (!laid.ok) {
      setError(`Le poste « ${poste.label} » est créé, mais le tracé n’y est pas ajouté : ${laid.message} Réessayez, il ne sera pas créé deux fois.`);
      setPending(false);
      return;
    }
    if (!announced || !poste.answered) {
      finish({ itemId: poste.itemId, label: poste.label, created: true, retained: null });
      return;
    }
    await retainNow({ itemId: poste.itemId, label: poste.label, unit: poste.unit, measure: poste.measure, created: true, announced,
      facts: NO_ENTRY }, laid.view);
  };

  /**
   * « Effacer », Escape or the window closed. Once the tracé is laid, the window closes on what was written. A poste created
   * whose tracé is not laid stays created and is said so; the stroke goes, and « Rétablir » brings it back to that poste.
   */
  const close = () => {
    if (pending) return;
    if (after) {
      finish({ itemId: after.itemId, label: after.label, created: after.created, retained: null });
      return;
    }
    if (created || written === "accepted") {
      onDone({ itemId: created?.itemId ?? "", label: created?.label ?? name.trim(), created: true, retained: null, attached: false });
    }
    scope?.pick.erase();
  };

  if (!scope || !open) return null;
  const kind = picked?.kind ?? heldFor?.kind ?? "length";
  const words = TRACE_PICK_MEASURE_WORDS[kind];
  const value = picked?.value ? "refused" in picked.value ? "Sans échelle" : formatPlanTraceValue(picked.value) : TRACE_PICK_SENTENCES.valueLater;
  const retainLine = (retain: TracePickRetain | null, id: string) => (retain ? (
    <p id={id} className={retain.kind === "offer" ? "text-sm text-foreground" : "text-sm text-muted-foreground"} data-testid="tracer-choisir-retenir">
      {retain.kind === "offer" ? retain.label : retain.reason}
    </p>
  ) : null);
  const createdNote = created ? `Le poste « ${created.label} » est créé : « Créer » y ajoute le tracé.` : null;

  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }} dismissible={!pending}>
      <DialogContent size="md" data-agent-confirm={heldFor?.pipe ? "Confirme le poste et la mesure de la conduite" : undefined} data-testid="tracer-choisir"
        initialFocus={after ? undefined : step === "create" ? nameField : firstChoice}>
        <DialogHeader>
          <DialogTitle>{`${words.name} tracée : ${value}`}</DialogTitle>
          {after ? null : <DialogDescription>{picked?.pipe ? `Choisissez le poste de la conduite ${picked.pipe.network} DN${picked.pipe.dn} pour ${picked.pipe.action === "apply" ? "appliquer le tracé au plan" : "confirmer la quantité à retenir"}.` : TRACE_PICK_SENTENCES.nothingSaved}</DialogDescription>}
        </DialogHeader>
        {!picked && pending && !after ? <DialogBody><p role="status">Enregistrement en cours…</p></DialogBody> : after ? (
          <>
            <DialogBody><Alert variant="warning" data-testid="tracer-choisir-partiel">{after.message}</Alert></DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={close}>Fermer</Button>
              <Button type="button" disabled={pending} onClick={() => {
                setPending(true);
                // The tracés as saved now, read again: the view held may predate the tracé laid (its read failed then).
                void scope.pick.reread().then((fresh) => retainNow(after, fresh));
              }}>{after.action === "retry" ? "Réessayer de retenir" : after.announced.replaces ? "Remplacer la saisie"
                : `Retenir ${after.announced.shown}`}</Button>
            </DialogFooter>
          </>
        ) : step === "choose" ? (
          <>
            <DialogBody className="space-y-4">
              {list.status !== "ready" ? (
                list.status === "loading" ? <p className="text-sm text-muted-foreground">Lecture de la liste des postes…</p> : (
                  <Alert variant="warning" data-testid="tracer-choisir-liste">
                    <span className="block">{list.message}</span>
                    <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setListAsked((count) => count + 1)}>
                      Relire la liste
                    </Button>
                  </Alert>
                )
              ) : choices.length ? (
                <fieldset className="min-w-0 space-y-1" disabled={pending}>
                  <legend className="mb-1 text-sm font-medium">Ajouter le tracé au poste</legend>
                  <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
                    {choices.map((poste, index) => {
                      const id = `${ids}-poste-${index}`;
                      return (
                        <label key={poste.itemId} htmlFor={id} className="flex min-h-11 cursor-pointer items-start gap-2 rounded-control px-2 py-2 hover:bg-muted">
                          <input ref={poste.itemId === chosen?.itemId ? firstChoice : undefined} id={id} type="radio" name={`${ids}-poste`}
                            className="mt-1 size-4 shrink-0" checked={poste.itemId === chosen?.itemId}
                            onChange={() => setSelected(poste.itemId)} aria-describedby={poste.reasons ? `${id}-why` : undefined} />
                          <span className="min-w-0 text-sm">
                            <span className="font-medium">{poste.label}</span> <span className="text-muted-foreground">({poste.unit})</span>
                            {poste.reasons ? <span id={`${id}-why`} className="block text-xs text-muted-foreground">{poste.reasons}</span> : null}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              ) : <p className="text-sm text-muted-foreground" data-testid="tracer-choisir-aucun">{picked?.pipe ? `Aucun poste disponible pour ${picked.pipe.network} DN${picked.pipe.dn}. Vous pouvez créer un poste correspondant au repère.` : TRACE_PICK_SENTENCES.noPoste}</p>}
              {chosen && picked?.pipe?.action !== "apply" ? retainLine(addRetain, `${ids}-retenir`) : null}
              {error ? <Alert variant="danger" data-testid="tracer-choisir-erreur">{error}</Alert> : null}
            </DialogBody>
            <DialogFooter className="flex-wrap">
              <Button type="button" variant="ghost" disabled={pending} onClick={close}>Effacer</Button>
              {canReview ? (
                <Button type="button" variant="outline" disabled={pending} onClick={() => { setError(null); setStep("create"); }}>Créer un poste…</Button>
              ) : null}
              {chosen ? (
                <>
                  {picked?.pipe?.action !== "retain" && <Button type="button" variant={addRetain?.kind === "offer" ? "outline" : "primary"} disabled={pending}
                    onClick={() => void add(false)}>{reused ? "Voir le tracé appliqué" : picked?.pipe ? "Appliquer au plan" : "Ajouter"}</Button>}
                  {picked?.pipe?.action !== "apply" && addRetain?.kind === "offer" ? (
                    <Button type="button" disabled={pending} aria-describedby={`${ids}-retenir`} onClick={() => void add(true)}>
                      {reused ? (addRetain.replaces ? `Remplacer la saisie par ${addRetain.shown}` : `Retenir le tracé existant · ${addRetain.shown}`) : addRetain.replaces ? "Ajouter et remplacer la saisie" : "Ajouter et retenir"}
                    </Button>
                  ) : null}
                </>
              ) : null}
            </DialogFooter>
          </>
        ) : (
          <form className="contents" onSubmit={(event) => { event.preventDefault(); void create(picked?.pipe?.action === "retain"); }}>
            <DialogBody className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={`${ids}-nom`}>Désignation du poste</Label>
                <Input ref={nameField} id={`${ids}-nom`} value={name} maxLength={MANUAL_POSTE_LABEL_MAX} required
                  disabled={pending || Boolean(created) || written !== null}
                  placeholder="Désignation de l’ouvrage" onChange={(event) => { setName(event.target.value); setError(null); }} />
              </div>
              <fieldset className="min-w-0" disabled={pending || Boolean(created) || written !== null}>
                <legend className="mb-1 text-sm font-medium">Unité</legend>
                <div className="flex flex-wrap gap-4">
                  {words.units.map((choice) => (
                    <label key={choice} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                      <input type="radio" name={`${ids}-unite`} className="size-4" checked={unit === choice} onChange={() => setUnit(choice)} />
                      {choice}
                    </label>
                  ))}
                </div>
              </fieldset>
              {createdNote ? <p className="text-sm text-muted-foreground">{createdNote}</p> : null}
              {planTakes === "error" && !created ? (
                <Alert variant="warning" data-testid="tracer-choisir-analyse">
                  <span className="block">L’analyse du plan n’a pas pu être lue : « Créer » attend sa réponse.</span>
                  <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setAllowedAsked((count) => count + 1)}>
                    Relire l’analyse
                  </Button>
                </Alert>
              ) : null}
              {retainLine(created && !created.answered ? { kind: "unavailable", reason: TRACE_PICK_SENTENCES.listOnly } : createRetain,
                `${ids}-creer-retenir`)}
              {error ? <Alert variant="danger" data-testid="tracer-choisir-erreur">{error}</Alert> : null}
            </DialogBody>
            <DialogFooter className="flex-wrap">
              <Button type="button" variant="ghost" disabled={pending} onClick={close}>Effacer</Button>
              {!created ? <Button type="button" variant="outline" disabled={pending} onClick={() => { setError(null); setStep("choose"); }}>Retour</Button> : null}
              {picked?.pipe?.action !== "retain" && <Button type="submit" variant={createRetain?.kind === "offer" ? "outline" : "primary"} disabled={pending || !createReady}>
                {created || written ? "Réessayer" : "Créer"}
              </Button>}
              {picked?.pipe?.action !== "apply" && createRetain?.kind === "offer" && (!created || created.answered) ? (
                <Button type="button" disabled={pending || !createReady} aria-describedby={`${ids}-creer-retenir`} onClick={() => void create(true)}>
                  {created || written ? "Réessayer et retenir" : "Créer et retenir"}
                </Button>
              ) : null}
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
