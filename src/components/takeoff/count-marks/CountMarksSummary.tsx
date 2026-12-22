"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import type { CountMarksContextValue } from "@/components/takeoff/count-marks/CountMarksScope";
import { useCountMarksWaiting } from "@/components/takeoff/count-marks/CountMarksTools";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { CountZoneReviewButton } from "@/components/takeoff/count-marks/CountZoneReview";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { StackedBar } from "@/components/ui/stacked-bar";
import { takeoffCountMarkSummaryLabel, type TakeoffCountMarkSummary } from "@/lib/takeoff/count-marks";
import { formatItemQuantity } from "@/lib/takeoff/item-table-labels";
import { isTakeoffCountUnit, toUnitToken } from "@/lib/takeoff/units";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

/**
 * The head of « Repères du poste », as the « Poste sélectionné » fiche reads: what the marks give, said once. With no
 * mark at all, what a mark is for on this poste (counted in pieces, or only located). Otherwise one figure, the marks
 * retained as saved, beside the state of the count (« 12 à relire », « Vérifié »…), the pages verified, and once the count
 * is verified or only read, the quantity that goes to the estimate. A gesture not saved yet changes none of it: the
 * save bar says what it would leave.
 */

/** What the reading measured for this poste on this plan, when the detail knows it. */
export type CountMarksMeasure = { quantity: number; unit: string | null };

/** The marks to look at again: proposed, to attribute, of a newer reading. */
export const marksToReview = (summary: Pick<TakeoffCountMarkSummary, "proposed" | "toAttribute" | "pending">) =>
  summary.proposed + summary.toAttribute + summary.pending;

/** Whether the poste has no mark at all yet: the empty fiche, no figure, no list. */
export function noMarkYet(marks: CountMarksContextValue) {
  const summary = marks.summary;
  return Boolean(summary && summary.state === "none" && summary.pending === 0 && !marks.draft?.entries.length
    && !marks.shown.length);
}

/** A measure in the unit the marks count: the same unit token, or two units of pieces (« u » and « U »). */
function sameCountUnit(measure: CountMarksMeasure, summary: TakeoffCountMarkSummary) {
  if (!summary.counted || !(measure.quantity >= 0)) return false;
  if (measure.unit === null || summary.unit === null) return measure.unit === summary.unit;
  return toUnitToken(measure.unit) === toUnitToken(summary.unit) || (isTakeoffCountUnit(measure.unit) && isTakeoffCountUnit(summary.unit));
}

/** The reading's measure beside the marks, said only when it differs from what the marks hold. */
function measureNote(measure: CountMarksMeasure | null, summary: TakeoffCountMarkSummary, empty: boolean) {
  if (!measure || !sameCountUnit(measure, summary)) return null;
  const measured = formatItemQuantity(measure.quantity, summary.unit ?? measure.unit);
  if (empty) return `L’analyse a mesuré ${measured} sur ce plan sans poser de repère.`;
  const review = marksToReview(summary);
  const held = summary.retained + review;
  if (held === measure.quantity) return null;
  const words = summary.retained === 0 ? plural(held, "repère proposé", "repères proposés")
    : review === 0 ? plural(held, "repère retenu", "repères retenus")
      : plural(held, "repère retenu ou à relire", "repères retenus ou à relire");
  const gap = formatItemQuantity(Math.abs(held - measure.quantity), null);
  return `L’analyse a mesuré ${measured} : ${words}, c’est ${gap} de ${held > measure.quantity ? "plus" : "moins"}.`;
}

/** The unit the poste is measured in, for the sentence of a poste whose marks only locate objects. */
const unitWords = (unit: string | null) => unit?.trim() ? unit.trim() : "une autre unité";

