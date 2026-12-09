"use client";

import Link from "next/link";
import { VerticalPosteStatus, useVerticalStatuses } from "../VerticalPosteStatus";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import useSWR from "swr";

import { loadTakeoffVerticalRegisterAction } from "@/app/dashboard/affaires/_actions/takeoff-vertical-register";
import {
  countTakeoffVerticalsAction, loadPosteVerticalRegisterAction, writePosteVerticalPartAction,
} from "@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import { fetchItemLine } from "@/lib/takeoff/item-table-client";
import { itemPlansRetained, verticalPartInPosteUnit, type ItemLineVerticalPart, type ItemTableLine, type ItemVerticalPart } from "@/lib/takeoff/item-table";
import type { StoredVerticalRegister } from "@/lib/takeoff/vertical-register";
import {
  checkVerticalPart, formatRubricQuantity, posteVerticalMeasure, qualifiersSentence, RUBRIC_POSTE_SENTENCES as SAY, rubricDefaults,
  rubricQuantity, rubricSelection,
  rubricView, verticalPartFacts, verticalPartKeys, verticalPartLineName, verticalPartRubricScope, verticalPartScopeLabel,
  type PosteVerticalMeasure, type PosteVerticalQualifiers, type RubricScope, type VerticalPartFacts,
} from "@/lib/takeoff/vertical-register-poste";
import type { PosteVerticalPartCommand, PosteVerticalPartResult } from "@/lib/takeoff/vertical-register-poste-server";
import { cn } from "@/lib/utils";

/**
 * « Liaisons verticales » on a poste (lots 2b and 2c): the rubric's totals added to the poste as its vertical part, in one
 * gesture. The dialog lists the rubric's lines, those of the poste's material, diameter and network ticked; « Ajouter … au
 * poste » sends the selection and the figure shown, which the server computes again from the rubric before writing. The
 * part belongs to no plan: in the affaire's scope it adds to the plans' measures, and the poste says so as a sum. The
 * tool has its own rule (a takeoff operator, a poste in a metric length or counted in units, a rubric holding a
 * vertical), whatever the poste's readings, decisions or sends. Nothing changes the address: the dialog opens over the
 * poste's one screen.
 */

/** The rubric's page, where its totals are declared and completed. */
export const verticalRegisterHref = (projectId: string) => `/dashboard/affaires/${projectId}/takeoff/liaisons-verticales`;

/**
 * How many verticals the affaire's rubric holds and how many active parts its postes hold: read once per affaire, and
 * again when the window comes back (a rubric filled in another tab makes the tool appear without a reload).
 */
export function useVerticalLinksCounts(projectId: string, enabled: boolean) {
  const count = useSWR(enabled ? ["poste-vertical-links-count", projectId] : null,
    async () => unwrapTakeoffActionResult(await countTakeoffVerticalsAction(projectId)),
    { revalidateOnFocus: true, shouldRetryOnError: false });
  return enabled && count.data ? count.data : { verticals: 0, parts: 0 };
}

type Loaded = { register: StoredVerticalRegister; qualifiers: PosteVerticalQualifiers };

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;
const failureOf = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);
const READ_FAILED = "Impossible de lire les liaisons verticales de l’affaire.";

/** The scope a command names: the affaire, a gaine by its identifier, or « hors gaine ». */
const commandScope = (scope: RubricScope): Extract<PosteVerticalPartCommand, { gesture: "set" }>["scope"] | null =>
  scope.kind === "shaft" ? scope.id ? { kind: "shaft", id: scope.id } : null : scope;

/** The command that sets a part from what the dialog shows: the selection, the figure and the generations it was read at. */
function setCommand(input: { projectId: string; itemId: string; expectedRevision: number; scope: RubricScope; keys: readonly string[];
  facts: VerticalPartFacts }): Omit<Extract<PosteVerticalPartCommand, { gesture: "set" }>, "intentKey"> | null {
  const scope = commandScope(input.scope);
  return scope ? { gesture: "set", projectId: input.projectId, itemId: input.itemId, expectedRevision: input.expectedRevision, scope,
    keys: [...input.keys], shown: { quantity: input.facts.quantity, unit: input.facts.unit, leftOut: input.facts.leftOut,
      registerRevision: input.facts.registerRevision, stackRevision: input.facts.stackRevision } } : null;
}

