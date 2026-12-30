"use client";

import { Fragment, memo, useState } from "react";

import { uiFill, UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { KeyFigure } from "@/components/ui/key-figure";
import { Spinner } from "@/components/ui/spinner";
import { useWorkspacePanel, WorkspacePanel, workspaceContent } from "@/components/workspace";
import {
  entryMismatchSentence,
  formatHandFigure,
  formatHandQuantity,
  HAND_MEASURE_SENTENCES as SAY,
  HAND_MEASURE_UNIT,
  offMeasureSentence,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { describePlanTraceValue, formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { exclusionSentence, flaggedSentence } from "@/lib/takeoff/shared-bands/bands";
import { cn } from "@/lib/utils";

import { useTraceOrigins } from "./HandMeasuresRemoveDialog";
import { HandMeasuresStart } from "./HandMeasuresStart";
import { HAND_MEASURES_WINDOW_ICON } from "./HandMeasuresTools";
import { cardOffersScale, HandScaleChoice, HandScaleLengthForm, missingScaleView } from "./HandScaleParts";
import { handRetainState } from "./handRetainState";
import { HAND_MEASURES_PANEL_ID, useHandMeasures, type HandMeasuresContextValue } from "./handMeasuresContext";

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
    <WorkspacePanel id={HAND_MEASURES_PANEL_ID} title={uiText("Mesures à la main")} icon={HAND_MEASURES_WINDOW_ICON} control={control} count={count}
      className={className} bodyClassName={workspaceContent.body}>
      <div data-testid="mesures-main-panneau" className="flex min-w-0 flex-col gap-4">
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
      <TracesSection page={hand.page} traces={hand.traces} selectedId={hand.selectedId} select={hand.select}
        pageView={hand.pageView} scaleOffer={hand.scaleOffer} poseScale={hand.poseScale} scaleFrozen={hand.scaleFrozen}
        canEdit={hand.canEdit} busy={hand.busy} askRemove={hand.askRemove} />
      {hand.otherPages.length ? (
        <section className={workspaceContent.section} aria-labelledby="mesures-main-autres-pages">
          <h3 id="mesures-main-autres-pages" className={workspaceContent.sectionTitle}>Autres pages de ce plan</h3>
          <ul className="flex flex-wrap gap-2">
            {hand.otherPages.map(({ page, count }) => (
              <li key={page}><Button size="xs" variant="outline" className={touch} onClick={() => hand.showPage(page)}>
                <UiText value={count > 1 ? "Page {page} - {count} tracés" : "Page {page} - {count} tracé"} values={{ page, count }} />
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
  const views = offer?.views;
  const [clearing, setClearing] = useState(false);
  const pointed = hand.scaleDraft.from && hand.scaleDraft.to;
  // A page carrying a live tracé of a sent poste keeps its hand scale: the database refuses any change of it.
  const mayPose = hand.canEdit && !hand.scaleFrozen;
  // The title block's ratio in one gesture where it may serve, a dimension pointed otherwise or instead; left to the
  // stroke card while it offers them.
  const offersScale = mayPose && offer?.kind === "none" && offer.canPose && !views && !pointed
    && !(hand.scaleEntryInCard && cardOffersScale(hand));
  return (
    <section className={workspaceContent.section} aria-labelledby="mesures-main-echelle">
      <h3 id="mesures-main-echelle" className={workspaceContent.sectionTitle}>
        <UiText value="Échelle de la page {page}" values={{ page: hand.page }} />
      </h3>
      {views?.missing.map((view) => (
        <div key={view.index} className="flex flex-wrap items-center gap-2 text-sm">
          <span>{view.title} - sans échelle</span>
          {mayPose && !pointed ? (
            <Button size="xs" variant="outline" className="min-h-11 min-w-11" disabled={hand.busy}
              aria-label={`Poser l'échelle de « ${view.title} »`} onClick={() => hand.poseScale(view)}>Poser l&apos;échelle</Button>
          ) : null}
        </div>
      ))}
      {!offer ? <p className="text-sm text-muted-foreground">Le plan n&apos;est pas encore affiché.</p>
        : offer.kind === "unknown" ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm" data-testid="mesures-main-echelle">{uiText(SAY.scaleUnknown)}</p>
            {mayPose && !pointed ? (
              <Button size="xs" variant="outline" className={cn("self-start", touch)} onClick={() => hand.setTool("scale")}>Poser l&apos;échelle</Button>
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
              {/* Beside a ratio offered, whose line says where it comes from, the reason would only say it again. */}
              <p className="text-sm" data-testid="mesures-main-echelle">{offersScale && hand.cartoucheScales.length
                ? hand.scaleBasis?.printed.cotes.length ? "Échelle à appliquer" : "Sans échelle"
                : <UiText value="Sans échelle : {reason}" values={{ reason: uiText(offer.reason) }} />}</p>
              {offersScale ? <HandScaleChoice hand={hand} point /> : null}
            </div>
          )}
      {views?.posed ? (
        <div className="flex flex-col gap-2 text-sm">
          <p>Échelle posée dans « {views.posed.title} ». {views.missing.length ? "La poser ailleurs remplacera cette cote." : null}</p>
          {mayPose && !pointed && offer?.kind !== "hand" ? <div className="flex flex-wrap gap-2">
            <Button size="xs" variant="outline" className={touch} disabled={hand.busy} onClick={() => hand.poseScale(views.posed ?? undefined)}>Reposer</Button>
            <Button size="xs" variant="ghost" className={touch} disabled={hand.busy} onClick={() => setClearing(true)}>Retirer</Button>
          </div> : null}
        </div>
      ) : null}
      {hand.scaleFrozen && (offer?.kind !== "own" || views?.missing.length || views?.posed) ? <p className="text-sm text-foreground-secondary" data-testid="mesures-main-echelle-figee">
        {uiText(SAY.scaleFrozen)}</p> : null}
      {clearing ? (
        <Dialog open onOpenChange={(open) => { if (!open) setClearing(false); }}>
          <DialogContent size="sm">
            <DialogHeader>
              <DialogTitle>Retirer l&apos;échelle posée à la main</DialogTitle>
              <DialogDescription>{uiText(SAY.clearScale)}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose render={<Button variant="outline" className={touch} />}>Annuler</DialogClose>
              <Button variant="danger" className={touch} onClick={() => { hand.clearScale(); setClearing(false); }}>Retirer l&apos;échelle</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {hand.tool === "scale" ? <p className="text-xs text-foreground-secondary">{uiText(hand.scaleDraft.from ? SAY.scaleSecondPoint : SAY.scaleHelp)}</p> : null}
      {/* Typed in the stroke card, where the member works, when one is shown; here otherwise. */}
      {pointed && mayPose ? (hand.scaleEntryInCard
        ? <p className="text-xs text-foreground-secondary" data-testid="mesures-main-cote-ailleurs">{uiText("Saisissez sa longueur réelle dans la barre de l'outil.")}</p>
        : <HandScaleLengthForm hand={hand} />) : null}
    </section>
  );
}

// A point laid changes the stroke's controls, not the table of saved measures.
const TracesSection = memo(function TracesSection(hand: Pick<HandMeasuresContextValue,
  "page" | "traces" | "selectedId" | "select" | "canEdit" | "busy" | "askRemove" | "pageView" | "scaleOffer" | "poseScale" | "scaleFrozen">) {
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
              const refused = trace.value && "refused" in trace.value ? trace.value.refused : null;
              const views = hand.scaleOffer?.views;
              const view = missingScaleView(hand, trace);
              const mayPose = hand.canEdit && !hand.scaleFrozen && (view || (!views && hand.scaleOffer?.kind === "none" && hand.scaleOffer.canPose));
              return (
                <Fragment key={trace.id}>
                <tr aria-current={chosen || undefined} data-testid="mesures-main-trace">
                  <th scope="row">
                    <Button size="xs" variant="ghost" className={touch} aria-pressed={chosen}
                      aria-label={uiFill(uiText("Tracé {number} : {value}"), { number: index + 1,
                        value: trace.value ? describePlanTraceValue(trace.value) : uiText("sans valeur") })}
                      onClick={() => hand.select(chosen ? null : trace.id)}>{index + 1}</Button>
                  </th>
                  <td data-figure="" className="typo-data">{trace.value && !("refused" in trace.value) ? formatPlanTraceValue(trace.value) : "Sans échelle"}</td>
                  <td className="whitespace-normal">{origins[trace.origin]}{trace.author ? ` - ${trace.author}` : ""}
                    {trace.counted ? "" : ` - ${uiText("hors total")}`}</td>
                  <td>{hand.canEdit ? <Button size="xs" variant="outline" className={touch} disabled={hand.busy}
                    onClick={() => hand.askRemove(trace.id)} aria-label={uiFill(uiText("Retirer le tracé {number}"), { number: index + 1 })}>
                    Retirer</Button> : null}</td>
                </tr>
                {refused && (views || mayPose) ? (
                  <tr><td colSpan={4} className="whitespace-normal">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      {view ? <span>« {view.title} » est sans échelle.</span> : views ? <span>{refused}</span> : null}
                      {mayPose ? (
                        <Button size="xs" variant="outline" className="min-h-11 min-w-11" disabled={hand.busy}
                          aria-label={`Poser l'échelle du tracé ${index + 1}${view ? ` dans « ${view.title} »` : ""}`}
                          onClick={() => hand.poseScale(view)}>Poser l&apos;échelle</Button>
                      ) : null}
                    </div>
                  </td></tr>
                ) : null}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
});

function TotalSection({ hand }: { hand: HandMeasuresContextValue }) {
  const { text: uiText } = useUiLanguage();
  const sum = hand.total;
  const valued = sum && !("refused" in sum) ? sum : null;
  return (
    <section className={workspaceContent.section} aria-labelledby="mesures-main-total">
      <h3 id="mesures-main-total" className={workspaceContent.sectionTitle}>Total du poste sur ce plan</h3>
      <KeyFigure size="atelier" value={valued ? formatHandFigure(valued.total) : null} unit={valued ? HAND_MEASURE_UNIT[hand.measure] : undefined}
        note={sum && "refused" in sum ? uiText(sum.refused) : valued?.note ?? (valued ? <UiText value={valued.counted > 1 ? "{count} tracés comptés"
          : "{count} tracé compté"} values={{ count: valued.counted }} /> : null)} />
      <BandExclusion hand={hand} />
      {hand.offMeasure > 0 ? <p className="text-sm text-foreground-secondary" data-testid="mesures-main-hors-total">
        {offMeasureSentence(hand.offMeasure, hand.measure)}</p> : null}
      <Retain hand={hand} />
    </section>
  );
}

/** What the shared bands of the plan's sheets left out of the total, and the surfaces they could not cut. */
function BandExclusion({ hand }: { hand: HandMeasuresContextValue }) {
  const excluded = hand.excluded;
  if (!excluded) return null;
  return (
    <>
      {excluded.excluded > 0 ? <p className="text-sm text-warning" data-testid="mesures-main-bande-exclue">{exclusionSentence(excluded)}.</p> : null}
      {/* Said once: where « Retenir » is offered, its refusal already says it. */}
      {excluded.flagged > 0 && handRetainState(hand).kind !== "blocked" ? <p className="text-sm text-foreground-secondary" data-testid="mesures-main-bande-signalee">
        {flaggedSentence(excluded.flagged)}</p> : null}
    </>
  );
}

function Retain({ hand }: { hand: HandMeasuresContextValue }) {
  const { text: uiText } = useUiLanguage();
  const state = handRetainState(hand);
  if (state.kind === "none") return null;
  if (state.kind === "unit") return <p className="text-sm">{uiText(state.sentence)}</p>;
  if (state.kind === "blocked") return <p className="text-sm text-foreground-secondary" data-testid="mesures-main-retenir">{uiText(state.sentence)}</p>;
  const { entry, agrees, shown } = state;
  return (
    <div className="flex flex-col gap-2" data-testid="mesures-main-retenir">
      {entry && agrees ? <p className="text-sm text-success">{uiText(SAY.entryMatches)}</p> : null}
      {entry && !agrees ? <p role="status" className="text-sm text-warning">
        {entryMismatchSentence(formatHandQuantity(entry.quantity, entry.unit), shown)}
      </p> : null}
      {state.affaireEntry ? <p className="text-xs text-foreground-secondary">{uiText(SAY.affaireEntry)}</p> : null}
      {state.refusal ? <p className="text-sm text-foreground-secondary">{uiText(state.refusal)}</p>
        : entry && agrees ? null : (
          <>
            {entry ? <p className="text-xs text-foreground-secondary">{uiText(SAY.replaceEntry)}</p> : null}
            <Button size="sm" className={cn("self-start", touch)} disabled={state.settling} onClick={state.open}>
              <UiText value={entry ? "Remplacer la saisie par {quantity}" : "Retenir {quantity} pour ce poste"} values={{ quantity: shown }} />
            </Button>
          </>
        )}
    </div>
  );
}
