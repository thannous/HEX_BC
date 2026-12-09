"use client";

import { MergeOneWorkbookMenuItems } from "@/components/catalogue/MergeOneWorkbookMenuItems";
import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import { mergeOneExportUrl } from "@/lib/catalogue/mergeone-workbook-contract";

/** The « … » menu of the ouvrage library: the kits of the list (its search) to Excel and back. */
export function AssemblyLibraryActionsMenu({ search }: { search: string }) {
  const query = new URLSearchParams();
  if (search.trim()) query.set("search", search.trim());
  return (
    <PageActionsMenu label="Ouvrir les actions des ouvrages">
      <MergeOneWorkbookMenuItems exportUrl={mergeOneExportUrl("kits", query)} exportFileName="mergeone-kits.xlsx" />
    </PageActionsMenu>
  );
}