/**
 * One intention per content: the same command sent again (a lost answer) keeps its key and is answered by its receipt;
 * another content takes a new one.
 */
function useIntent() {
  const last = useRef<{ content: string; key: string } | null>(null);
  return (command: object) => {
    const content = JSON.stringify(command);
    if (last.current?.content !== content) last.current = { content, key: crypto.randomUUID() };
    return last.current.key;
  };
}

async function writePart(command: PosteVerticalPartCommand): Promise<PosteVerticalPartResult> {
  return unwrapTakeoffActionResult(await writePosteVerticalPartAction(command));
}

/**
 * « Liaisons verticales du poste »: the lines of the scope chosen (the affaire, a gaine), each with its verticals, its
 * figure and the tronçons it leaves out; the poste's lines ticked on opening, or the part's own when it is modified; the
 * sum following the ticks. « Ajouter … au poste » writes the part; a rubric or a poste changed meanwhile (its part's
 * revision, its list or its unit) is read again, both together, and shown with what changed, nothing written.
 */
export function PosteVerticalLinksDialog({ projectId, itemId, label, measure, unit, onClose, onWritten }: {
  projectId: string; itemId: string; label: string; measure: PosteVerticalMeasure; unit: string;
  onClose: () => void; onWritten: (result: PosteVerticalPartResult) => void;
}) {
  const titleId = useId();
  const scopeId = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // The poste's part as read with the rubric, active or withdrawn: what the dialog shows and the revision the write expects.
  const [stored, setStored] = useState<ItemVerticalPart | null>(null);
  const part = stored?.active ? stored : null;
  // The poste's measure and unit, as the screen gave them, then as the poste is read with the rubric.
  const [poste, setPoste] = useState<{ measure: PosteVerticalMeasure | null; unit: string }>({ measure, unit });
  const [failure, setFailure] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [scope, setScope] = useState<RubricScope>(part ? verticalPartRubricScope(part) : { kind: "affaire" });
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set());
  // What a refusal found changed, read again: the rubric, or the poste (its part, list or unit).
  const [changed, setChanged] = useState<"rubric" | "poste" | null>(null);
  const [busy, setBusy] = useState(false);
  const intent = useIntent();
  const live = useRef(true);
  // Set on each mount: a development double mount (StrictMode) would otherwise leave it false and the dialog stuck.
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const read = async () => unwrapTakeoffActionResult(await loadPosteVerticalRegisterAction(projectId, itemId));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    // The rubric and the poste's part, read together: the part is the affaire's, whatever the scope the poste is shown in.
    void Promise.all([read(), fetchItemLine(projectId, itemId)]).then(([data, { line }]) => {
      if (!current) return;
      const part = line.verticalPart?.active ? line.verticalPart : null;
      setStored(line.verticalPart ?? null);
      setPoste(posteOf(line));
      setLoaded(data);
      setFailure(null);
      // A part modified: its scope and the lines it holds that the rubric still has; else the poste's defaults.
      const own = part ? rubricView(data.register, verticalPartRubricScope(part)) : null;
      if (part && own?.lines) {
        const present = new Set(own.lines.map((line) => line.key));
        setScope(own.scope);
        setKeys(new Set(verticalPartKeys(part).filter((key) => present.has(key))));
      } else {
        setScope({ kind: "affaire" });
        setKeys(new Set(rubricDefaults(rubricView(data.register).lines ?? [], data.qualifiers, label).keys));
      }
    }, (error: unknown) => { if (current) setFailure(failureOf(error, READ_FAILED)); });
    return () => { current = false; };
    // Read once per opening (and per « Réessayer »): a label or a callback renewed by the screen does not reset the ticks.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt, itemId, projectId]);

  const view = useMemo(() => (loaded ? rubricView(loaded.register, scope) : null), [loaded, scope]);
  const lines = view?.lines ?? [];
  const shownMeasure = poste.measure ?? measure;
  const selection = rubricSelection(lines, keys, shownMeasure);
  const facts = view && poste.measure ? verticalPartFacts(view, selection, poste.measure, poste.unit) : null;
  const defaults = loaded ? rubricDefaults(lines, loaded.qualifiers, label) : null;
  const asked = loaded ? qualifiersSentence(loaded.qualifiers) : null;

  const chooseScope = (next: RubricScope) => {
    if (!loaded || busy) return;
    setScope(next);
    setKeys(new Set(rubricDefaults(rubricView(loaded.register, next).lines ?? [], loaded.qualifiers, label).keys));
  };
  const toggle = (key: string, on: boolean) => setKeys((current) => {
    const next = new Set(current);
    if (on) next.add(key); else next.delete(key);
    return next;
  });

  const confirm = async () => {
    if (!facts || !view || busy) return;
    const command = setCommand({ projectId, itemId, expectedRevision: stored?.revision ?? 0, scope: view.scope,
      keys: selection.lines.map((line) => line.key), facts });
    if (!command) return;
    setBusy(true);
    setProblem(null);
    try {
      const result = await writePart({ ...command, intentKey: intent(command) });
      if (live.current) onWritten(result);
    } catch (error) {
      if (!live.current) return;
      const message = failureOf(error, "Impossible d’enregistrer les liaisons verticales du poste.");
      if (message !== SAY.refusals.stale && message !== SAY.refusals.posteChanged) {
        setProblem(message);
        return;
      }
      // The rubric or the poste moved since they were shown: both read again (the part's revision, the poste's unit),
      // shown, nothing written; the next « Ajouter » expects what is read now.
      try {
        const [fresh, { line: posteNow }] = await Promise.all([read(), fetchItemLine(projectId, itemId)]);
        if (!live.current) return;
        const freshView = rubricView(fresh.register, scope);
        const present = new Set((freshView.lines ?? []).map((line) => line.key));
        const now = posteOf(posteNow);
        setLoaded(fresh);
        setStored(posteNow.verticalPart ?? null);
        setPoste(now);
        if (freshView.lines === null) setScope({ kind: "affaire" });
        setKeys(new Set([...keys].filter((key) => present.has(key))));
        setChanged(message === SAY.refusals.posteChanged ? "poste" : "rubric");
        if (!now.measure) setProblem(SAY.refusals.unit);
      } catch (reread) {
        if (live.current) setProblem(failureOf(reread, READ_FAILED));
      }
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const figure = (value: number) => {
    const quantity = rubricQuantity(value, shownMeasure, poste.unit);
    return quantity === null ? "—" : formatRubricQuantity(quantity, shownMeasure, poste.unit);
  };
  const measureWord = shownMeasure === "length" ? "longueur" : "dalles traversées";
  const shown = facts ? formatRubricQuantity(facts.quantity, facts.measure, facts.unit) : null;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent size="lg" aria-labelledby={titleId} data-testid="poste-liaisons-verticales">
        <DialogHeader>
          <DialogTitle id={titleId}>{SAY.title}</DialogTitle>
          <DialogDescription>
            « {label} » : {shownMeasure === "length" ? "la longueur" : "les dalles traversées"} des lignes cochées, en {poste.unit.trim()}.
            {shownMeasure === "length" ? " Elle s’ajoute" : " Elles s’ajoutent"} aux mesures des plans dans le total du poste.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {failure ? (
            <div role="alert" className="space-y-2">
              <p className="text-danger">{failure}</p>
              <Button size="sm" variant="outline" onClick={() => { setFailure(null); setAttempt((value) => value + 1); }}>Réessayer</Button>
            </div>
          ) : !view || !loaded ? (
            <p role="status" className="flex items-center gap-2 text-foreground-secondary"><Spinner /> Lecture de la rubrique…</p>
          ) : (
            <>
              {changed ? <p role="status" className="text-warning">{changed === "poste" ? SAY.posteRead : SAY.changed}</p> : null}
              {view.scopes.length > 1 ? (
                <div className="flex flex-col gap-1">
                  <label htmlFor={scopeId} className="typo-meta">Gaine</label>
                  <NativeSelect id={scopeId} className="sm:w-64" value={scopeValue(view.scope)} disabled={busy}
                    onChange={(event) => chooseScope(scopeOf(event.target.value, view.scopes))}>
                    {view.scopes.map((entry) => <option key={scopeValue(entry.scope)} value={scopeValue(entry.scope)}>{entry.label}</option>)}
                  </NativeSelect>
                </div>
              ) : null}
              <p className="text-xs text-foreground-secondary">
                {part ? SAY.fromPart : defaults?.matched ? SAY.matched(defaults.matched) : SAY.noMatch(asked)}
              </p>
              <fieldset className="flex flex-col">
                <legend className="sr-only">Lignes de la rubrique à ajouter</legend>
                <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
                  {lines.map((line) => {
                    const leftOut = shownMeasure === "length" ? line.left_out_of_length : line.left_out_of_slabs;
                    const name = `${line.nature} · ${line.material} · ${line.diameter}`;
                    return (
                      <li key={line.key}>
                        <label className="flex min-h-11 cursor-pointer items-center gap-2 py-2">
                          <input type="checkbox" className="size-4 shrink-0" checked={keys.has(line.key)} disabled={busy}
                            onChange={(event) => toggle(line.key, event.target.checked)} />
                          <span className="min-w-0 flex-1">
                            <span className="block font-medium">{name}</span>
                            <span className="block text-xs text-foreground-secondary">
                              {plural(line.verticalKeys.size, "liaison", "liaisons")}
                              {leftOut ? <span className="text-warning"> · {plural(leftOut, "tronçon à compléter", "tronçons à compléter")}</span> : null}
                            </span>
                          </span>
                          <span className="typo-data shrink-0">{figure(shownMeasure === "length" ? line.length_m : line.slabs)}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
              <p className="font-medium" aria-live="polite" data-testid="poste-liaisons-total">
                {selection.lines.length
                  ? `Total : ${figure(selection.total)} · ${plural(selection.verticals, "verticale", "verticales")}`
                  : `Aucune ligne cochée : rien à ajouter en ${measureWord}.`}
              </p>
              {selection.leftOut > 0 ? (
                <p className="text-warning">
                  {SAY.leftOut(selection.leftOut)}{" "}
                  <Link className="underline" href={verticalRegisterHref(projectId)}>Compléter la rubrique</Link>
                </p>
              ) : null}
              {problem ? <p role="alert" className="text-danger">{problem}</p> : null}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>Annuler</Button>
          <Button disabled={!facts || busy} onClick={() => void confirm()}>
            {busy ? <Spinner /> : null}{shown ? part ? SAY.update(shown) : SAY.add(shown) : "Ajouter au poste"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The poste's measure and unit as its line now states them. */
const posteOf = (line: Pick<ItemTableLine, "expectedUnit">) => ({ measure: posteVerticalMeasure(line.expectedUnit),
  unit: (line.expectedUnit ?? "").trim() });

const scopeValue = (scope: RubricScope) => (scope.kind === "shaft" ? `gt:${scope.id ?? scope.number}` : scope.kind);
const scopeOf = (value: string, scopes: ReadonlyArray<{ scope: RubricScope }>): RubricScope =>
  scopes.find((entry) => scopeValue(entry.scope) === value)?.scope ?? { kind: "affaire" };

/** The affaire's rubric as 2a's reader gives it (its write right aside). */
async function readRegister(projectId: string): Promise<StoredVerticalRegister> {
  const { revision, stack_revision, levels, shafts, verticals } = unwrapTakeoffActionResult(await loadTakeoffVerticalRegisterAction(projectId));
  return { revision, stack_revision, levels, shafts, verticals };
}

const DAY = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });
/** A figure of the sum: lengths with two decimals at least (to the millimetre when it counts), counts whole. */
const SUM = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 3, useGrouping: false });
const COUNT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3, useGrouping: false });
const sumFigure = (value: number, measure: PosteVerticalMeasure, unit: string) =>
  `${(measure === "length" ? SUM : COUNT).format(value)} ${unit.trim()}`;

/** « EU PVC Ø100 ; EV PVC Ø100, GT 3 — palier »: the part's lines (their count from four on) and its scope. */
function partSelectionText(part: ItemVerticalPart) {
  const lines = part.lines.length > 3 ? plural(part.lines.length, "ligne", "lignes") : part.lines.map(verticalPartLineName).join(" ; ");
  return part.scope.kind === "all" ? lines : `${lines}, ${verticalPartScopeLabel(part)}`;
}

/** What the poste's total does with its part: a sum the estimator can check, or why the part is not in it. */
function partTotal(part: ItemLineVerticalPart, line: Pick<ItemTableLine, "retained" | "verticalPart"> | null) {
  // A part in another unit than the poste's says so in its own sentence.
  if (part.status !== "counted") return part.status === "withdrawn" || part.status === "unit_changed" ? null : SAY.status[part.status];
  if (!line?.retained) return null;
  const partFigure = sumFigure(part.quantity, part.measure, part.unit);
  const plans = itemPlansRetained(line);
  if (!plans) return SAY.alone(partFigure);
  return SAY.sum(sumFigure(plans.quantity, part.measure, part.unit), partFigure, sumFigure(line.retained.quantity, part.measure, part.unit));
}

/**
 * The poste's vertical part, in its quantity area, whatever the scope the poste was opened in: what it adds (figure,
 * verticals, lines, gaine, the day the rubric was read for it), the sum the total makes with the plans (in the affaire's scope; in a plan's,
 * that it belongs to no plan), why it is not counted when it is not, and the comparison with the rubric as it is now.
 * « Modifier » reopens the dialog on its selection, « Retirer » withdraws it, « Mettre à jour » takes the rubric's new
 * figure in one click when no tronçon is left out. A part no longer in the poste's unit is said so, compared with nothing,
 * to redo (« Modifier ») or withdraw. A refused gesture reads the poste and the rubric again. Where the poste has no part,
 * the tool itself, unless « Obtenir la quantité » already offers it.
 */
export function PosteVerticalPartSection({ projectId, itemId, line, wholeAffaire, readAffaire, version, offered, canWithdraw, obtainOffers,
  onOpen, onWritten, onStale }: {
  projectId: string; itemId: string;
  /** The line shown: in the affaire's scope it holds the part; in a plan's, the affaire's line is read for it. */
  line: ItemTableLine;
  wholeAffaire: boolean;
  /** In a plan's scope, whether to read the affaire's line (the rubric holds a vertical, or the affaire a part). */
  readAffaire: boolean;
  version: number;
  /** The tool's own rule (PosteVerticalLinks): its gestures are offered only then. */
  offered: boolean;
  /** A takeoff operator withdraws a part even where the tool is not offered (the poste's unit no longer takes one). */
  canWithdraw: boolean;
  /** « Obtenir la quantité » shows the tool already. */
  obtainOffers: boolean;
  onOpen: () => void;
  onWritten: (result: PosteVerticalPartResult) => void;
  /** A gesture refused: the screen reads the poste again. */
  onStale: () => void;
}) {
  const [written, setWritten] = useState(0);
  const affaire = useSWR(!wholeAffaire && readAffaire ? ["poste-vertical-part-line", projectId, itemId, version, written] : null,
    () => fetchItemLine(projectId, itemId), { shouldRetryOnError: false, keepPreviousData: true });
  const affaireLine = wholeAffaire ? line : affaire.data?.line ?? null;
  const part = affaireLine?.verticalPart ?? null;
  const active = part?.active ? part : null;
  const statuses = useVerticalStatuses(projectId,part ? [itemId] : [],`${version}-${part?.revision ?? 0}`);
  const quoteStatus = part && <VerticalPosteStatus projectId={projectId} active={part.active} rows={statuses.data} error={Boolean(statuses.error)} />;
  const posteUnit = affaireLine?.expectedUnit ?? line.expectedUnit;
  // The poste no longer in the part's unit: nothing to compare, the part to redo or withdraw.
  const unitChanged = active ? !verticalPartInPosteUnit(active.unit, posteUnit) : false;
  const register = useSWR(active && !unitChanged ? ["poste-vertical-part-register", projectId, version, written] : null,
    () => readRegister(projectId), { shouldRetryOnError: false, keepPreviousData: true });
  const check = active && !unitChanged && register.data ? checkVerticalPart(active, register.data, posteUnit) : null;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const intent = useIntent();
  const done = (result: PosteVerticalPartResult) => {
    setWritten((value) => value + 1);
    onWritten(result);
  };
  // A refusal (the poste or the rubric changed meanwhile, or none could be read): both are read again, so that the next
  // gesture expects what is shown then.
  const refusedNow = (error: unknown, fallback: string) => {
    setProblem(failureOf(error, fallback));
    setWritten((value) => value + 1);
    onStale();
  };

  const withdraw = async () => {
    if (!active || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const command = { gesture: "withdraw" as const, projectId, itemId, expectedRevision: active.revision };
      done(await writePart({ ...command, intentKey: intent(command) }));
    } catch (error) {
      refusedNow(error, "Impossible de retirer les liaisons verticales du poste.");
    } finally {
      setBusy(false);
    }
  };
  // « Mettre à jour »: the rubric read again first; the figure written is the server's, computed from the part's selection.
  const update = async () => {
    if (!active || busy || check?.kind !== "different") return;
    setBusy(true);
    setProblem(null);
    try {
      const fresh = await readRegister(projectId);
      void register.mutate(fresh, { revalidate: false });
      const now = checkVerticalPart(active, fresh, posteUnit);
      if (now?.kind !== "different" || now.leftOut > 0 || now.now !== check.now) {
        setProblem(SAY.movedAgain);
        return;
      }
      const command = setCommand({ projectId, itemId, expectedRevision: active.revision, scope: verticalPartRubricScope(now.facts),
        keys: verticalPartKeys(now.facts), facts: now.facts });
      if (!command) return;
      done(await writePart({ ...command, intentKey: intent(command) }));
    } catch (error) {
      refusedNow(error, SAY.rereadFailed);
    } finally {
      setBusy(false);
    }
  };

  if (!active) {
    return <>{quoteStatus}{offered && !obtainOffers ? (
      <div className="flex flex-col gap-1" data-testid="poste-liaisons-outil">
        <Button size="sm" variant="outline" className={cn("w-full", "pointer-coarse:h-11")} onClick={onOpen}>Ajouter les liaisons verticales</Button>
      </div>
    ) : null}</>;
  }
  const total = wholeAffaire ? partTotal(active, affaireLine) : SAY.planScope;
  const leftOut = check && (check.kind === "equal" || check.kind === "different" || check.kind === "gone") ? check.leftOut : 0;
  return (
    <section aria-label="Liaisons verticales du poste" className="flex flex-col gap-1 rounded-control border border-border-subtle p-2 text-xs"
      data-testid="poste-liaisons-part">
      <p className="text-sm">
        <span className="font-medium">Liaisons verticales</span>
        {" · "}<span className="typo-data">{formatRubricQuantity(active.quantity, active.measure, active.unit)}</span>
        {" · "}{plural(active.verticals, "verticale", "verticales")} ({partSelectionText(active)})
        {" · "}rubrique du {DAY.format(new Date(active.setAt))}
      </p>
      {total ? <p className={cn(active.status === "counted" ? "text-foreground-secondary" : "text-warning")} data-testid="poste-liaisons-somme">
        {total}</p> : null}
      {unitChanged ? <p role="status" className="text-warning">{SAY.unitChanged(active.unit.trim(), posteUnit?.trim() || null)}</p> : null}
      {check?.kind === "equal" ? <p className="text-success">{SAY.equal}</p>
        : check?.kind === "different" ? <p role="status" className="text-warning">{SAY.different(check.now, check.retained)}</p>
          : check?.kind === "gone" ? <p role="status" className="text-warning">{SAY.gone(check.missing)}</p>
            : check?.kind === "gaine" ? <p role="status" className="text-warning">{SAY.gaine(check.name)}</p> : null}
      {leftOut > 0 ? (
        <p className="text-warning">
          {SAY.leftOut(leftOut)}{" "}
          <Link className="underline" href={verticalRegisterHref(projectId)}>Compléter la rubrique</Link>
          {check?.kind === "different" && offered ? <> {SAY.throughDialog}</> : null}
        </p>
      ) : null}
      {quoteStatus}
      {offered || canWithdraw ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {offered && check?.kind === "different" && leftOut === 0 ? (
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={() => void update()}>{SAY.refresh}</Button>
          ) : null}
          {offered ? <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={busy} onClick={onOpen}>{SAY.modify}</Button> : null}
          <Button size="sm" variant="ghost" className="pointer-coarse:h-11" disabled={busy} onClick={() => void withdraw()}>{SAY.withdraw}</Button>
        </div>
      ) : null}
      {problem ? <p role="alert" className="text-danger">{problem}</p> : null}
    </section>
  );
}
