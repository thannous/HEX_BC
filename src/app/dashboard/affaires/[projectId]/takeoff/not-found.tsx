import Link from "next/link";
import { CircleAlertIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";

export default function TakeoffNotFound() {
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-12">
      <CircleAlertIcon aria-hidden="true" strokeWidth="1.5" className="text-slate-300" size={48} />
      <p className="text-sm text-muted-foreground">
        Extractions introuvables ou accès non autorise.
      </p>
      <Link href="/dashboard/affaires" className={buttonVariants({ variant: "outline", size: "lg" })}>
        Retour à la liste des affaires
      </Link>
    </div>
  );
}
