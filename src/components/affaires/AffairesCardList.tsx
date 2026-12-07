"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { FolderIcon, PlusIcon, SearchIcon } from "lucide-react";

import { formatCurrency } from "@/lib/money";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@/components/ui/button";
import { CardCollection, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import styles from "./AffairesList.module.css";
import { AffaireConfirmDialog } from "./AffaireConfirmDialog";
import { AffaireStateBadges, currentAndAcceptedVersionLabel } from "./AffaireStatusBadges";
import { AffaireRowActions, formatAffaireListDate, getAffaireListItemState } from "./AffaireRowActions";
import { useDeleteAffaire } from "./useDeleteAffaire";
import type { AffaireListItem } from "./types";

type AffairesEmptyVariant = "no-data" | "filtered";

type Props = {
  items: AffaireListItem[];
  emptyVariant: AffairesEmptyVariant;
  onCreateAffaire?: () => void;
  onToggleFavorite: (projectId: string, nextIsFavorite: boolean) => void;
  favoritePendingIds: string[];
  selectedProjectIds?: ReadonlySet<string>;
  selectionDisabled?: boolean;
  onToggleProjectSelection?: (projectId: string) => void;
};

const EMPTY_SELECTED_PROJECT_IDS: ReadonlySet<string> = new Set();

/** The affaires as « posées » cards, for screens too narrow for the table: the table's content in the same order. */
export function AffairesCardList({
  items,
  emptyVariant,
  onCreateAffaire,
  onToggleFavorite,
  favoritePendingIds,
  selectedProjectIds = EMPTY_SELECTED_PROJECT_IDS,
  selectionDisabled = false,
  onToggleProjectSelection,
}: Readonly<Props>) {
  const { requestDelete, modalProps } = useDeleteAffaire();

  if (items.length === 0) {
    return emptyVariant === "no-data" ? (
      <EmptyState
        className={styles.empty}
        icon={<FolderIcon aria-hidden="true" />}
        title="Créez votre première affaire"
        description="Démarrez un nouveau projet pour lancer votre premier chiffrage."
        action={
          onCreateAffaire ? (
            <Button variant="outline" size="lg" leftIcon={<PlusIcon aria-hidden="true" />} onClick={onCreateAffaire}>
              Nouvelle affaire
            </Button>
          ) : undefined
        }
      />
    ) : (
      <EmptyState
        className={styles.empty}
        icon={<SearchIcon aria-hidden="true" />}
        title="Aucune affaire trouvée"
        description="Modifiez vos filtres ou votre recherche pour afficher des résultats."
      />
    );
  }

  return (
    <>
      <AffaireConfirmDialog {...modalProps} contentClassName={styles.popup} />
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
                        className={styles.check}
                        disabled={selectionDisabled}
                        checked={selectedProjectIds.has(item.projectId)}
                        aria-label={`Sélectionner l'affaire ${item.projectName}`}
                        onChange={() => onToggleProjectSelection(item.projectId)}
                      />
                      <span aria-hidden="true">Sélectionner</span>
                    </label>
                  ) : (
                    <span />
                  )}
                  <AffaireRowActions
                    item={item}
                    touch
                    isFavoritePending={favoritePendingIds.includes(item.projectId)}
                    onToggleFavorite={() => onToggleFavorite(item.projectId, !item.isFavorite)}
                    onRequestDelete={() => requestDelete(item.projectId, item.projectName)}
                  />
                </div>
              </article>
            </li>
          );
        })}
      </CardCollection>
    </>
  );
}
