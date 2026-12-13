import Link from "next/link";
import { FileSpreadsheetIcon, FileDownIcon, PencilLineIcon } from "lucide-react";

import { Button, buttonVariants } from "@/components/ui/button";
import { MERGEONE_TEMPLATE_URL } from "@/lib/catalogue/mergeone-workbook-urls";

type Props = {
  prices?: boolean;
  onTemplate: () => void;
  onCreate: () => void;
  workbookHref: string;
};

/** The first visit is an empty catalogue. A filter with no results must still show the filters. */
export function CatalogueStart({ prices, onTemplate, onCreate, workbookHref }: Props) {
  return (
    <section className="space-y-2" aria-labelledby="catalogue-start-title">
      <h2 className="font-semibold" id="catalogue-start-title">
        {prices ? "Aucun prix fournisseur" : "Construisez votre première base articles"}
      </h2>
      <div className="grid gap-2 md:grid-cols-3">
        <div className="space-y-2 rounded-card border border-border bg-surface p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><FileSpreadsheetIcon size={16} aria-hidden="true" />Classeur fournisseur</h3>
          <p className="text-sm text-muted-foreground">Référence · désignation · unité · prix</p>
          <p className="text-xs">Les articles créés en brouillon et les références fournisseur restent à vérifier.</p>
          <Link className={buttonVariants({ variant: "outline", size: "md" })} href={workbookHref}>Importer un classeur</Link>
        </div>
        <div className="space-y-2 rounded-card border border-border bg-surface p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><FileDownIcon size={16} aria-hidden="true" />Modèle MergeOne</h3>
          <p className="text-sm text-muted-foreground">Articles · tarifs fournisseurs · kits</p>
          <a className="block text-xs underline" href={MERGEONE_TEMPLATE_URL} download>Télécharger le modèle vide</a>
          <Button variant="outline" size="md" onClick={onTemplate}>Importer le modèle</Button>
        </div>
        <div className="space-y-2 rounded-card border border-border bg-surface p-4">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><PencilLineIcon size={16} aria-hidden="true" />Saisie manuelle</h3>
          <p className="text-sm text-muted-foreground">{prices ? "Article · fournisseur · tarif" : "Désignation · unité · famille"}</p>
          <p className="text-xs">{prices ? "Choisissez un article et un fournisseur existants." : "Créez une fiche puis vérifiez son prix de référence."}</p>
          <Button variant="outline" size="md" onClick={onCreate}>{prices ? "Saisir un tarif" : "Ajouter un produit"}</Button>
        </div>
      </div>
    </section>
  );
}
