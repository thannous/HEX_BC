import Link from "next/link";
import type { ReactNode } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
import { MERGEONE_TEMPLATE_URL } from "@/lib/catalogue/mergeone-workbook-urls";

type Props = {
  prices?: boolean;
  onTemplate: () => void;
  onCreate: () => void;
  workbookHref: string;
};

function Start({ title, detail, children }: { title: string; detail: ReactNode; children: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border-subtle py-2 first:border-t-0 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-64">
        <h3 className="text-sm font-semibold">{title}</h3>
        <p className="text-sm text-muted-foreground">{detail}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </li>
  );
}

/** The first visit is an empty catalogue. A filter with no results must still show the filters. */
export function CatalogueStart({ prices, onTemplate, onCreate, workbookHref }: Props) {
  return (
    <RegisterCard title={prices ? "Aucun prix fournisseur" : "Construisez votre première base articles"}>
      <ul>
        <Start
          title="Classeur fournisseur"
          detail={<>Référence · désignation · unité · prix<span className="block">Articles créés en brouillon. Articles et références restent à vérifier.</span></>}
        >
          <Link className={buttonVariants({ variant: "outline", size: "md" })} href={workbookHref}>Importer un classeur</Link>
        </Start>
        <Start title="Modèle MergeOne" detail="Articles · tarifs fournisseurs · kits">
          <a className={buttonVariants({ variant: "ghost", size: "md" })} href={MERGEONE_TEMPLATE_URL} download>Télécharger le modèle vide</a>
          <Button variant="outline" size="md" onClick={onTemplate}>Importer le modèle</Button>
        </Start>
        <Start title="Saisie manuelle" detail={prices ? "Article · fournisseur · tarif" : "Désignation · unité · famille"}>
          <Button variant="outline" size="md" onClick={onCreate}>{prices ? "Saisir un tarif" : "Ajouter un article"}</Button>
        </Start>
      </ul>
    </RegisterCard>
  );
}
