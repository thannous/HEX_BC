"use client";

import { useEffect, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import { useSWRConfig } from "swr";

import { fetchItemListSnapshot } from "@/components/takeoff/AddManualPosteDialog";
import { useHandMeasuresScope } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { createTracePickPoste } from "@/components/takeoff/trace-pick/createTracePickPoste";
import { TracePickWindow } from "@/components/takeoff/trace-pick/TracePickWindow";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { readManualPosteAllowed } from "@/lib/takeoff/manual-poste-client";
import { MANUAL_POSTE_LABEL_MAX } from "@/lib/takeoff/manual-poste-contracts";
import { PLAN_SHAPE_POSTE_UNITS, planShapeLinkPostes, type PlanShapeLinkPoste } from "@/lib/takeoff/plan-shapes/link";
import { tracePickDoneSentence } from "@/lib/takeoff/plan-traces/trace-pick";

import { describePlanShape } from "./PlanShapesLayer";
import { usePlanShapes } from "./planShapesContext";

/**
 * « Rattacher la forme », opened from a shape's card or from the notice of a shape just posed: the postes of the affaire's
 * list (planShapeLinkPostes: every unit, the poste shown first, those sent left out), narrowed by what is typed; « Rattacher »
 * links the shape. « Créer un poste… » names a new poste (the shape's label proposed) in a counted unit, a length or m², added
 * as « Tracer puis choisir » adds one (createTracePickPoste: answered on this plan where its analysis takes it, else to the
 * list only), then links the shape to it. A poste created whose link is refused stays created, once: « Réessayer » links it.
 * Linked to the poste shown counted in pieces, the shape is counted at once (PlanShapesScope.attach). Nothing is written
 * before a choice; a refusal is said here, with the command's own sentence.
 */

type ListState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; postes: PlanShapeLinkPoste[] };
/** A creation sent whose poste may exist (`written`): sent again under the same intention, on the same analysis. */
type Attempt = { intent: string; written: "unanswered" | "accepted" | null; jobId: string | null };

const freshAttempt = (): Attempt => ({ intent: crypto.randomUUID(), written: null, jobId: null });

