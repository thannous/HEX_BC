"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";

import { formatCurrency } from "@/lib/money";
import { CardCollection, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import styles from "./AffairesList.module.css";
import { AffaireConfirmDialog } from "./AffaireConfirmDialog";
import AffairesEmptyState from "./AffairesEmptyState";
import { AffaireStateBadges, currentAndAcceptedVersionLabel } from "./AffaireStatusBadges";
import { AffaireRowActions, formatAffaireListDate, getAffaireListItemState } from "./AffaireRowActions";
import { AffaireFavoriteButton } from "./AffaireFavoriteButton";
import { useDeleteAffaire } from "./useDeleteAffaire";
import type { AffaireListItem } from "./types";

type AffairesEmptyVariant = "no-data" | "filtered";

type Props = {
  items: AffaireListItem[];
  emptyVariant: AffairesEmptyVariant;
  createHref?: string;
  onToggleFavorite: (projectId: string, nextIsFavorite: boolean) => void;
  favoritePendingIds: string[];
  selectedProjectIds?: ReadonlySet<string>;
  listPending?: boolean;
  onToggleProjectSelection?: (projectId: string) => void;
};

const EMPTY_SELECTED_PROJECT_IDS: ReadonlySet<string> = new Set();

/** The affaires as « posées » cards, for a phone, too narrow for the table: the table's content in the same order. */
export function AffairesCardList({
  items,
  emptyVariant,
  createHref,
  onToggleFavorite,
  favoritePendingIds,
  selectedProjectIds = EMPTY_SELECTED_PROJECT_IDS,
  listPending = false,
  onToggleProjectSelection,
}: Readonly<Props>) {
  const { requestDelete, modalProps } = useDeleteAffaire();

  if (items.length === 0) {
    return <AffairesEmptyState emptyVariant={emptyVariant} createHref={createHref} />;
  }

  return (
    <>
      <AffaireConfirmDialog {...modalProps} />
      <CardCollection className={styles.cards} aria-label="Affaires">
        {items.map((item) => {
          const { hasCurrentVersion, isDraftOnly } = getAffaireListItemState(item);
          const version = hasCurrentVersion ? currentAndAcceptedVersionLabel(item) : null;

          return (
            <li key={item.projectId} className={styles.cardItem}>
              <article className={cn("journey-panel", styles.card)}>
                <Link href={`/dashboard/affaires/${item.projectId}`} prefetch={false} className={styles.cardLink}>
                  <CardTitle className={styles.cardTitle}>{item.projectName}</CardTitle>
                  {item.projectClient ? <p className={styles.cardClient}>{item.projectClient}</p> : null}
                  <div className={styles.cardFacts}>
                    {item.projectReference ? <span className={styles.reference}>{item.projectReference}</span> : null}
                    <AffaireStateBadges item={{ ...item, hasCurrentVersion }} className={styles.states} />
                    {version ? <span className={styles.version}>{version}</span> : null}
                    {item.hasDpgf ? <span>DPGF</span> : null}
                  </div>
                  <p className={styles.cardFigures}>
                    <span className={styles.cardTotal}>
                      {item.currentTotalHtCents !== null && item.currentCurrency !== null
                        ? `${formatCurrency(item.currentTotalHtCents, item.currentCurrency)} HT`
                        : "—"}
                    </span>
                    <span className={styles.date}>{formatAffaireListDate(item.currentUpdatedAt)}</span>
                  </p>
                </Link>
                <div className={styles.cardFoot}>
                  {isDraftOnly && onToggleProjectSelection ? (
                    <label className={styles.cardSelect}>
                      <input
                        type="checkbox"
                        disabled={listPending}
                        checked={selectedProjectIds.has(item.projectId)}
                        aria-label={`Sélectionner l'affaire ${item.projectName}`}
                        onChange={() => onToggleProjectSelection(item.projectId)}
                      />
                    </label>
                  ) : (
                    <span />
                  )}
                  <span className="inline-flex items-center gap-1">
                    <AffaireFavoriteButton
                      isFavorite={item.isFavorite}
                      isPending={favoritePendingIds.includes(item.projectId)}
                      onToggle={() => onToggleFavorite(item.projectId, !item.isFavorite)}
                      className="size-11"
                    />
                    <AffaireRowActions item={item} touch onRequestDelete={() => requestDelete(item.projectId, item.projectName)} />
                  </span>
                </div>
              </article>
            </li>
          );
        })}
      </CardCollection>
    </>
  );
}
