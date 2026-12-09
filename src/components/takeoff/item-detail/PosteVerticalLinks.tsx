"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import useSWR from "swr";

import { loadTakeoffVerticalRegisterAction } from "@/app/dashboard/affaires/_actions/takeoff-vertical-register";
import { countTakeoffVerticalsAction, loadPosteVerticalRegisterAction } from "@/app/dashboard/affaires/_actions/takeoff-vertical-register-poste";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { ItemEntryView } from "@/lib/takeoff/item-table";
import type { StoredVerticalRegister } from "@/lib/takeoff/vertical-register";
import {
  checkRubricEntry, formatRubricQuantity, qualifiersSentence, readRubricNote, RUBRIC_POSTE_SENTENCES as SAY, rubricDefaults,
  rubricNoteLineKey, rubricPrefill, rubricQuantity, rubricSelection, rubricView, type PosteVerticalMeasure, type PosteVerticalQualifiers,
  type RubricNote, type RubricPrefill, type RubricScope,
} from "@/lib/takeoff/vertical-register-poste";
import { cn } from "@/lib/utils";

/**
 * « Liaisons verticales » on a poste (lot 2b): the rubric's totals taken into the poste through its confirmed entry. The
 * tool sits in « Obtenir la quantité » beside « Saisir », offered where an entry is (the same rule), on a poste in a metric
 * length or counted in units, once the affaire's rubric holds a vertical. Its dialog lists the rubric's lines, those of the
 * poste's material, diameter and network ticked; « Retenir » reads the rubric again and opens the usual entry prefilled
 * (quantity, unit, « Calcul documenté », the note). Afterwards, the entry whose note the application wrote is compared
 * with the rubric as it is now. Nothing changes the address: the dialog opens over the poste's one screen.
 */

/** The rubric's page, where its totals are declared and completed. */
export const verticalRegisterHref = (projectId: string) => `/dashboard/affaires/${projectId}/takeoff/liaisons-verticales`;

/**
 * Whether the affaire's rubric holds a vertical: read once per affaire, and again when the window comes back (a rubric
 * filled in another tab makes the tool appear without a reload).
 */
export function useVerticalLinksOffered(projectId: string, enabled: boolean) {
  const count = useSWR(enabled ? ["poste-vertical-links-count", projectId] : null,
    async () => unwrapTakeoffActionResult(await countTakeoffVerticalsAction(projectId)),
    { revalidateOnFocus: true, shouldRetryOnError: false });
  return enabled && (count.data ?? 0) > 0;
}

type Loaded = { register: StoredVerticalRegister; qualifiers: PosteVerticalQualifiers };

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

/**
 * « Reprendre les liaisons verticales »: the lines of the scope chosen (the affaire, a gaine), each with its verticals, its
 * figure and the tronçons it leaves out; the poste's lines ticked on opening; the sum following the ticks. « Retenir »
 * reads the rubric again: unchanged, the entry opens prefilled (`onRetain`); changed, the dialog shows it read anew and
 * says so, nothing prefilled. Opened from an entry the rubric gave (`from`), it starts on that entry's scope and lines.
 */
