"use client";

import Link from "next/link";
import {
  BookOpenIcon,
  DatabaseIcon,
  ListChecksIcon,
  DownloadIcon,
  EllipsisIcon,
  FileSpreadsheetIcon,
  HistoryIcon,
  InfoIcon,
  LayersIcon,
  TagsIcon,
  UploadIcon,
  UsersIcon,
} from "lucide-react";

import type { ProductCatalogueCounters } from "@/components/products/product-view";
import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TEMPLATE_FILE_URL } from "@/lib/catalogue/product-price-template-client";

function formatCount(value: number) {
  return value.toLocaleString("fr-FR");
}

export function ProductCatalogueMenu({
  stats,
  onTemplateImport,
  onCsvImport,
  workbookImportHref,
  supplierBasePreviewHref,
  onSupplyTypes,
  onImportHistory,
}: {
  stats: ProductCatalogueCounters;
  onTemplateImport: () => void;
  onCsvImport: () => void;
  workbookImportHref: string;
  /** The preview of a supplier's price base; absent for a member who may not prepare that import. */
  supplierBasePreviewHref?: string;
  /** Opens the preferred supplier of each supply type (TI-691). */
  onSupplyTypes?: () => void;
  /** Opens the recent imports of the catalogue, from where an import can be undone. */
  onImportHistory?: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label="Ouvrir les actions du catalogue"
        className={buttonVariants({ variant: "outline", size: "icon-lg", className: "size-11" })}
      >
        <EllipsisIcon aria-hidden="true" className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80! max-w-[calc(100vw-2rem)] p-2" sideOffset={8}>
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2 py-2 text-micro uppercase tracking-wide">
            État du catalogue
          </DropdownMenuLabel>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 px-2 pb-2 text-xs text-muted-foreground">
            <div>
              <dt>Actifs</dt>
              <dd className="font-mono font-semibold text-foreground">{formatCount(stats.active)}</dd>
            </div>
            <div>
              <dt>Couverts</dt>
              <dd className="font-mono font-semibold text-success">{formatCount(stats.covered)}</dd>
            </div>
            <div>
              <dt>Sans tarif</dt>
              <dd className="font-mono font-semibold text-warning">
                {formatCount(stats.withoutSupplierPrice)}
              </dd>
            </div>
            <div>
              <dt>À revalider</dt>
              <dd className="font-mono font-semibold text-danger">{formatCount(stats.stale)}</dd>
            </div>
          </dl>
        </DropdownMenuGroup>

        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center gap-2 px-2 py-2">
            <InfoIcon aria-hidden="true" className="size-4" />
            Règle de prix actuelle
          </DropdownMenuLabel>
          <p className="px-2 pb-2 text-xs leading-relaxed text-muted-foreground">
            Le prix de référence est validé explicitement à partir des offres comparables ou d’une
            saisie justifiée. Les nouveaux tarifs ne remplacent pas automatiquement ce prix ni les
            coûts des devis existants.
          </p>
        </DropdownMenuGroup>

        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="px-2 py-2 text-micro uppercase tracking-wide">
            Imports
          </DropdownMenuLabel>
          <DropdownMenuItem className="min-h-10 px-2" onSelect={onTemplateImport}>
            <UploadIcon aria-hidden="true" />
            Importer produits et tarifs
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-10 px-2" onSelect={onCsvImport}>
            <FileSpreadsheetIcon aria-hidden="true" />
            Importer un CSV produits
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-10 px-2" render={<Link href={workbookImportHref} />}>
            <BookOpenIcon aria-hidden="true" />
            Importer des articles depuis Excel
          </DropdownMenuItem>
          {supplierBasePreviewHref ? (
            <DropdownMenuItem className="min-h-10 px-2" render={<Link href={supplierBasePreviewHref} />}>
              <DatabaseIcon aria-hidden="true" />
              Prévisualiser une base fournisseur
            </DropdownMenuItem>
          ) : null}
          {onImportHistory ? (
            <DropdownMenuItem className="min-h-10 px-2" onSelect={onImportHistory}>
              <HistoryIcon aria-hidden="true" />
              Historique des imports
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem className="min-h-10 px-2" render={<Link href="/dashboard/products/supplier-references" />}>
            <ListChecksIcon aria-hidden="true" />
            Références fournisseur à vérifier
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-10 px-2" render={<a download href={TEMPLATE_FILE_URL} />}>
            <DownloadIcon aria-hidden="true" />
            Télécharger le modèle
          </DropdownMenuItem>
        </DropdownMenuGroup>

        <DropdownMenuSeparator />
        {onSupplyTypes ? (
          <DropdownMenuItem className="min-h-10 px-2" onSelect={onSupplyTypes}>
            <LayersIcon aria-hidden="true" />
            Familles
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className="min-h-10 px-2" render={<Link href="/dashboard/suppliers" />}>
          <UsersIcon aria-hidden="true" />
          Gérer les fournisseurs
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-10 px-2" render={<Link href="/dashboard/prices" />}>
          <TagsIcon aria-hidden="true" />
          Voir tous les tarifs
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
