import Link from "next/link";

import { EmptyState } from "@/components/layout/empty-state";
import { buttonVariants } from "@/components/ui/button";

export default function PlansNotFound() {
  return (
    <EmptyState headingLevel={1} title="Plans introuvables ou accès refusé"
      action={<Link href="/dashboard/affaires" className={buttonVariants({ variant: "outline" })}>Retour aux affaires</Link>} />
  );
}
