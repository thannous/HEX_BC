"use client";

import Link from "next/link";
import {
  BookOpenIcon,
  DatabaseIcon,
  ListChecksIcon,
  FileSpreadsheetIcon,
  HistoryIcon,
  LayersIcon,
  TagsIcon,
  UploadIcon,
  UsersIcon,
} from "lucide-react";

import { MergeOneWorkbookMenuItems } from "@/components/catalogue/MergeOneWorkbookMenuItems";
import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

export function ProductCatalogueMenu({
  onTemplateImport,
  onCsvImport,
  workbookImportHref,
  supplierBasePreviewHref,
  onSupplyTypes,
  onImportHistory,
  exportUrl,
}: {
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
    <PageActionsMenu label="Actions du catalogue" showText>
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
              Comparer une base fournisseurs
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
            Fournisseurs par famille
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem className="min-h-10 px-2" render={<Link href="/dashboard/suppliers" />}>
          <UsersIcon aria-hidden="true" />
          Gérer les fournisseurs
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-10 px-2" render={<Link href="/dashboard/prices" />}>
          <TagsIcon aria-hidden="true" />
          Tarifs fournisseurs
        </DropdownMenuItem>
    </PageActionsMenu>
  );
}
