"use client";

import Link from "next/link";
import {
  BookOpenIcon,
  DatabaseIcon,
  ListChecksIcon,
  FileSpreadsheetIcon,
  HistoryIcon,
  InfoIcon,
  LayersIcon,
  TagsIcon,
  UploadIcon,
  UsersIcon,
} from "lucide-react";

import { MergeOneWorkbookMenuItems } from "@/components/catalogue/MergeOneWorkbookMenuItems";
import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import type { ProductCatalogueCounters } from "@/components/products/product-view";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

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
  exportUrl,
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
  /** The articles of the list as currently filtered, as a MergeOne workbook (mergeOneExportUrl). */
  exportUrl: string;
}) {
  return (
    <PageActionsMenu label="Ouvrir les actions du catalogue">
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
              <dt>Avec prix</dt>
              <dd className="font-mono font-semibold text-success">{formatCount(stats.withReferencePrice)}</dd>
            </div>
            <div>
              <dt>Sans prix</dt>
              <dd className="font-mono font-semibold text-warning">
                {formatCount(stats.withoutReferencePrice)}
              </dd>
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
        </DropdownMenuGroup>

        <DropdownMenuSeparator />
        <MergeOneWorkbookMenuItems exportUrl={exportUrl} exportFileName="mergeone-articles.xlsx" />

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
    </PageActionsMenu>
  );
}
