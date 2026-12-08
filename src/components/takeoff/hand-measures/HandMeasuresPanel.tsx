"use client";

import { useId, useState } from "react";

import { uiFill, UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { KeyFigure } from "@/components/ui/key-figure";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { useWorkspacePanel, WorkspacePanel, workspaceContent } from "@/components/workspace";
import {
  entryAgrees,
  entryMismatchSentence,
  formatHandFigure,
  formatHandQuantity,
  handMeasureNote,
  HAND_MEASURE_SENTENCES as SAY,
  HAND_MEASURE_UNIT,
  offMeasureSentence,
  parseTypedLength,
  quantityInUnit,
  retainBlocked,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { describePlanTraceValue, formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { cn } from "@/lib/utils";

import { useTraceOrigins } from "./HandMeasuresRemoveDialog";
import { HandMeasuresStart } from "./HandMeasuresStart";
import { HAND_MEASURES_PANEL_ID, useHandMeasures, type HandMeasuresContextValue,
  type HandTraceShown } from "./handMeasuresContext";

/**
 * The panel « Mesures à la main » (a WorkspacePanel in `start`, after the marks'): the page's scale, the poste's tracés
 * of the page (each chosen is shown on the plan; « Retirer » asks first), the other pages of the plan that carry some,
 * the poste's total on this plan, and « Retenir », which opens the entry the member confirms. Its count is the total.
 * Values and totals read in the poste's measure: metres, or square metres for a poste in m². A tracé of the other
 * measure is listed with its value and « hors total », and the total says how many it leaves out.
 */

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

export function HandMeasuresPanel({ className }: { className?: string }) {
  const hand = useHandMeasures();
  const control = useWorkspacePanel(hand?.panel ?? NO_PANEL);
  const { text: uiText } = useUiLanguage();
  if (!hand) return null;
  const total = hand.total && !("refused" in hand.total) ? hand.total : null;
  const count = total ? formatHandQuantity(total.total, HAND_MEASURE_UNIT[hand.measure]) : undefined;
  return (
    <WorkspacePanel title={uiText("Mesures à la main")} control={control} count={count} className={className} bodyClassName={workspaceContent.body}>
      <div id={HAND_MEASURES_PANEL_ID} data-testid="mesures-main-panneau" className="flex min-w-0 flex-col gap-4">
        <PanelBody hand={hand} />
      </div>
    </WorkspacePanel>
  );
}

const NO_PANEL = { open: false, asks: 0, set: () => undefined, usedAt: () => 0, use: () => undefined };

function PanelBody({ hand }: { hand: HandMeasuresContextValue }) {
  // The tool's fixed sentences are kept in French as values (hand-measures.ts and its scale, strokes and server refusals):
  // each is translated where it is shown; a sentence composed with values is left as it is.
  const { text: uiText } = useUiLanguage();
  if (hand.status === "refused") return <p className="text-sm text-muted-foreground">Les tracés de ce plan ne vous sont pas accessibles.</p>;
  if (hand.status === "error") {
    return (
      <p role="alert" className="flex flex-wrap items-center gap-2 text-sm">{uiText(SAY.readFailed)}
        <Button size="xs" variant="outline" className={touch} onClick={hand.readAgain}>Réessayer</Button>
      </p>
    );
  }
  if (hand.status === "loading") {
    return <p className="flex items-center gap-2 text-xs text-muted-foreground"><Spinner aria-label="Chargement" />Chargement des tracés…</p>;
  }
  return (
    <>
      {hand.readOnly ? <p className="text-sm text-foreground-secondary" data-testid="mesures-main-lecture-seule">{uiText(hand.readOnly)}</p> : null}
      {hand.pointingBlocked ? <p className="text-sm text-warning">{uiText(hand.pointingBlocked)}</p> : null}
      <ScaleSection hand={hand} />
      {/* Where nothing is measured yet on the page, how to: the poste's gestures, each started from here. */}
      {hand.traces.length === 0 && hand.canEdit && !hand.tool ? <HandMeasuresStart /> : null}
      <TracesSection hand={hand} onRemove={(trace) => hand.askRemove(trace.id)} />
      {hand.otherPages.length ? (
        <section className={workspaceContent.section} aria-labelledby="mesures-main-autres-pages">
          <h3 id="mesures-main-autres-pages" className={workspaceContent.sectionTitle}>Autres pages de ce plan</h3>
          <ul className="flex flex-wrap gap-2">
            {hand.otherPages.map(({ page, count }) => (
              <li key={page}><Button size="xs" variant="outline" className={touch} onClick={() => hand.showPage(page)}>
                <UiText value={count > 1 ? "Page {page} · {count} tracés" : "Page {page} · {count} tracé"} values={{ page, count }} />
              </Button></li>
            ))}
          </ul>
        </section>
      ) : null}
      <TotalSection hand={hand} />
      {hand.canEdit ? (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="pointer-coarse:size-5" checked={hand.snap} onChange={(event) => hand.setSnap(event.target.checked)} />
          Accrocher aux traits du plan
        </label>
      ) : null}
    </>
  );
}

function ScaleSection({ hand }: { hand: HandMeasuresContextValue }) {
  const { text: uiText } = useUiLanguage();
  const offer = hand.scaleOffer;
  const lengthId = useId();
  const unitId = useId();
  const [length, setLength] = useState("");
  const [unit, setUnit] = useState<"m" | "cm" | "mm">("m");
  const [error, setError] = useState<string | null>(null);
  const [clearing, setClearing] = useState(false);
  const pointed = hand.scaleDraft.from && hand.scaleDraft.to;
  // A page carrying a live tracé of a sent poste keeps its hand scale: the database refuses any change of it.
  const mayPose = hand.canEdit && !hand.scaleFrozen;
  return (
    <section className={workspaceContent.section} aria-labelledby="mesures-main-echelle">
      <h3 id="mesures-main-echelle" className={workspaceContent.sectionTitle}>
        <UiText value="Échelle de la page {page}" values={{ page: hand.page }} />
      </h3>
      {!offer ? <p className="text-sm text-muted-foreground">Le plan n’est pas encore affiché.</p>
        : offer.kind === "unknown" ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm" data-testid="mesures-main-echelle">{uiText(SAY.scaleUnknown)}</p>
            {mayPose && !pointed ? (
              <Button size="xs" variant="outline" className={cn("self-start", touch)} onClick={() => hand.setTool("scale")}>Poser l’échelle</Button>
            ) : null}
          </div>
        ) : offer.kind === "own" ? <p className="text-sm" data-testid="mesures-main-echelle"><UiText value="Échelle : {scale}" values={{ scale: offer.label }} /></p>
          : offer.kind === "hand" ? (
            <div className="flex flex-col gap-2">
              <p className="text-sm" data-testid="mesures-main-echelle"><UiText value="Échelle : {scale}" values={{ scale: offer.label }} /></p>
              {mayPose && !pointed ? <div className="flex flex-wrap gap-2">
                <Button size="xs" variant="outline" className={touch} onClick={() => hand.setTool("scale")}>Reposer</Button>
                <Button size="xs" variant="ghost" className={touch} disabled={hand.busy} onClick={() => setClearing(true)}>Retirer</Button>
              </div> : null}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <p className="text-sm" data-testid="mesures-main-echelle"><UiText value="Sans échelle : {reason}" values={{ reason: uiText(offer.reason) }} /></p>
              {mayPose && offer.canPose && !pointed ? (
                <Button size="xs" variant="outline" className={cn("self-start", touch)} onClick={() => hand.setTool("scale")}>Poser l’échelle</Button>
              ) : null}
            </div>
          )}
      {hand.scaleFrozen && offer?.kind !== "own" ? <p className="text-sm text-foreground-secondary" data-testid="mesures-main-echelle-figee">
        {uiText(SAY.scaleFrozen)}</p> : null}
      {clearing ? (
        <Dialog open onOpenChange={(open) => { if (!open) setClearing(false); }}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>Retirer l’échelle posée à la main</DialogTitle>
              <DialogDescription>{uiText(SAY.clearScale)}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" className={touch} />}>Annuler</DialogClose>
              <Button variant="danger" className={touch} onClick={() => { hand.clearScale(); setClearing(false); }}>Retirer l’échelle</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {hand.tool === "scale" ? <p className="text-xs text-foreground-secondary">{uiText(hand.scaleDraft.from ? SAY.scaleSecondPoint : SAY.scaleHelp)}</p> : null}
      {pointed && mayPose ? (
        <form className="flex flex-col gap-2" onSubmit={(event) => {
          event.preventDefault();
          const value = parseTypedLength(length);
          if (value === null) {
            setError("Saisissez une longueur réelle positive.");
            return;
          }
          void hand.setScale(value, unit).then((refusal) => {
            setError(refusal);
            if (!refusal) setLength("");
          });
        }}>
          <p className="text-xs text-foreground-secondary">
            <UiText value="Cote pointée sur la page {page} : saisissez sa longueur réelle." values={{ page: hand.scaleDraft.page }} />
          </p>
          <div className="flex items-end gap-2">
            <Field className="flex-1">
              <FieldLabel htmlFor={lengthId}>Longueur réelle de la cote</FieldLabel>
              <Input id={lengthId} inputMode="decimal" autoFocus value={length} onChange={(event) => setLength(event.target.value)} />
            </Field>
            <Field className="w-20">
              <FieldLabel htmlFor={unitId}>Unité</FieldLabel>
              <NativeSelect id={unitId} value={unit} onChange={(event) => setUnit(event.target.value as "m" | "cm" | "mm")}>
                <option value="m">m</option><option value="cm">cm</option><option value="mm">mm</option>
              </NativeSelect>
            </Field>
          </div>
          {error ? <FieldDescription role="alert" className="text-danger">{uiText(error)}</FieldDescription> : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="xs" className={touch} disabled={hand.busy}>Poser l’échelle</Button>
            <Button type="button" size="xs" variant="ghost" className={touch} onClick={() => { setError(null); hand.cancelScale(); }}>Annuler</Button>
          </div>
        </form>
      ) : null}
    </section>
  );
}

function TracesSection({ hand, onRemove }: { hand: HandMeasuresContextValue; onRemove: (trace: HandTraceShown, number: number) => void }) {
  const { text: uiText } = useUiLanguage();
  const origins = useTraceOrigins();
  return (
    <section className={workspaceContent.section} aria-labelledby="mesures-main-traces">
      <h3 id="mesures-main-traces" className={workspaceContent.sectionTitle}>
        <UiText value="Tracés du poste, page {page}" values={{ page: hand.page }} />
      </h3>
      {hand.traces.length === 0 ? <p className="text-sm text-muted-foreground">{uiText(SAY.noTraces)}</p> : (
        <table className="register-table" data-register="atelier" aria-label={uiFill(uiText("Tracés du poste, page {page}"), { page: hand.page })}>
          <thead><tr><th scope="col">N°</th><th scope="col" data-figure="">Valeur</th><th scope="col">Origine</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {hand.traces.map((trace, index) => {
              const chosen = hand.selectedId === trace.id;
              return (
                <tr key={trace.id} aria-current={chosen || undefined} data-testid="mesures-main-trace">
                  <th scope="row">
                    <Button size="xs" variant="ghost" className={touch} aria-pressed={chosen}
                      aria-label={uiFill(uiText("Tracé {number} : {value}"), { number: index + 1,
                        value: trace.value ? describePlanTraceValue(trace.value) : uiText("sans valeur") })}
                      onClick={() => hand.select(chosen ? null : trace.id)}>{index + 1}</Button>
                  </th>
                  <td data-figure="" className="typo-data">{trace.value && !("refused" in trace.value) ? formatPlanTraceValue(trace.value) : "Sans échelle"}</td>
                  <td className="whitespace-normal">{origins[trace.origin]}{trace.author ? ` · ${trace.author}` : ""}
                    {trace.counted ? "" : ` · ${uiText("hors total")}`}</td>
                  <td>{hand.canEdit ? <Button size="xs" variant="outline" className={touch} disabled={hand.busy}
                    onClick={() => onRemove(trace, index + 1)} aria-label={uiFill(uiText("Retirer le tracé {number}"), { number: index + 1 })}>
                    Retirer</Button> : null}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

function TotalSection({ hand }: { hand: HandMeasuresContextValue }) {
  const { text: uiText } = useUiLanguage();
  const sum = hand.total;
  const valued = sum && !("refused" in sum) ? sum : null;
  const quantity = valued ? quantityInUnit(valued.total, hand.unit) : null;
  return (
    <section className={workspaceContent.section} aria-labelledby="mesures-main-total">
      <h3 id="mesures-main-total" className={workspaceContent.sectionTitle}>Total du poste sur ce plan</h3>
      <KeyFigure size="atelier" value={valued ? formatHandFigure(valued.total) : null} unit={valued ? HAND_MEASURE_UNIT[hand.measure] : undefined}
        note={sum && "refused" in sum ? uiText(sum.refused) : valued?.note ?? (valued ? <UiText value={valued.counted > 1 ? "{count} tracés comptés"
          : "{count} tracé compté"} values={{ count: valued.counted }} /> : null)} />
      {hand.offMeasure > 0 ? <p className="text-sm text-foreground-secondary" data-testid="mesures-main-hors-total">
        {offMeasureSentence(hand.offMeasure, hand.measure)}</p> : null}
      <Retain hand={hand} quantity={quantity} pages={hand.measuredPages} />
    </section>
  );
}

function Retain({ hand, quantity, pages }: { hand: HandMeasuresContextValue; quantity: number | null; pages: number[] }) {
  const { text: uiText } = useUiLanguage();
  const retain = hand.retain;
  const sum = hand.total && !("refused" in hand.total) ? hand.total : null;
  if (!retain || !sum) return null;
  if (hand.frozen) return null;
  if (quantity === null) return <p className="text-sm">{uiText(SAY.unitNotServed)}</p>;
  // A partial total, or one that rounds to nothing, is not retained.
  const blocked = retainBlocked(sum, quantity);
  if (blocked) return <p className="text-sm text-foreground-secondary" data-testid="mesures-main-retenir">{uiText(blocked)}</p>;
  const shown = formatHandQuantity(quantity, hand.unit);
  const entry = retain.entry;
  const agrees = entry ? entryAgrees(entry, sum.total, hand.unit) : null;
  const open = () => retain.onRetain({ quantity: formatHandFigure(quantity), unit: hand.unit,
    note: handMeasureNote({ counted: sum.counted, pages, provenances: sum.provenances, leftOut: sum.leftOut }) });
  return (
    <div className="flex flex-col gap-2" data-testid="mesures-main-retenir">
      {entry && agrees ? <p className="text-sm text-success">{uiText(SAY.entryMatches)}</p> : null}
      {entry && !agrees ? <p role="status" className="text-sm text-warning">
        {entryMismatchSentence(formatHandQuantity(entry.quantity, entry.unit), shown)}
      </p> : null}
      {retain.affaireEntry ? <p className="text-xs text-foreground-secondary">{uiText(SAY.affaireEntry)}</p> : null}
      {retain.refusal ? <p className="text-sm text-foreground-secondary">{uiText(retain.refusal)}</p>
        : entry && agrees ? null : (
          <>
            {entry ? <p className="text-xs text-foreground-secondary">{uiText(SAY.replaceEntry)}</p> : null}
            <Button size="sm" className={cn("self-start", touch)} disabled={hand.settling} onClick={open}>
              <UiText value={entry ? "Remplacer la saisie par {quantity}" : "Retenir {quantity} pour ce poste"} values={{ quantity: shown }} />
            </Button>
          </>
        )}
    </div>
  );
}