export function CountMarksSummary({ marks, sent, symbolReview, confirmationHref, measured, tools = null, after = null }: {
  marks: CountMarksContextValue;
  sent: boolean;
  symbolReview: boolean;
  confirmationHref: string | null;
  measured: CountMarksMeasure | null;
  /** With no mark at all, the action comes first: the tools right under « Aucun repère », before the sentence. */
  tools?: ReactNode;
  /** With no mark at all, what follows the sentence (« Page n vérifiée »). */
  after?: ReactNode;
}) {
  const symbolSearch = useCountSymbolSearch();
  const waiting = useCountMarksWaiting();
  const summary = marks.summary;
  if (!summary) return null;
  const historicalCount = Boolean(symbolSearch?.historicalCounts.includes(marks.answer?.answerId ?? ""));
  const unconfirmed = Boolean(symbolSearch?.checkingScope && !historicalCount
    && (summary.quantity !== null || summary.state === "no_mark_retained"));

  if (noMarkYet(marks)) {
    const note = measureNote(measured, summary, true);
    return (
      <div className="flex flex-col border-b border-border" data-testid="reperes-decompte">
        <p className="px-4 pt-2 text-sm font-semibold text-foreground" data-testid="reperes-etat">Aucun repère</p>
        {tools}
        <div className="flex flex-col gap-1 px-4 py-2">
          <p className="text-sm text-muted-foreground">
            {summary.counted ? "Posez un repère sur chaque objet : leur nombre devient une quantité que vous pouvez vérifier."
              : `Ce poste se mesure en ${unitWords(summary.unit)} : un repère le situe sur le plan sans changer sa quantité.`}
          </p>
          {note ? <p className="text-sm text-foreground-secondary" data-testid="reperes-mesure">{note}</p> : null}
        </div>
        {after}
      </div>
    );
  }

  const review = marksToReview(summary);
  const settled = summary.state === "verified" || summary.state === "no_mark_retained";
  const eyebrow = unconfirmed ? "Périmètre du comptage à confirmer"
    : historicalCount ? (summary.state === "verified" ? "Repères vérifiés sur l’ancien périmètre" : "Quantité de l’ancien périmètre")
      : settled && review === 0 ? takeoffCountMarkSummaryLabel(summary) : "Retenus sur ce plan";
  const pagesLeft = summary.scopePages - summary.verifiedPages;
  const chip: { label: ReactNode; tone: "warning" | "success" | "neutral" } | null = review > 0
    ? { label: <><span data-testid="reperes-proposes">{review}</span> à relire</>, tone: "warning" }
    : unconfirmed ? { label: "À confirmer", tone: "warning" }
      : summary.state === "to_verify_again" ? { label: "À vérifier à nouveau", tone: "warning" }
        : settled ? { label: "Vérifié", tone: "success" }
          : summary.state === "to_check" && pagesLeft > 0
            ? { label: plural(pagesLeft, "page à vérifier", "pages à vérifier"), tone: "warning" } : null;
  const unit = summary.counted && summary.unit ? summary.unit : summary.retained > 1 ? "repères" : "repère";
  const detailed = settled || !marks.canEdit;
  const quantity = unconfirmed || summary.quantity === null ? "—" : formatItemQuantity(summary.quantity, summary.unit);
  const note = measureNote(measured, summary, false);
  const preview = Boolean(marks.draft?.entries.length);
  const sentence = unconfirmed ? "Relisez les repères pour confirmer les feuilles et les révisions retenues."
    : historicalCount ? "La recherche sur les feuilles retenues donne le comptage du périmètre actuel."
      : summary.counted && sent ? "Les repères corrigés changent le comptage du plan. Confirmez la correction pour modifier ce devis."
        : summary.counted && summary.quantity !== null ? "Le comptage vérifié peut être retenu pour le devis à l’acceptation du poste sur ce plan."
          : null;
  const confirm = confirmationHref && symbolReview && marks.canEdit && summary.quantity !== null && !preview && !unconfirmed
    && !historicalCount;
  return (
    <div className="flex flex-col gap-2 border-b border-border px-4 py-2" data-testid="reperes-decompte">
      <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-2 gap-y-1">
        <div className="min-w-0" data-testid="reperes-retenus">
          <KeyFigure size="atelier" label={eyebrow} value={String(summary.retained)} unit={unit} />
        </div>
        {chip ? (
          <Badge variant={chip.tone} className="mb-1" data-testid="reperes-etat">{chip.label}</Badge>
        ) : <span className="sr-only" data-testid="reperes-etat">{takeoffCountMarkSummaryLabel(summary)}</span>}
      </div>
      {summary.retained + review + summary.removed > 0 ? (
        <span aria-hidden="true">
          <StackedBar label="Répartition des repères" segments={[
            { value: summary.retained, tone: "success", label: "Retenus" },
            { value: review, tone: "warning", label: "À relire" },
            { value: summary.removed, tone: "soft", label: "Retirés" },
          ]} />
        </span>
      ) : null}
      {/* What waits, right under its count, in view as soon as the window opens; the one ink button while nothing else asks
          for it (a mark selected, gestures to save). */}
      {waiting ? null : <CountZoneReviewButton primary={!marks.activeId && !preview} />}
      {detailed ? (
        <DefinitionList className="text-xs" items={[
          { term: "Pages vérifiées", value: `${summary.verifiedPages} sur ${summary.scopePages}` },
          { term: "Retenus", value: summary.retained },
          { term: "Retirés", value: summary.removed },
          { term: historicalCount ? "Quantité de l’ancien périmètre" : "Quantité comptée",
            value: <span data-testid="reperes-quantite">{quantity}</span> },
        ]} />
      ) : summary.scopePages > 0 ? (
        <p className="text-xs text-muted-foreground" data-testid="reperes-pages">
          Pages vérifiées {summary.verifiedPages} sur {summary.scopePages}
        </p>
      ) : null}
      {note ? <p className="text-xs text-foreground-secondary" data-testid="reperes-mesure">{note}</p> : null}
      {confirm ? (
        <Link href={confirmationHref} className={cn(buttonVariants({ size: "sm", variant: "outline" }), "w-fit")}>
          Confirmer le comptage du poste sur ce plan
        </Link>
      ) : sentence ? <p className="text-xs text-muted-foreground">{sentence}</p> : null}
    </div>
  );
}
