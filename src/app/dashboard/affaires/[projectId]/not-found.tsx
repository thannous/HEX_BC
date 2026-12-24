import Link from "next/link";
import { CircleAlertIcon } from "lucide-react";

import { EmptyState } from "@/components/layout/empty-state";
import { buttonVariants } from "@/components/ui/button";

export default function AffaireNotFound() {
  return (
    <EmptyState variant="card" headingLevel={1} icon={<CircleAlertIcon aria-hidden="true" />}
      title="Affaire introuvable ou non autorisée"
      action={<Link href="/dashboard/affaires" className={buttonVariants({ variant: "outline" })}>Retour à la liste des affaires</Link>} />
  );
}