export function PosteVerticalLinksDialog({ projectId, itemId, label, measure, unit, from = null, onClose, onRetain }: {
  projectId: string; itemId: string; label: string; measure: PosteVerticalMeasure; unit: string; from?: RubricNote | null;
  onClose: () => void; onRetain: (prefill: RubricPrefill) => void;
}) {
  const titleId = useId();
  const scopeId = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [scope, setScope] = useState<RubricScope>(from?.scope ?? { kind: "affaire" });
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set());
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  // Set on each mount: a development double mount (StrictMode) would otherwise leave it false and « Retenir » stuck.
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const read = async () => unwrapTakeoffActionResult(await loadPosteVerticalRegisterAction(projectId, itemId));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void loadPosteVerticalRegisterAction(projectId, itemId).then(unwrapTakeoffActionResult).then((data) => {
      if (!current) return;
      setLoaded(data);
      setFailure(null);
      // From an entry: its scope and the lines its note names that the rubric still has; else the poste's defaults.
      const noteLines = from && Array.isArray(from.lines) ? from.lines : null;
      const noted = from && noteLines ? rubricView(data.register, from.scope) : null;
      if (noteLines && noted?.lines) {
        const present = new Set(noted.lines.map((line) => line.key));
        setScope(noted.scope);
        setKeys(new Set(noteLines.map(rubricNoteLineKey).filter((key) => present.has(key))));
      } else {
        setScope({ kind: "affaire" });
        setKeys(new Set(rubricDefaults(rubricView(data.register).lines ?? [], data.qualifiers, label).keys));
      }
    }, (error: unknown) => { if (current) setFailure(error instanceof Error ? error.message : "Impossible de lire les liaisons verticales de l’affaire."); });
    return () => { current = false; };
  }, [attempt, from, itemId, label, projectId]);

  const view = useMemo(() => (loaded ? rubricView(loaded.register, scope) : null), [loaded, scope]);
  const lines = view?.lines ?? [];
  const selection = rubricSelection(lines, keys, measure);
  const prefill = view ? rubricPrefill(view, selection, measure, unit) : null;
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

  // The rubric read again before anything is prefilled: another generation is shown, never retained unseen.
  const retain = async () => {
    if (!prefill || !view || busy) return;
    setBusy(true);
    try {
      const fresh = await read();
      if (!live.current) return;
      if (fresh.register.revision === view.revision && fresh.register.stack_revision === view.stackRevision) {
        onRetain(prefill);
        return;
      }
      const freshView = rubricView(fresh.register, scope);
      const present = new Set((freshView.lines ?? []).map((line) => line.key));
      setLoaded(fresh);
      if (freshView.lines === null) setScope({ kind: "affaire" });
      setKeys(new Set([...keys].filter((key) => present.has(key))));
      setChanged(true);
    } catch (error) {
      if (live.current) setFailure(error instanceof Error ? error.message : "Impossible de lire les liaisons verticales de l’affaire.");
    } finally {
      if (live.current) setBusy(false);
    }
  };

  const figure = (value: number) => {
    const quantity = rubricQuantity(value, measure, unit);
    return quantity === null ? "—" : formatRubricQuantity(quantity, measure, unit);
  };
  const measureWord = measure === "length" ? "longueur" : "dalles traversées";

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent size="lg" aria-labelledby={titleId} data-testid="poste-liaisons-verticales">
        <DialogHeader>
          <DialogTitle id={titleId}>{SAY.title}</DialogTitle>
          <DialogDescription>
            « {label} » : {measure === "length" ? "la longueur" : "les dalles traversées"} des lignes cochées, en {unit.trim()}. La quantité est
            ensuite confirmée comme toute saisie.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {failure ? (
            <div role="alert" className="space-y-2">
              <p className="text-danger">{failure}</p>
              <Button size="sm" variant="outline" onClick={() => { setFailure(null); setAttempt((value) => value + 1); }}>Réessayer</Button>
            </div>
          ) : !view ? (
            <p role="status" className="flex items-center gap-2 text-foreground-secondary"><Spinner /> Lecture de la rubrique…</p>
          ) : (
            <>
              {changed ? <p role="status" className="text-warning">{SAY.changed}</p> : null}
              {view.scopes.length > 1 ? (
                <div className="flex flex-col gap-1">
                  <label htmlFor={scopeId} className="typo-meta">Gaine</label>
                  <NativeSelect id={scopeId} className="sm:w-64" value={scopeValue(view.scope)} disabled={busy}
                    onChange={(event) => chooseScope(scopeOf(event.target.value))}>
                    {view.scopes.map((entry) => <option key={scopeValue(entry.scope)} value={scopeValue(entry.scope)}>{entry.label}</option>)}
                  </NativeSelect>
                </div>
              ) : null}
              <p className="text-xs text-foreground-secondary">
                {from ? SAY.fromEntry : defaults?.matched ? SAY.matched(defaults.matched) : SAY.noMatch(asked)}
              </p>
              <fieldset className="flex flex-col">
                <legend className="sr-only">Lignes de la rubrique à reprendre</legend>
                <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
                  {lines.map((line) => {
                    const leftOut = measure === "length" ? line.left_out_of_length : line.left_out_of_slabs;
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
                          <span className="typo-data shrink-0">{figure(measure === "length" ? line.length_m : line.slabs)}</span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
              </fieldset>
              <p className="font-medium" aria-live="polite" data-testid="poste-liaisons-total">
                {selection.lines.length
                  ? `Total : ${figure(selection.total)} · ${plural(selection.verticals, "verticale", "verticales")}`
                  : `Aucune ligne cochée : rien à retenir en ${measureWord}.`}
              </p>
              {selection.leftOut > 0 ? (
                <p className="text-warning">
                  {SAY.leftOut(selection.leftOut)}{" "}
                  <Link className="underline" href={verticalRegisterHref(projectId)}>Compléter la rubrique</Link>
                </p>
              ) : null}
              {prefill && !prefill.named ? <p className="text-xs text-warning">{SAY.unnamedWarning}</p> : null}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>Annuler</Button>
          <Button disabled={!prefill || busy} onClick={() => void retain()}>
            {busy ? <Spinner /> : null}{prefill ? `Retenir ${formatRubricQuantity(prefill.value, measure, unit)}` : "Retenir"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const scopeValue = (scope: RubricScope) => (scope.kind === "shaft" ? `gt:${scope.number}` : scope.kind);
const scopeOf = (value: string): RubricScope => (value.startsWith("gt:") ? { kind: "shaft", number: Number(value.slice(3)) }
  : value === "unshafted" ? { kind: "unshafted" } : { kind: "affaire" });

/** The affaire's rubric as 2a's reader gives it (its write right aside). */
async function readRegister(projectId: string): Promise<StoredVerticalRegister> {
  const { revision, stack_revision, levels, shafts, verticals } = unwrapTakeoffActionResult(await loadTakeoffVerticalRegisterAction(projectId));
  return { revision, stack_revision, levels, shafts, verticals };
}

/**
 * The poste's entries a note of the rubric may tie to it, the plan shown first, then the poste's own, then its other plans':
 * the first one in « Calcul documenté », included, whose note the application wrote is the one compared. Another category
 * or a hypothesis not included is not the rubric's figure: it is never said to agree with it.
 */
export function rubricEntryOf(entries: ReadonlyArray<ItemEntryView | null | undefined>): ItemEntryView | null {
  return entries.find((entry): entry is ItemEntryView => Boolean(entry && entry.category === "documented_calculation" && entry.included
    && readRubricNote(entry.note))) ?? null;
}

/**
 * Afterwards: the entry the rubric gave, compared with the rubric now. Equal, said; different, the new figure and
 * « Remplacer la saisie par … » where an entry is offered, read again before the entry opens. When the lines now leave
 * tronçons out, said with the dialog's own sentence and link, and the replacement goes through the dialog (`onReview`),
 * where that is stated before retaining. A line or the gaine gone, said, no figure; a note that names no lines, said once.
 * A note the member rewrote shows nothing (no entry given here).
 */
export function PosteVerticalLinksCheck({ projectId, entry, version, canReplace, onReplace, onReview = null }: {
  projectId: string; entry: ItemEntryView; version: number; canReplace: boolean;
  onReplace: (prefill: RubricPrefill, entry: ItemEntryView) => void;
  /** Opens « Reprendre les liaisons verticales » on the entry's scope and lines; null where the tool is not offered. */
  onReview?: (() => void) | null;
}) {
  const register = useSWR(["poste-vertical-links-register", projectId, version], () => readRegister(projectId),
    { shouldRetryOnError: false, keepPreviousData: true });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const check = register.data ? checkRubricEntry(entry, register.data) : null;
  if (!check) return null;
  const leftOut = check.kind === "equal" || check.kind === "different" ? check.leftOut : check.kind === "gone" ? check.leftOut ?? 0 : 0;
  const replace = async () => {
    if (check.kind !== "different" || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      // Read again: the figure offered is the rubric's at the moment of the entry, never one read before (nor the cache's
      // when the read fails). What was read is shown.
      const fresh = await readRegister(projectId);
      void register.mutate(fresh, { revalidate: false });
      const now = checkRubricEntry(entry, fresh);
      if (now?.kind === "different" && now.leftOut === 0 && now.prefill.note === check.prefill.note && now.prefill.quantity === check.prefill.quantity) {
        onReplace(now.prefill, entry);
      } else {
        setProblem(SAY.movedAgain);
      }
    } catch {
      setProblem(SAY.rereadFailed);
    } finally {
      setBusy(false);
    }
  };
  const review = canReplace && onReview && (check.kind === "different" || check.kind === "gone") && leftOut > 0 ? (
    <Button size="sm" variant="outline" className={cn("w-full", "pointer-coarse:h-11")} onClick={onReview}>{SAY.title}</Button>
  ) : null;
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="poste-liaisons-suivi">
      {check.kind === "equal" ? <p className="text-success">{SAY.equal}</p>
        : check.kind === "different" ? (
          <>
            <p role="status" className="text-warning">{SAY.different(check.now, check.retained)}</p>
            {canReplace && leftOut === 0 ? (
              <Button size="sm" variant="outline" className={cn("w-full", "pointer-coarse:h-11")} disabled={busy} onClick={() => void replace()}>
                {SAY.replace(check.now)}
              </Button>
            ) : null}
          </>
        ) : check.kind === "gone" ? <p role="status" className="text-warning">{SAY.gone(check.missing)}</p>
          : check.kind === "gaine" ? <p role="status" className="text-warning">{SAY.gaine(check.name)}</p>
            : <p className="text-foreground-secondary">{SAY.unnamed(check.lines)}</p>}
      {leftOut > 0 ? (
        <p className="text-warning">
          {SAY.leftOut(leftOut)}{" "}
          <Link className="underline" href={verticalRegisterHref(projectId)}>Compléter la rubrique</Link>
          {check.kind === "different" && canReplace ? <> {SAY.throughDialog}</> : null}
        </p>
      ) : null}
      {review}
      {problem ? <p role="alert" className="text-danger">{problem}</p> : null}
    </div>
  );
}

/** The scope an entry of the rubric was made in, for the entry that replaces it: its plan, or none (the entry chooses). */
export const replacementPlanKey = (entry: ItemEntryView) => (entry.scope === "plan" ? entry.planKey ?? undefined : undefined);
