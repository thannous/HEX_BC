"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { FolderIcon, PlusIcon, SearchIcon } from "lucide-react";

import { formatCurrency } from "@/lib/money";
import { EmptyState } from "@/components/layout/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardCollection, CardFooter, CardTitle } from "@/components/ui/card";
import styles from "./AffairesList.module.css";
import { AffaireConfirmDialog } from "./AffaireConfirmDialog";
import { AffaireApprovalBadge, AffaireStatusBadges } from "./AffaireStatusBadges";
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
  onToggleProjectSelection?: (projectId: string) => void;
};

const EMPTY_SELECTED_PROJECT_IDS: ReadonlySet<string> = new Set();

export function AffairesCardList({
  items,
  emptyVariant,
  onCreateAffaire,
  onToggleFavorite,
  favoritePendingIds,
  selectedProjectIds = EMPTY_SELECTED_PROJECT_IDS,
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
            <Button size="lg" leftIcon={<PlusIcon aria-hidden="true" />} onClick={onCreateAffaire}>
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

          return (
            <li
              key={item.projectId}
              className="[content-visibility:auto] [contain-intrinsic-size:auto_220px]"
            >
              <Card className="relative flex flex-col overflow-hidden transition-shadow hover:shadow-card-hover">
                <Link
                  href={`/dashboard/affaires/${item.projectId}`}
                  prefetch={false}
                  className="block flex-1 rounded-t-control p-4 pb-4 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring"
                >
                  <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <div className="min-w-0 flex-1 basis-48">
                      <CardTitle className="wrap-anywhere text-(length:--type-panel-title) leading-snug">
                        {item.projectName}
                      </CardTitle>
                      {item.projectClient && (
                        <p className="mt-1 wrap-anywhere text-(length:--type-body) text-muted-foreground">
                          {item.projectClient}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {item.hasDpgf && (
                        <Badge variant="info" size="sm">
                          DPGF
                        </Badge>
                      )}
                      <span className="text-(length:--type-caption) text-muted-foreground">
                        {item.versionCount} version{item.versionCount !== 1 ? "s" : ""}
                      </span>
                    </div>
                  </div>

                  {item.projectReference && (
                    <p className="mb-2 wrap-anywhere text-(length:--type-caption) text-muted-foreground">
                      Réf. {item.projectReference}
                    </p>
                  )}

                  <div className="mb-4 flex flex-wrap items-center gap-2">
                    {hasCurrentVersion ? (
                      <AffaireStatusBadges
                        currentVersionNumber={item.currentVersionNumber!}
                        currentStatus={item.currentStatus!}
                        acceptedVersionNumber={item.acceptedVersionNumber}
                      />
                    ) : (
                      <span className="text-(length:--type-caption) font-medium text-muted-foreground">
                        Aucun chiffrage
                      </span>
                    )}
                    <AffaireApprovalBadge approvalStatus={item.currentApprovalStatus} />
                  </div>

                  <div className="flex flex-wrap items-baseline justify-between gap-2 tabular-nums">
                    <span className="text-(length:--type-body) font-medium text-foreground-secondary">
                      {item.currentTotalHtCents !== null && item.currentCurrency !== null
                        ? `${formatCurrency(item.currentTotalHtCents, item.currentCurrency)} HT`
                        : "—"}
                    </span>
                    <span className="text-(length:--type-caption) text-muted-foreground">
                      {formatAffaireListDate(item.currentUpdatedAt)}
                    </span>
                  </div>
                </Link>

                <CardFooter className="justify-start gap-1 px-4 py-2 sm:px-4">
                  {isDraftOnly && onToggleProjectSelection ? (
                    <label className="mr-auto inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-control px-1 text-(length:--type-action) text-muted-foreground sm:pointer-fine:min-h-8">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded-tag border-border-strong text-primary"
                        checked={selectedProjectIds.has(item.projectId)}
                        aria-label={`Sélectionner l'affaire ${item.projectName}`}
                        onChange={() => onToggleProjectSelection(item.projectId)}
                      />
                      <span aria-hidden="true">Sélectionner</span>
                    </label>
                  ) : (
                    <span className="mr-auto" />
                  )}
                  <AffaireRowActions
                    item={item}
                    touch
                    isFavoritePending={favoritePendingIds.includes(item.projectId)}
                    onToggleFavorite={() =>
                      onToggleFavorite(item.projectId, !item.isFavorite)
                    }
                    onRequestDelete={() =>
                      requestDelete(item.projectId, item.projectName)
                    }
                  />
                </CardFooter>
              </Card>
            </li>
          );
        })}
      </CardCollection>
    </>
  );
}