export function PlanShapeLinkWindow({ projectId, canReview, createJob }: {
  projectId: string;
  canReview: boolean;
  /** The plan's current analysis, where a poste created on it may be answered there (read again with readManualPosteAllowed). */
  createJob: string | null;
}) {
  const shapes = usePlanShapes();
  const hand = useHandMeasuresScope();
  const { mutate } = useSWRConfig();
  const ids = useId();
  const linkingId = shapes?.linking ?? null;
  const shape = linkingId ? shapes?.view?.pages.flatMap((entry) => entry.shapes).find((entry) => entry.id === linkingId) ?? null : null;
  const open = Boolean(shapes && shape);

  const [step, setStep] = useState<"choose" | "create">("choose");
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [unit, setUnit] = useState<string>(PLAN_SHAPE_POSTE_UNITS[0]);
  const [created, setCreated] = useState<{ itemId: string; label: string } | null>(null);
  const attempt = useRef<Attempt>(freshAttempt());
  const [written, setWritten] = useState<Attempt["written"]>(null);
  const firstChoice = useRef<HTMLInputElement>(null);
  const nameField = useRef<HTMLInputElement>(null);

  // Another shape is another choice: the window starts afresh, the name proposed from the shape's label.
  const [heldFor, setHeldFor] = useState<string | null>(null);
  if (linkingId !== heldFor) {
    setHeldFor(linkingId);
    setStep("choose");
    setQuery("");
    setSelected(null);
    setError(null);
    setName(shape?.label ?? "");
    setUnit(PLAN_SHAPE_POSTE_UNITS[0]);
    setCreated(null);
    setWritten(null);
    attempt.current = freshAttempt();
  }

  // The postes of the affaire's list, read when the window opens.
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

  // Whether the plan's analysis takes a poste created here; asked when « Créer » shows, waited for, asked again after a failure.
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

  // The postes whose plan was sent: the shapes' own (their shapes) and the tracés' (the copy's), when they are read.
  const sent = useMemo(() => [...(shapes?.view?.sentItemIds ?? []), ...(hand?.view?.sentItemIds ?? [])],
    [hand?.view?.sentItemIds, shapes?.view?.sentItemIds]);
  const postes = list.status === "ready" ? list.postes : null;
  const choices = useMemo(() => (postes ? planShapeLinkPostes(postes, { shown: shapes?.itemId ?? null, sent, query }) : []),
    [postes, query, sent, shapes?.itemId]);
  const current = shape?.itemId?.toLowerCase() ?? null;
  const chosen = choices.find((poste) => poste.itemId === selected)
    ?? choices.find((poste) => poste.itemId.toLowerCase() !== current) ?? null;

  if (!shapes || !shape) return null;
  const poste = shape.itemId && !shapes.unlinked(shape) ? shapes.view?.postes[shape.itemId] ?? null : null;

  const refresh = () => mutate((key) => Array.isArray(key)
    && ((key[2] === projectId && (key[0] === "item-table" || key[0] === "unlisted-finds"))
      || (key[0] === "affaire-quantity-review" && key[1] === projectId))).catch(() => undefined);
  const finish = () => {
    setPending(false);
    shapes.askLink(null);
  };

  const link = async () => {
    if (!chosen || pending) return;
    setPending(true);
    setError(null);
    const result = await shapes.attach(shape.id, chosen.itemId, chosen.label);
    if (!result.ok) {
      setError(result.message);
      setPending(false);
      return;
    }
    finish();
  };

  const create = async () => {
    if (pending || !createReady) return;
    const label = name.trim();
    if (!label) {
      setError("La désignation du poste est obligatoire.");
      nameField.current?.focus();
      return;
    }
    setPending(true);
    setError(null);
    let made = created;
    if (!made) {
      // A creation sent before keeps its intention and its analysis: found if it was written, never added twice.
      const held = attempt.current;
      const jobId = held.written ? held.jobId : planTakes === true ? createJob : null;
      const answer = await createTracePickPoste(projectId, { intentKey: held.intent, label, unit, jobId, written: held.written });
      if (!answer.ok) {
        attempt.current = answer.decided ? freshAttempt() : { ...held, written: answer.written, jobId };
        setWritten(attempt.current.written);
        setError(answer.message);
        setPending(false);
        return;
      }
      attempt.current = freshAttempt();
      setWritten(null);
      made = { itemId: answer.itemId, label };
      setCreated(made);
      await refresh();
    }
    const result = await shapes.attach(shape.id, made.itemId, made.label);
    if (!result.ok) {
      setError(`Le poste « ${made.label} » est créé, mais la forme n’y est pas rattachée : ${result.message} Réessayez, il ne sera pas créé deux fois.`);
      setPending(false);
      return;
    }
    finish();
  };

  /** « Annuler », Escape or the window closed: nothing written; a poste created whose link failed stays created, and is said. */
  const close = () => {
    if (pending) return;
    if (created) shapes.inform(`Le poste « ${created.label} » est créé ; la forme n’y est pas rattachée.`);
    shapes.askLink(null);
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) close(); }} dismissible={!pending}>
      <DialogContent size="md" data-testid="formes-rattacher" initialFocus={step === "create" ? nameField : firstChoice}>
        <DialogHeader>
          <DialogTitle>Rattacher la forme</DialogTitle>
          <DialogDescription>{describePlanShape(shape, poste)}. Rien n’est enregistré avant votre choix.</DialogDescription>
        </DialogHeader>
        {step === "choose" ? (
          <>
            <DialogBody className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={`${ids}-chercher`}>Rechercher un poste</Label>
                <Input id={`${ids}-chercher`} type="search" value={query} placeholder="Désignation ou chapitre"
                  onChange={(event) => { setQuery(event.currentTarget.value); setSelected(null); }} />
              </div>
              {list.status !== "ready" ? (
                list.status === "loading" ? <p className="text-sm text-muted-foreground">Lecture de la liste des postes…</p> : (
                  <Alert variant="warning" data-testid="formes-rattacher-liste">
                    <span className="block">{list.message}</span>
                    <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setListAsked((count) => count + 1)}>
                      Relire la liste
                    </Button>
                  </Alert>
                )
              ) : choices.length ? (
                <fieldset className="min-w-0 space-y-1" disabled={pending}>
                  <legend className="mb-1 text-sm font-medium">Rattacher la forme au poste</legend>
                  <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
                    {choices.map((entry, index) => {
                      const id = `${ids}-poste-${index}`;
                      const here = entry.itemId.toLowerCase() === shapes.itemId;
                      const own = entry.itemId.toLowerCase() === current;
                      return (
                        <label key={entry.itemId} htmlFor={id} className="flex min-h-11 cursor-pointer items-start gap-2 rounded-control px-2 py-2 hover:bg-muted">
                          <input ref={entry.itemId === chosen?.itemId ? firstChoice : undefined} id={id} type="radio" name={`${ids}-poste`}
                            className="mt-1 size-4 shrink-0" checked={entry.itemId === chosen?.itemId} disabled={own}
                            onChange={() => setSelected(entry.itemId)} />
                          <span className="min-w-0 text-sm">
                            <span className="font-medium">{entry.label}</span>
                            {entry.expectedUnit ? <span className="text-muted-foreground"> ({entry.expectedUnit})</span> : null}
                            {here || own ? (
                              <span className="block text-xs text-muted-foreground">{own ? "Poste actuel de la forme" : "Poste affiché"}</span>
                            ) : null}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              ) : (
                <p className="text-sm text-muted-foreground" data-testid="formes-rattacher-aucun">
                  {query.trim() ? "Aucun poste ne correspond à cette recherche." : "Aucun poste de la liste ne peut recevoir cette forme : créez-en un."}
                </p>
              )}
              {error ? <Alert variant="danger" data-testid="formes-rattacher-erreur">{error}</Alert> : null}
            </DialogBody>
            <DialogFooter className="flex-wrap">
              <Button type="button" variant="ghost" disabled={pending} onClick={close}>Annuler</Button>
              {canReview ? (
                <Button type="button" variant="outline" disabled={pending} onClick={() => { setError(null); setStep("create"); }}>Créer un poste…</Button>
              ) : null}
              <Button type="button" disabled={pending || !chosen} onClick={() => void link()}>Rattacher</Button>
            </DialogFooter>
          </>
        ) : (
          <form className="contents" onSubmit={(event) => { event.preventDefault(); void create(); }}>
            <DialogBody className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor={`${ids}-nom`}>Désignation du poste</Label>
                <Input ref={nameField} id={`${ids}-nom`} value={name} maxLength={MANUAL_POSTE_LABEL_MAX} required
                  disabled={pending || Boolean(created) || written !== null}
                  placeholder="Désignation de l’ouvrage" onChange={(event) => { setName(event.currentTarget.value); setError(null); }} />
              </div>
              <fieldset className="min-w-0" disabled={pending || Boolean(created) || written !== null}>
                <legend className="mb-1 text-sm font-medium">Unité</legend>
                <div className="flex flex-wrap gap-4">
                  {PLAN_SHAPE_POSTE_UNITS.map((choice) => (
                    <label key={choice} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                      <input type="radio" name={`${ids}-unite`} className="size-4" checked={unit === choice} onChange={() => setUnit(choice)} />
                      {choice}
                    </label>
                  ))}
                </div>
              </fieldset>
              {created ? <p className="text-sm text-muted-foreground">{`Le poste « ${created.label} » est créé : « Réessayer » y rattache la forme.`}</p> : null}
              {planTakes === false && !created ? (
                <p className="text-sm text-muted-foreground" data-testid="formes-rattacher-liste-seule">
                  Ce plan n’a pas d’analyse publiée qui puisse lire un nouveau poste : il est créé dans la liste seulement.
                </p>
              ) : null}
              {planTakes === "error" && !created ? (
                <Alert variant="warning" data-testid="formes-rattacher-analyse">
                  <span className="block">L’analyse du plan n’a pas pu être lue : « Créer » attend sa réponse.</span>
                  <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => setAllowedAsked((count) => count + 1)}>
                    Relire l’analyse
                  </Button>
                </Alert>
              ) : null}
              {error ? <Alert variant="danger" data-testid="formes-rattacher-erreur">{error}</Alert> : null}
            </DialogBody>
            <DialogFooter className="flex-wrap">
              <Button type="button" variant="ghost" disabled={pending} onClick={close}>Annuler</Button>
              {!created ? <Button type="button" variant="outline" disabled={pending} onClick={() => { setError(null); setStep("choose"); }}>Retour</Button> : null}
              <Button type="submit" disabled={pending || !createReady}>{created || written ? "Réessayer" : "Créer et rattacher"}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * The windows that pick a poste for what was drawn on the plan of a poste: a tracé of « Tracer puis choisir » (not
 * offered when `trace` is off, e.g. on a plan framed by a perimeter), a shape (« Rattacher la forme », always). Mounted
 * once, beside the plan, with the same facts of the plan and of the member; `onNotice` gets the sentence of a choice.
 */
export function PlanPickWindows({ trace, onNotice, ...props }: Omit<ComponentProps<typeof TracePickWindow>, "onDone"> & {
  trace: boolean;
  onNotice: (sentence: string) => void;
}) {
  return (
    <>
      {trace ? <TracePickWindow {...props} onDone={(done) => onNotice(tracePickDoneSentence(done))} /> : null}
      <PlanShapeLinkWindow projectId={props.projectId} canReview={props.canReview} createJob={props.createJob} />
    </>
  );
}
