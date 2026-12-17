"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { HistoryIcon } from "lucide-react";

import { MergeOneWorkbookMenuItems } from "@/components/catalogue/MergeOneWorkbookMenuItems";
import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";
import { mergeOneExportUrl } from "@/lib/catalogue/mergeone-workbook-urls";

const ProductPriceTemplateImport = dynamic(
  () => import("@/components/products/ProductPriceTemplateImport").then((module) => module.ProductPriceTemplateImport),
  { ssr: false },
);
const ImportHistoryDialog = dynamic(
  () => import("@/components/products/ImportHistoryDialog").then((module) => module.ImportHistoryDialog),
  { ssr: false },
);

/**
 * The « … » menu of the ouvrage library: the kits of the list (its search) to Excel, the empty workbook, and back
 * through the catalogue's import dialog (which reads the MergeOne workbook), with the history where an import is undone.
 */
export function AssemblyLibraryActionsMenu({ search, filtered, onChanged }: Readonly<{
  search: string;
  filtered?: boolean;
  /** Ouvrages were imported or an import undone: the page reads the library again. */
  onChanged?: () => void | Promise<void>;
}>) {
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const query = new URLSearchParams();
  if (search.trim()) query.set("search", search.trim());
  const changed = async () => {
    await onChanged?.();
  };
  return (
    <>
      <PageActionsMenu label="Ouvrir les actions des ouvrages">
        {(filtered || !!search.trim()) && <DropdownMenuGroup><DropdownMenuLabel className="max-w-64 whitespace-normal text-xs text-muted-foreground">
          L’export recherche dans le nom, le code et la description. Les filtres de colonnes ne s’appliquent pas à l’export.
        </DropdownMenuLabel></DropdownMenuGroup>}
        <MergeOneWorkbookMenuItems
          exportUrl={mergeOneExportUrl("kits", query)}
          exportFileName="mergeone-kits.xlsx"
          onImport={() => setIsImportOpen(true)}
        />
        <DropdownMenuItem className="min-h-10 px-2" onSelect={() => setIsHistoryOpen(true)}>
          <HistoryIcon aria-hidden="true" />
          Historique des imports
        </DropdownMenuItem>
      </PageActionsMenu>
      {isImportOpen ? (
        <ProductPriceTemplateImport
          open={isImportOpen}
          title="Importer des ouvrages depuis Excel"
          onClose={() => setIsImportOpen(false)}
          onImported={changed}
        />
      ) : null}
      {isHistoryOpen ? <ImportHistoryDialog open={isHistoryOpen} onOpenChange={setIsHistoryOpen} onChanged={changed} /> : null}
    </>
  );
}
