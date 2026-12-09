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
  checkRubricEntry, defaultRubricKeys, formatRubricQuantity, qualifiersSentence, readRubricNote, RUBRIC_POSTE_SENTENCES as SAY, rubricPrefill,
  rubricQuantity, rubricSelection, rubricView, type PosteVerticalMeasure, type PosteVerticalQualifiers, type RubricPrefill,
  type RubricScope,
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

/** Whether the affaire's rubric holds a vertical, read once per affaire for the visit (and again on each `enabled` poste). */
export function useVerticalLinksOffered(projectId: string, enabled: boolean) {
  const count = useSWR(enabled ? ["poste-vertical-links-count", projectId] : null,
    async () => unwrapTakeoffActionResult(await countTakeoffVerticalsAction(projectId)),
    { revalidateOnFocus: false, shouldRetryOnError: false });
  return enabled && (count.data ?? 0) > 0;
}

type Loaded = { register: StoredVerticalRegister; qualifiers: PosteVerticalQualifiers };

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

/**
 * « Reprendre les liaisons verticales »: the lines of the scope chosen (the affaire, a gaine), each with its verticals, its
 * figure and the tronçons it leaves out; the poste's lines ticked on opening; the sum following the ticks. « Retenir »
 * reads the rubric again: unchanged, the entry opens prefilled (`onRetain`); changed, the dialog shows it read anew and
 * says so, nothing prefilled.
 */
export function PosteVerticalLinksDialog({ projectId, itemId, label, measure, unit, onClose, onRetain }: {
  projectId: string; itemId: string; label: string; measure: PosteVerticalMeasure; unit: string;
  onClose: () => void; onRetain: (prefill: RubricPrefill) => void;
}) {
  const titleId = useId();
  const scopeId = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [scope, setScope] = useState<RubricScope>({ kind: "affaire" });
  const [keys, setKeys] = useState<ReadonlySet<string>>(new Set());
  const [changed, setChanged] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const read = async () => unwrapTakeoffActionResult(await loadPosteVerticalRegisterAction(projectId, itemId));
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    void loadPosteVerticalRegisterAction(projectId, itemId).then(unwrapTakeoffActionResult).then((data) => {
      if (!current) return;
      setLoaded(data);
      setFailure(null);
      setKeys(new Set(defaultRubricKeys(rubricView(data.register).lines ?? [], data.qualifiers)));
    }, (error: unknown) => { if (current) setFailure(error instanceof Error ? error.message : "Impossible de lire les liaisons verticales de l’affaire."); });
    return () => { current = false; };
  }, [attempt, itemId, projectId]);

  const view = useMemo(() => (loaded ? rubricView(loaded.register, scope) : null), [loaded, scope]);
  const lines = view?.lines ?? [];
  const selection = rubricSelection(lines, keys, measure);
  const prefill = view ? rubricPrefill(view, selection, measure, unit) : null;
  const matched = loaded ? qualifiersSentence(loaded.qualifiers) : null;
  const defaults = loaded ? defaultRubricKeys(lines, loaded.qualifiers) : [];

  const chooseScope = (next: RubricScope) => {
    if (!loaded) return;
    setScope(next);
    setKeys(new Set(defaultRubricKeys(rubricView(loaded.register, next).lines ?? [], loaded.qualifiers)));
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
              {view.scopes.length > 2 ? (
                <div className="flex flex-col gap-1">
                  <label htmlFor={scopeId} className="typo-meta">Gaine</label>
                  <NativeSelect id={scopeId} className="sm:w-64" value={scopeValue(view.scope)}
                    onChange={(event) => chooseScope(scopeOf(event.target.value))}>
                    {view.scopes.map((entry) => <option key={scopeValue(entry.scope)} value={scopeValue(entry.scope)}>{entry.label}</option>)}
                  </NativeSelect>
                </div>
              ) : null}
              <p className="text-xs text-foreground-secondary">
                {defaults.length && matched ? SAY.matched(matched) : SAY.noMatch(matched)}
              </p>
              <fieldset className="flex flex-col">
                <legend className="sr-only">Lignes de la rubrique à reprendre</legend>
                <ul className="flex flex-col divide-y divide-border-subtle border-y border-border-subtle">
                  {lines.map((line) => {
                    const leftOut = measure === "length" ? line.left_out_of_length : line.left_out_of_slabs;
                    const name = `${line.nature} · ${line.material} · ${line.diameter}`;
                    return (
                      <li key={line.key}>
                        <label className="flex min-h-11 cursor-pointer items-center gap-3 py-2">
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

/**
 * The poste's entries a note of the rubric may tie to it, the plan shown first, then the poste's own, then its other plans':
 * the first one whose note the application wrote is the one compared.
 */
export function rubricEntryOf(entries: ReadonlyArray<ItemEntryView | null | undefined>): ItemEntryView | null {
  return entries.find((entry): entry is ItemEntryView => Boolean(entry && readRubricNote(entry.note))) ?? null;
}

/**
 * Afterwards: the entry the rubric gave, compared with the rubric now. Equal, said; different, the new figure and
 * « Remplacer la saisie par … » where an entry is offered, read again before the entry opens; a line or a gaine gone,
 * said, no figure; a note that names no lines, said once. A note the member rewrote shows nothing (no entry given here).
 */
export function PosteVerticalLinksCheck({ projectId, entry, version, canReplace, onReplace }: {
  projectId: string; entry: ItemEntryView; version: number; canReplace: boolean;
  onReplace: (prefill: RubricPrefill, entry: ItemEntryView) => void;
}) {
  const register = useSWR(["poste-vertical-links-register", projectId, version], async () => {
    const { revision, stack_revision, levels, shafts, verticals } = unwrapTakeoffActionResult(await loadTakeoffVerticalRegisterAction(projectId));
    return { revision, stack_revision, levels, shafts, verticals } satisfies StoredVerticalRegister;
  }, { shouldRetryOnError: false, keepPreviousData: true });
  const [busy, setBusy] = useState(false);
  const check = register.data ? checkRubricEntry(entry, register.data) : null;
  if (!check) return null;
  const replace = async () => {
    if (check.kind !== "different" || busy) return;
    setBusy(true);
    try {
      // Read again: the figure offered is the rubric's at the moment of the entry, never one read before.
      const fresh = await register.mutate();
      const now = fresh ? checkRubricEntry(entry, fresh) : null;
      if (now?.kind === "different" && now.prefill.note === check.prefill.note && now.prefill.quantity === check.prefill.quantity) {
        onReplace(now.prefill, entry);
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-1 text-xs" data-testid="poste-liaisons-suivi">
      {check.kind === "equal" ? <p className="text-success">{SAY.equal}</p>
        : check.kind === "different" ? (
          <>
            <p role="status" className="text-warning">{SAY.different(check.now, check.retained)}</p>
            {canReplace ? (
              <Button size="sm" variant="outline" className={cn("w-full", "pointer-coarse:h-11")} disabled={busy} onClick={() => void replace()}>
                {SAY.replace(check.now)}
              </Button>
            ) : null}
          </>
        ) : check.kind === "gone" ? <p role="status" className="text-warning">{SAY.gone(check.missing)}</p>
          : <p className="text-foreground-secondary">{SAY.unnamed(check.lines)}</p>}
    </div>
  );
}

/** The scope an entry of the rubric was made in, for the entry that replaces it: its plan, or none (the entry chooses). */
export const replacementPlanKey = (entry: ItemEntryView) => (entry.scope === "plan" ? entry.planKey ?? undefined : undefined);
