"use client";

import { FolderIcon, PlusIcon, SearchIcon } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { Button } from "@/components/ui/button";
import styles from "./AffairesList.module.css";

type Props = {
  emptyVariant: "no-data" | "filtered";
  onCreateAffaire?: () => void;
  colSpan?: number;
};

/** Cards and the register show the same next action when the list is empty. */
export default function AffairesEmptyState({ emptyVariant, onCreateAffaire, colSpan }: Readonly<Props>) {
  const firstAffaire = emptyVariant === "no-data";
  const content = (
    <EmptyState
      variant={colSpan ? "plain" : "card"}
      className={styles.empty}
      icon={firstAffaire ? <FolderIcon aria-hidden="true" /> : <SearchIcon aria-hidden="true" />}
      title={firstAffaire ? "Créez votre première affaire" : "Aucune affaire trouvée"}
      description={firstAffaire ? "Démarrez un nouveau projet pour lancer votre premier chiffrage." : "Modifiez vos filtres ou votre recherche pour afficher des résultats."}
      action={firstAffaire && onCreateAffaire ? (
        <Button variant="outline" size="lg" leftIcon={<PlusIcon aria-hidden="true" />} onClick={onCreateAffaire}>
          Nouvelle affaire
        </Button>
      ) : undefined}
    />
  );
  return colSpan ? <tr><td colSpan={colSpan} className="p-0">{content}</td></tr> : content;
}
