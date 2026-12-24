import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { buttonVariants } from "@/components/ui/button";

export default function MaterialRequestsNotFound() {
  return (
    <EmptyState
      variant="plain"
      headingLevel={1}
      title="Affaire introuvable ou accès non autorisé"
      action={(
        <Link href="/dashboard/affaires" className={buttonVariants({ variant: "outline", size: "md" })}>
          Retour à la liste des affaires
        </Link>
      )}
    />
  );
}
