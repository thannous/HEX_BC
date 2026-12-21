"use client";

import { UiText } from "@/components/i18n/ui-copy";
import Link from "next/link";
import type { ReactNode, RefObject } from "react";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { AddManualPosteButton } from "@/components/takeoff/AddManualPosteDialog";
import { Button, buttonVariants } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { OneLine } from "@/components/ui/one-line";
import { RegisterCard, RegisterCardNote, RegisterTableScroll } from "@/components/ui/register-card";
import { StateSign } from "@/components/ui/state-sign";
import { describeItemGap, describeItemGapPercent, describeItemGapUnavailable, itemComparison, type ItemListOrigin } from "@/lib/takeoff/item-comparison";
import type { ItemTableAddress } from "@/lib/takeoff/item-table-query";
import type { ItemTableResponse, ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { formatItemQuantity, itemGapToVerify } from "@/lib/takeoff/item-table-labels";

import { FreePlanReviews } from "../review/FreePlanReviews";
import { ItemDecisionLabel } from "../item-table/item-signs";
import { atelierProofs, firstAtelierCountProof, type AtelierProof, type AtelierReviewNavigation } from "../atelier-review-navigation";

import styles from "./AffaireReviewList.module.css";
import postRegister from "./PostRegister.module.css";

/** Where a row of the review leads: its first sheet on the plan, its count, the names of its sheets. */
export function reviewRowActions(row: ItemTableResponseLine, sheetName: (answerId: string, page: number, index: number) => string) {
  const sheets = atelierProofs(row);
  return {
    plan: sheets[0] ?? null,
    count: firstAtelierCountProof(row),
    sheets: sheets.map(({ answerId, page }, index) => sheetName(answerId, page, index)),
  };
}

/** The decision of a row, signed: the gap to settle first, then what is retained, then the decision itself. */
function ReviewDecision({ row }: { row: ItemTableResponseLine }) {
  if (itemGapToVerify(row)) {
    return <span className="inline-flex items-center gap-1 text-warning"><StateSign kind="proposed" />Écart à arbitrer</span>;
  }
  if (row.retained) {
    return <span className="inline-flex items-center gap-1"><StateSign kind="validated" />
      {row.retained.partial ? "Quantité retenue partielle" : "Quantité retenue"}</span>;
  }
  return row.decision === "none" ? <span className="text-muted-foreground">—</span> : <ItemDecisionLabel decision={row.decision} />;
}

/**
 * The gap of a row's reading to the DPGF, the figure the plan's panel shows for the same post (TI-854), or in its place
 * the reason there is none: a post that cannot be compared never reads as a post without a gap.
 */
function ReviewGap({ row, listOrigin, wholeAffaire }: { row: ItemTableResponseLine; listOrigin: ItemListOrigin | null | undefined; wholeAffaire: boolean }) {
  const { gap, unavailable } = itemComparison(row, { listOrigin, wholeAffaire });
  if (gap) {
    // The same words as `describeItemGapFigure`, in two parts a narrow table sets on two lines.
    const percent = describeItemGapPercent(gap);
    return <span className={gap.quantity !== 0 && itemGapToVerify(row) ? "text-warning" : undefined}>
      <span className={styles.gapPart}>{describeItemGap(gap)}</span>
      {percent ? <><span className={styles.gapBetween}> · </span><span className={styles.gapPart}>{percent}</span></> : null}</span>;
  }
  return <span className={`font-sans text-muted-foreground ${styles.gapReason}`}>{describeItemGapUnavailable(unavailable)}</span>;
}

/**
 * « Revue de l’affaire »: the affaire's posts by lot, a page of the synthèse register beside the Métrés page. Each row
 * reads its designation first, its quantities in mono, its decision signed, and ends with the ways onto the plan.
 */
export function AffaireReviewList({
  projectId,
  name,
  acceptedAmount,
  data,
  error,
  address,
  navigation,
  opener,
  sheetName,
  pilot,
  viewer,
  canAddPoste = false,
  onPosteAdded,
  onOpenPoste,
}: {
  projectId: string;
  viewer?: string;
  name: string;
  acceptedAmount: string | null;
  data: ItemTableResponse | undefined;
  error: unknown;
  address: ItemTableAddress;
  navigation: AtelierReviewNavigation | null;
  /** The row's button the member left this page from, to give the keyboard back to on return. */
  opener: { itemId: string | null; ref: RefObject<HTMLButtonElement | null> };
  sheetName: (answerId: string, page: number, index: number) => string;
  pilot: ReactNode;
  canAddPoste?: boolean;
  onPosteAdded?: () => void;
  onOpenPoste?: (itemId: string) => void;
}) {
  const metres = `/dashboard/affaires/${projectId}/takeoff`;
  const rows = data?.page.lines ?? [];
  const actions = rows.map(row => reviewRowActions(row, sheetName));
  // The page's one ink button: the first post of the page still to decide that the plan or a count can show.
  const nextIndex = rows.findIndex((row, index) => row.decision === "pending" && (actions[index].plan || actions[index].count));
  const next = nextIndex < 0 ? null : actions[nextIndex];
  const open = (target: AtelierProof, count: boolean) => { if (count) navigation?.openCount(target); else navigation?.open(target); };
  const page = data?.page;
  // The gap's column shows with a DPGF to compare with (as the Métrés table's does), and always under its own filter.
  const gapFiltered = address.filter.gap === "review";
  const showGap = gapFiltered || data?.hasDpgfReference !== false || data.listOrigin === "dpgf";
  const wholeAffaire = address.scope.kind !== "plan";
  const plansOnly = wholeAffaire && !!viewer && !error && page?.total === 0 && !gapFiltered && !address.filter.sections?.length;
  return <div className="journey-page">
    {pilot}
    <AffairePageHead projectId={projectId} projectName={name} parents={[{ label: <UiText value="Métrés" />, href: metres }]}
      title="Revue de l’affaire" stage="Étude"
      context={acceptedAmount !== null ? <>Montant validé <span className="typo-data">{acceptedAmount} HT</span></> : undefined}
      actions={<>
        {canAddPoste ? (
          <AddManualPosteButton projectId={projectId} size="sm" onAdded={() => onPosteAdded?.()} onOpenPoste={onOpenPoste} />
        ) : null}
        <Link href={metres} className={buttonVariants({ variant: "ghost", size: "sm" })}>Retour aux métrés</Link>
        {next && rows[nextIndex] ? <Button size="sm" disabled={!navigation}
          onClick={() => next.plan ? open(next.plan, false) : next.count && open(next.count, true)}>
          Ouvrir le prochain poste à décider</Button> : null}
      </>} />
    {wholeAffaire && viewer && <FreePlanReviews projectId={projectId} viewer={viewer} plansOnly={plansOnly} />}
    {!plansOnly && <RegisterCard flush title="Postes de la liste" fact={page ? `${page.total} poste${page.total > 1 ? "s" : ""}` : undefined}
      actions={data ? <div className={styles.filters}>
        <label className={styles.filter}>Lot
          <NativeSelect size="sm" value={address.filter.sections?.[0] ?? ""}
            onChange={event => navigation?.filter(address.filter.gap === "review", event.target.value || null)}>
            <option value="">Tous les lots</option>{data.facets.sections?.map(lot => <option key={lot.value}>{lot.value}</option>)}
          </NativeSelect>
        </label>
        <label className={styles.filter}>Quantités
          <NativeSelect size="sm" value={address.filter.gap ?? ""} onChange={event => navigation?.filter(event.target.value === "review")}>
            <option value="">Tous les postes</option><option value="review">Écarts à arbitrer</option>
          </NativeSelect>
        </label>
      </div> : undefined}
      footer={page && (page.offset > 0 || page.total > page.limit) ? <nav aria-label="Pages des postes" className={styles.pages}>
        <span className="typo-data">{page.offset + 1}–{Math.min(page.offset + page.limit, page.total)} sur {page.total}</span>
        <span className={styles.pageButtons}>
          <Button size="sm" variant="ghost" disabled={!page.offset}
            onClick={() => navigation?.paginate(Math.max(0, page.offset - page.limit))}>Précédent</Button>
          <Button size="sm" variant="ghost" disabled={page.offset + page.limit >= page.total}
            onClick={() => navigation?.paginate(page.offset + page.limit)}>Suivant</Button>
        </span>
      </nav> : undefined}>
      {error || !data ? <RegisterCardNote role={error ? "alert" : "status"}>
        {error ? "Impossible de lire les postes de cette affaire." : "Chargement des postes…"}</RegisterCardNote>
        : rows.length === 0 ? <RegisterCardNote>{!gapFiltered ? page?.total === 0 && !address.filter.sections?.length ? "Aucune liste de postes pour cette affaire." : "Aucun poste pour ces filtres."
          // No gap to settle is not the same as nothing to compare with.
          : data.hasDpgfReference === false ? "Aucune comparaison possible : aucun poste ne porte de quantité DPGF."
            : "Aucun écart à arbitrer pour ces filtres."}</RegisterCardNote>
        : <RegisterTableScroll label="Postes de la revue" className={postRegister.frame}>
          <table aria-label="Quantités par lot et poste" className={`register-table ${styles.table}`} data-register="synthese">
            <thead><tr>
              <th scope="col">Poste</th>
              <th scope="col" data-column="lot">Lot</th>
              <th scope="col" data-figure>DPGF</th>
              <th scope="col" data-figure>Observé</th>
              {showGap ? <th scope="col" data-figure data-column="gap">Écart</th> : null}
              <th scope="col" data-column="decision">Décision</th>
              <th scope="col" data-column="sheet">Feuille</th>
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr></thead>
            <tbody>{rows.map((row, index) => {
              const { plan, count, sheets } = actions[index];
              const sheetList = sheets.join(", ");
              return <tr key={row.itemId}>
                <th scope="row" className={styles.label}><OneLine>{row.label}</OneLine></th>
                <td data-column="lot"><OneLine className="text-muted-foreground">{row.sectionPath.join(" › ")}</OneLine></td>
                <td data-figure><span aria-hidden="true" className={postRegister.figureLabel}>DPGF</span>{row.reference ? formatItemQuantity(row.reference.quantity, row.expectedUnit) : "—"}</td>
                <td data-figure><span aria-hidden="true" className={postRegister.figureLabel}>Observé</span>{row.observed ? <>{formatItemQuantity(row.observed.quantity, row.observed.unit)}
                  {row.observed.partial ? <span className="font-sans text-muted-foreground"> partiel</span> : null}</> : "—"}</td>
                {showGap ? <td data-figure data-column="gap"><span aria-hidden="true" className={postRegister.figureLabel}>Écart</span>
                  <ReviewGap row={row} listOrigin={data.listOrigin} wholeAffaire={wholeAffaire} /></td> : null}
                <td data-column="decision"><ReviewDecision row={row} /></td>
                <td data-column="sheet">{sheetList ? <OneLine className="text-muted-foreground">{sheetList}</OneLine> : null}</td>
                <td className={styles.actions}>
                  {plan ? <Button size="sm" variant="ghost" title={sheets.length > 1 ? `Feuilles : ${sheetList}` : sheetList}
                    ref={opener.itemId === row.itemId ? opener.ref : undefined} onClick={() => open(plan, false)}>Vue du plan</Button> : null}
                  {count ? <Button size="sm" variant="ghost" aria-label={`Compter les symboles de « ${row.label} »`}
                    ref={!plan && opener.itemId === row.itemId ? opener.ref : undefined} onClick={() => open(count, true)}>Compter</Button> : null}
                </td>
              </tr>;
            })}</tbody>
          </table>
        </RegisterTableScroll>}
    </RegisterCard>}
  </div>;
}
