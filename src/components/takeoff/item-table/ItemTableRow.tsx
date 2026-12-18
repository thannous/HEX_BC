"use client";

import { VerticalPosteStatus } from "../VerticalPosteStatus";
import type { VerticalStatus } from "@/lib/takeoff/vertical-status";
import Link from "next/link";
import { Fragment, type ReactNode } from "react";
import { ChevronDown, CircleHelp } from "lucide-react";

import { RevisionQuantities } from "@/components/takeoff/contribution-revision/RevisionQuantities";
import type { useContributionRevisions } from "@/components/takeoff/contribution-revision/useContributionRevisions";
import { prepareItemDetailScreen } from "@/components/takeoff/item-detail/ItemDetailScreenEntry";
import { rememberItemDetailOpener } from "@/components/takeoff/item-detail/ItemDetailOpenerFocus";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverDescription, PopoverTrigger } from "@/components/ui/popover";
import { atelierProofHref, atelierProofs } from "@/lib/takeoff/atelier-proof";
import { canChooseEntryScope } from "@/lib/takeoff/item-entry-choice";
import { itemTableLineDetailHref } from "@/lib/takeoff/item-detail-address";
import {
  describeItemGap,
  describeItemGapPercent,
  describeItemReference,
  hasItemGapToExamine,
  ITEM_COMPARISON_LABELS,
  ITEM_VERTICAL_PART_SUFFIX,
  itemComparison,
  itemProofPage,
} from "@/lib/takeoff/item-comparison";
import type { ItemListOrigin } from "@/lib/takeoff/item-comparison";
import type { ItemTableResponse, ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { formatItemQuantity, isHandMeasureLine, itemLineReasonLabel, itemReasonBlocks } from "@/lib/takeoff/item-table-labels";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import type { UnlistedFind } from "@/lib/takeoff/unlisted-finds";

import { StateSign } from "@/components/ui/state-sign";

import { CellDisclosure } from "./CellDisclosure";
import { writtenQuantityChecks } from "@/lib/takeoff/written-quantity-comparison";
import { compareItemViews } from "@/lib/takeoff/drawing-comparison";
import { ItemDecisionLabel, ItemStateLabel, ItemToVerifyLabel } from "./item-signs";
import { ItemUncertainReadings } from "./ItemUncertainReadings";
import { FindSource } from "./UnlistedFinds";

export function parseDecimal(text: string) {
  const value = Number(text.trim().replace(/\s/g, "").replace(",", "."));
  return text.trim() && Number.isFinite(value) && value > 0 ? value : null;
}

/** The reasons of a line, each once, with whether it blocks the bulk acceptance. */
export function itemLineReasons(line: ItemTableResponseLine) {
  return [...new Map(line.reasons.map((reason) => [itemLineReasonLabel(reason, line), itemReasonBlocks(reason)]))];
}

/**
 * The DPGF's two columns (« Prévu à la DPGF », « Écart ») follow what the list holds, never where it comes from nor the
 * page shown: they show when one line of the whole list carries a DPGF quantity (the server's `hasDpgfReference`), so a
 * gabarit's list compares the lines that carry one, and a page turned, filtered or scoped keeps the columns of its list.
 * A list with no DPGF quantity anywhere keeps no column of dashes, unless the person filters on the gap to the DPGF. A
 * DPGF's own list keeps them even then: each line says what the DPGF holds for it (« Quantité DPGF non renseignée »,
 * « Poste absent de la DPGF »). A read that does not say (a server from before) keeps them, as before they could fold.
 */
export function itemTableShowsDpgf(list: Pick<ItemTableResponse, "hasDpgfReference" | "listOrigin"> | undefined,
  gapFiltered: boolean) {
  return gapFiltered || list?.hasDpgfReference !== false || list.listOrigin === "dpgf";
}

function QuantityColumnHelp({ label, description }: { label: string; description: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {label}
      <Popover openOnHover delay={200}>
        <PopoverTrigger aria-label={`Définition de « ${label} »`}
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-tag text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:size-11">
          <CircleHelp className="size-3.5" aria-hidden="true" />
        </PopoverTrigger>
        <PopoverContent aria-label={label} className="max-w-[calc(100vw-2rem)] border border-border p-4 whitespace-normal normal-case tracking-normal">
          <PopoverDescription>{description}</PopoverDescription>
        </PopoverContent>
      </Popover>
    </span>
  );
}

export function ItemTableHead({ canReview, showDpgf, allOnPage, onSelectPage }: {
  canReview: boolean;
  showDpgf: boolean;
  allOnPage: boolean;
  onSelectPage: (checked: boolean) => void;
}) {
  return (
    <thead>
      <tr>
        {canReview ? (
          <th scope="col" data-sticky="start" className="takeoff-item-check">
            <input type="checkbox" aria-label="Sélectionner les postes de la page" checked={allOnPage}
              onChange={(event) => onSelectPage(event.target.checked)} />
          </th>
        ) : null}
        <th scope="col" data-sticky="start" className="takeoff-item-label">Poste</th>
        {/* « Famille » and « Motifs » are said elsewhere (the filters, the line's detail): they fold first when the label
            would be cut (takeoff-item-table.css). */}
        <th scope="col" data-fold="2">Famille</th>
        <th scope="col">État</th>
        <th scope="col" data-figure>Plans</th>
        <th scope="col" data-figure className="takeoff-item-quantity">
          <QuantityColumnHelp label={ITEM_COMPARISON_LABELS.measured}
            description="Quantité relevée sur les plans par l’analyse, avant revue, avec la page de sa preuve. La DPGF n’intervient pas dans cette mesure." />
        </th>
        {showDpgf ? (
          <>
            <th scope="col" data-figure className="takeoff-item-quantity">
              <QuantityColumnHelp label={ITEM_COMPARISON_LABELS.reference}
                description="Quantité prévue par la DPGF pour ce poste. Elle sert après la mesure, pour comparer." />
            </th>
            <th scope="col" data-figure className="takeoff-item-quantity">
              <QuantityColumnHelp label={ITEM_COMPARISON_LABELS.gap}
                description="Mesuré sur plan moins prévu à la DPGF, pour le même poste, dans la même unité, une fois tous ses plans lus. Il ne change pas avec votre décision." />
            </th>
          </>
        ) : null}
        <th scope="col" data-figure className="takeoff-item-quantity">
          <QuantityColumnHelp label={ITEM_COMPARISON_LABELS.retained}
            description="Quantité prise en compte après revue : une mesure acceptée, un comptage vérifié ou une saisie manuelle. Les quantités déjà envoyées au devis s’affichent en dessous, par version." />
        </th>
        {/* The value and its unit are typed apart, each a cell, under one heading. */}
        {canReview ? (
          <th scope="colgroup" colSpan={2}>
            <QuantityColumnHelp label="Saisie"
              description="Quantité et unité à renseigner manuellement. Une fois la saisie prise en compte, la quantité apparaît dans « Retenu »." />
          </th>
        ) : null}
        <th scope="col" data-fold="1">Motifs</th>
        <th scope="col">Décision</th>
        <th scope="col" data-sticky="end"><span className="sr-only">Détail</span></th>
      </tr>
    </thead>
  );
}

/**
 * Which columns the table carries, so its stylesheet knows below which width its folding columns leave the label too
 * narrow: the review adds the tick and the entry, the DPGF its two figures.
 */
export function itemTableFoldProfile(canReview: boolean, showDpgf: boolean) {
  return `${canReview ? "review" : "read"}${showDpgf ? "-dpgf" : ""}`;
}

/** How many cells a line spans, for the rows that stand for a whole line (its detail, its unknown state). */
export function itemTableColumns(canReview: boolean, showDpgf: boolean) {
  return 9 + (canReview ? 3 : 0) + (showDpgf ? 2 : 0);
}

type Revisions = ReturnType<typeof useContributionRevisions>;

/**
 * One item on a line of 44px: its label on up to two lines, every other word of the row on one, the full text of what is
 * cut in the line's detail. An opened disclosure, the quantities already sent per version and, once « Motifs » has
 * folded, the blocking reason said under the label add height.
 */
export function ItemTableRow({ line, verticalStatuses, verticalStatusError, projectId, viewerKey, query, planKey, listOrigin, canReview, showDpgf, selected, focused,
  open, draft, revisions, sourceFind, onSelect, onToggle, onDraft, onMeasureFind }: {
  line: ItemTableResponseLine;
  verticalStatuses?: VerticalStatus[];
  verticalStatusError?: boolean;
  projectId: string;
  viewerKey: string;
  query: URLSearchParams;
  planKey: string | null;
  listOrigin: ItemListOrigin | null | undefined;
  canReview: boolean;
  showDpgf: boolean;
  selected: boolean;
  focused: boolean;
  open: boolean;
  draft: { quantity: string; unit: string } | undefined;
  revisions: Pick<Revisions, "data" | "error">;
  sourceFind: UnlistedFind | undefined;
  onSelect: (checked: boolean) => void;
  onToggle: () => void;
  onDraft: (change: { quantity?: string; unit?: string }) => void;
  onMeasureFind: (planKey: string, planName: string, items: string[]) => void;
}) {
  const detailHref = itemTableLineDetailHref(projectId, line, query);
  const proofs = atelierProofs(line, planKey ?? undefined);
  const proof = proofs.find(({ hasVectorReference }) => hasVectorReference) ?? proofs[0];
  // « Voir page N »: the page the detail opens too (itemProofPage), never on an answer set aside.
  const shownPage = itemProofPage(line.readings.filter((reading) => !planKey || reading.planKey === planKey));
  const counted = shownPage && !shownPage.observation ? shownPage.reading : null;
  const shownProof = shownPage?.observation ? { reading: shownPage.reading, observation: shownPage.observation } : null;
  const proofPage = shownPage?.page ?? null;
  const comparison = itemComparison(line, { listOrigin, wholeAffaire: !planKey });
  const reference = describeItemReference(comparison.reference);
  const proofHref = counted?.answer ? takeoffItemDetailHref({ projectId, itemId: line.itemId, planKey: counted.planKey,
    jobId: counted.answer.jobId, answerId: counted.answer.answerId, page: shownPage!.page, from: query })
    : proof ? atelierProofHref(projectId, proof, query.toString()) : detailHref;
  const pageHref = shownProof?.reading.answer ? atelierProofHref(projectId, { itemId: line.itemId,
    answerId: shownProof.reading.answer.answerId, page: shownProof.observation.page,
    hasVectorReference: Boolean(shownProof.observation.vectorItemId) }, query.toString()) : proofHref;
  const entryOpen = canReview && canChooseEntryScope(line);
  const typedQuantity = draft?.quantity ?? "";
  const typedUnit = draft?.unit ?? "";
  const quantityUnreadable = typedQuantity.trim() !== "" && parseDecimal(typedQuantity) === null;
  // The item's expected unit is the entry's unit unless another is typed: a cell without either is missing.
  const unitMissing = typedQuantity.trim() !== "" && !typedUnit.trim() && !line.expectedUnit;
  const crossCheck = compareItemViews(line.readings);
  const written = writtenQuantityChecks(line);
  const priority = written.find(check => check.gap?.quantity) ?? written.find(check => !check.gap || check.caution) ?? written[0];
  const reasons = itemLineReasons(line);
  const reasonText = reasons.map(([text]) => text).join(" · ");
  const blocking = reasons.find(([, blocks]) => blocks)?.[0];
  // Without the « Unité » column the unit reads in the quantities; a line that shows none says it after its family.
  const unitShown = comparison.measured.kind === "value" || line.retained !== null;
  const remember = (href: string, from?: "label") => () => {
    rememberItemDetailOpener(projectId, viewerKey, query, line.itemId, from);
    // Start the chosen screen alongside its server read, only on navigation.
    // The destination owns loading errors and the user's retry.
    const screen = new URL(href, document.baseURI).searchParams.get("revue") === "affaire"
      ? import("@/components/takeoff/AffaireQuantityReview")
      : prepareItemDetailScreen();
    void screen.catch(() => undefined);
  };
  const sent: ReactNode[] = line.readings.filter((reading) => reading.sent && reading.answer).flatMap((reading) =>
    revisions.data?.[reading.answer!.jobId]?.flatMap((version) => {
      const item = version.items.find((entry) => entry.item_id === line.itemId);
      return item ? [<RevisionQuantities key={`${reading.answer!.jobId}/${version.version_id}`} item={item} version={version.version_number} />] : [];
    }) ?? []);

  return (
    <tr id={`poste-ligne-${line.itemId}`} data-testid={`poste-${line.itemId}`} aria-current={focused ? "true" : undefined}
      data-selected={selected ? "" : undefined}>
      {canReview ? (
        <td data-sticky="start" className="takeoff-item-check">
          <input type="checkbox" aria-label={`Sélectionner le poste « ${line.label} »`} checked={selected}
            onChange={(event) => onSelect(event.target.checked)} />
        </td>
      ) : null}
      {/* Named by the designation alone: a screen reader says the row's header with each of its cells, never the badge,
          the source or the blocking reason that also sit here (those are read in the cell itself). */}
      <th scope="row" data-sticky="start" className="takeoff-item-label" aria-labelledby={`poste-libelle-${line.itemId}`}>
        {/* A wrapping line: the label grows to its own width only, so what follows it stays beside it; what opens or
            unfolds under it takes a line of its own (CellDisclosure). */}
        <span className="flex min-w-0 flex-wrap items-center gap-x-1">
          <Link href={proofHref} prefetch={false} data-poste-label-link="" title={line.label} onNavigate={remember(proofHref, "label")}
            className="min-w-0 max-w-fit grow basis-0 font-medium text-primary underline underline-offset-2">
            {/* Two lines tell long designations apart; the line's detail says it whole. */}
            <span id={`poste-libelle-${line.itemId}`} className="line-clamp-2 whitespace-normal [overflow-wrap:anywhere]">{line.label}</span>
          </Link>
          {/* Shown only once « Famille » has folded, so a missing unit is never hidden with it. */}
          {line.expectedUnit === null ? <Badge variant="warning" size="sm" className="shrink-0" data-unfold="2">Unité à préciser</Badge> : null}
          {priority && <Link href={proofHref} prefetch={false} onNavigate={remember(proofHref, "label")}
            className="basis-full whitespace-normal text-xs font-medium text-primary underline underline-offset-2">
            Écrit / plan · {priority.label}{priority.caution && priority.gap ? " · à vérifier" : ""}{written.length > 1 ? " · " + written.length + " contrôles" : ""}
          </Link>}
          {crossCheck ? (
            <CellDisclosure summary={crossCheck.differences.length ? "Écart possible entre vues" : "Vues complémentaires"}>
              {crossCheck.differences.length ? <strong>{crossCheck.differences.join(" · ")}</strong> : null}
              {crossCheck.evidence.map((text, index) => <p key={index}>{text}</p>)}
              <p>Lectures initiales. Vérifiez le périmètre et les repères avant de retenir une quantité. Ne cumulez pas les vues du même ouvrage.</p>
            </CellDisclosure>
          ) : null}
          {sourceFind ? (
            <CellDisclosure summary="Vu sur le plan">
              <FindSource find={sourceFind} />
              {canReview ? (
                <Button size="sm" variant="outline" className="mt-2"
                  onClick={() => onMeasureFind(sourceFind.planKey, sourceFind.planName, [line.itemId])}>
                  Mesurer ce poste sur le plan
                </Button>
              ) : null}
            </CellDisclosure>
          ) : null}
          {/* Shown only once « Motifs » has folded: a blocked line still says why, and how many reasons more it has. */}
          {blocking ? (
            <span data-unfold="1" className="basis-full items-start gap-1 whitespace-normal font-sans text-xs text-warning">
              <StateSign kind="blocking" />
              <span className="font-medium">
                {blocking}
                {reasons.length > 1 ? <span className="font-normal text-muted-foreground">
                  {` · ${reasons.length - 1} autre${reasons.length > 2 ? "s" : ""} motif${reasons.length > 2 ? "s" : ""}`}
                </span> : null}
              </span>
            </span>
          ) : null}
        </span>
      </th>
      <td className="text-muted-foreground" data-fold="2">
        {/* The item's own section; its whole path (the filter's family) on hover. */}
        <span className="inline-flex max-w-[7rem] items-center gap-1">
          <span className="truncate" title={line.family ?? undefined}>{line.sectionPath.at(-1)}</span>
          {line.expectedUnit === null ? (
            <Badge variant="warning" size="sm">Unité à préciser</Badge>
          ) : !unitShown ? <span className="shrink-0">· {line.expectedUnit}</span> : null}
        </span>
      </td>
      <td>
        <span className="flex flex-wrap items-center gap-x-2">
          <ItemUncertainReadings line={line} projectId={projectId} planKey={planKey} query={query} canReview={canReview}
            lead={<ItemStateLabel state={line.state} hand={isHandMeasureLine(line)} />} />
        </span>
      </td>
      <td data-figure>{line.coverage.expected > 0 ? `${line.coverage.answered}/${line.coverage.expected}` : null}</td>
      <td data-figure>
        {comparison.measured.kind === "value" ? (
          <>{formatItemQuantity(comparison.measured.quantity, comparison.measured.unit)}
            {comparison.measured.partial ? <span className="text-muted-foreground"> partiel</span> : null}
            {proofPage !== null ? (
              <Link href={pageHref} prefetch={false} className="ml-2 font-sans text-xs text-primary underline underline-offset-2"
                aria-label={`Voir page ${proofPage} : « ${line.label} »`} onNavigate={remember(pageHref, "label")}>
                Voir page {proofPage}
              </Link>
            ) : null}</>
        ) : comparison.measured.kind === "to_verify" ? (
          <ItemToVerifyLabel>{ITEM_COMPARISON_LABELS.toVerify}</ItemToVerifyLabel>
        ) : line.state === "not_found" ? "—" : null}
      </td>
      {showDpgf ? (
        <>
          <td data-figure>
            {comparison.reference.kind === "value" ? (
              <>{comparison.reference.dpgfReference
                ? <span className="text-muted-foreground">{comparison.reference.dpgfReference} · </span> : null}
                {reference}</>
            ) : reference ? <span className="font-sans text-muted-foreground">{reference}</span> : null}
          </td>
          <td data-figure>
            {/* The reading's gap, said neutrally: what alerts is the quantity to retain, in the reasons. */}
            {comparison.gap ? (
              <>
                {describeItemGap(comparison.gap)}
                {describeItemGapPercent(comparison.gap)
                  ? <span className="text-muted-foreground"> · {describeItemGapPercent(comparison.gap)}</span> : null}
              </>
            ) : comparison.reference.kind === "value" ? "—" : null}
            {hasItemGapToExamine(line, comparison) ? (
              <Link href={detailHref} prefetch={false} className="ml-2 font-sans text-xs text-primary underline underline-offset-2"
                aria-label={`${ITEM_COMPARISON_LABELS.examine} de « ${line.label} »`} onNavigate={remember(detailHref)}>
                {ITEM_COMPARISON_LABELS.examine}
              </Link>
            ) : null}
          </td>
        </>
      ) : null}
      <td data-figure>
        {line.verticalPart && <VerticalPosteStatus projectId={projectId} rows={verticalStatuses} active={line.verticalPart.active} error={verticalStatusError} />}
        {line.retained ? (
          <>{formatItemQuantity(line.retained.quantity, line.retained.unit)}
            {line.retained.source !== "measured" || line.retained.partial || line.verticalPart?.status === "counted" ? (
              <span className="text-muted-foreground">
                {line.verticalPart?.status === "counted" ? <>{line.retained.partial ? " partiel" : ""}
                    <span className="block whitespace-normal font-sans">{` ${ITEM_VERTICAL_PART_SUFFIX}`}</span></>
                  : <>{line.retained.source === "entered" ? " saisi" : line.retained.source === "verified_count" ? " comptage vérifié" : line.retained.source === "mixed"
                    ? (line.readings.some(({ quantityDecision, decision }) => quantityDecision?.source === "verified_count" && decision?.kind === "accepted")
                      ? " dont comptage vérifié" : " mesuré et saisi") : ""}
                  {line.retained.partial ? " partiel" : ""}</>}
              </span>
            ) : null}</>
        ) : line.decision === "pending" ? <span className="font-sans">{ITEM_COMPARISON_LABELS.toDecide}</span> : null}
        {/* The quantities already sent, per version: the one place a row grows, so a correction is never folded away. */}
        {sent.length ? <div className="whitespace-normal font-sans">{sent}</div> : null}
        {revisions.error && line.readings.some((reading) => reading.sent) && <span className="font-sans">Impossible de lire les apports du devis.</span>}
      </td>
      {canReview ? (
        <td>
          {entryOpen ? (
            <Input size="sm" inputMode="decimal" className="w-16 pointer-coarse:h-11" aria-label={`Quantité saisie pour « ${line.label} »`}
              aria-invalid={quantityUnreadable || undefined}
              value={typedQuantity} onChange={(event) => onDraft({ quantity: event.target.value })} />
          ) : null}
        </td>
      ) : null}
      {canReview ? (
        <td className={unitMissing ? "bg-warning-light" : undefined}>
          {entryOpen ? (
            <Input size="sm" className="w-12 pointer-coarse:h-11" aria-label={`Unité saisie pour « ${line.label} »`}
              required={unitMissing || undefined} value={typedUnit} placeholder={line.expectedUnit ?? undefined} maxLength={16}
              onChange={(event) => onDraft({ unit: event.target.value })} />
          ) : null}
        </td>
      ) : null}
      <td data-fold="1">
        {/* One line: the full list in `title` and in the line's detail, which the row's chevron opens when this folds. */}
        <span className="block max-w-[8rem] truncate" title={reasonText || undefined}>
          {reasons.map(([text, blocks], index) => (
            <Fragment key={text}>
              {index > 0 ? <span className="text-muted-foreground"> · </span> : null}
              <span className={blocks ? "font-medium text-warning" : "text-muted-foreground"}>{text}</span>
            </Fragment>
          ))}
        </span>
      </td>
      <td>{line.decision === "none" ? null : <ItemDecisionLabel decision={line.decision} />}</td>
      <td data-sticky="end">
        <span className="inline-flex items-center gap-1">
          {/* The item on its plan, the second depth of the review; the way back restores this page. */}
          <Link data-poste-detail-link="" prefetch={false} className="text-xs text-primary underline underline-offset-2"
            aria-label={`Détail de « ${line.label} » sur le plan`} href={detailHref} onNavigate={remember(detailHref)}>
            Détail
          </Link>
          <Button variant="ghost" size="icon-xs" aria-expanded={open} aria-controls={`poste-detail-ligne-${line.itemId}`}
            aria-label={`Détail du poste « ${line.label} »`} className="pointer-coarse:size-11" onClick={onToggle}>
            <ChevronDown aria-hidden="true"
              className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-180" : "-rotate-90"}`} />
          </Button>
        </span>
      </td>
    </tr>
  );
}
