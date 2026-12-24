"use client";

import { FolderIcon, PlusIcon, SearchIcon } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { NavigationLink } from "@/components/navigation/NavigationFeedback";
import { buttonVariants } from "@/components/ui/button";
import { allows } from "@/lib/auth/role-policy";
import { useOptionalUserContext } from "@/lib/auth/user-context";

type Props = {
  emptyVariant: "no-data" | "filtered";
  createHref?: string;
  colSpan?: number;
};

/** Cards and the register show the same next action when the list is empty. */
export default function AffairesEmptyState({ emptyVariant, createHref, colSpan }: Readonly<Props>) {
  const firstAffaire = emptyVariant === "no-data";
  const profile = useOptionalUserContext()?.profile;
  const canCreate = !profile || allows(profile, "create");
  const unassigned = (profile?.tenant_role === "engineer" || !canCreate) && firstAffaire;
  const content = (
    <EmptyState
      variant={colSpan ? "plain" : "card"}
      icon={firstAffaire ? <FolderIcon aria-hidden="true" /> : <SearchIcon aria-hidden="true" />}
      title={unassigned ? "Aucune affaire ne vous est affectée" : firstAffaire ? "Créez votre première affaire" : "Aucune affaire trouvée"}
      description={unassigned ? "Demandez à un administrateur de vous affecter une affaire." : undefined}
      action={canCreate && firstAffaire && createHref ? (
        <NavigationLink href={createHref} className={buttonVariants({ variant: "outline" })}>
          <PlusIcon aria-hidden="true" />
          Nouvelle affaire
        </NavigationLink>
      ) : undefined}
    />
  );
  return colSpan ? <tr><td colSpan={colSpan} className="p-0">{content}</td></tr> : content;
}
