"use client";

import { FileDownIcon, FileSpreadsheetIcon, UploadIcon } from "lucide-react";

import { useToast } from "@/components/feedback/toast-provider";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";
import { downloadBlob } from "@/lib/browser-download";
import { MERGEONE_TEMPLATE_URL } from "@/lib/catalogue/mergeone-workbook-urls";
import { userErrorMessage } from "@/lib/http/user-error-message";

/** The file name the server gives, else a dated default. */
function fileNameOf(response: Response, fallback: string) {
  const disposition = response.headers.get("Content-Disposition") ?? "";
  return /filename="?([^";]+)"?/i.exec(disposition)?.[1] ?? fallback;
}

/** Downloads a MergeOne workbook; a refusal (too many rows, rights) is thrown with the server's French message. */
export async function downloadMergeOneWorkbook(url: string, fallbackName: string) {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(payload?.error?.message ?? "Le fichier Excel n’a pas pu être généré.");
  }
  downloadBlob(await response.blob(), fileNameOf(response, fallbackName));
}

/**
 * The Excel entries of a list page's « … » menu: export the list as filtered into the MergeOne workbook, download
 * the empty workbook, and import one (the page's existing import dialog, which reads both formats).
 */
export function MergeOneWorkbookMenuItems({
  exportUrl,
  exportFileName,
  onImport,
  importLabel = "Importer depuis Excel",
}: {
  /** The page's list as currently filtered (mergeOneExportUrl). */
  exportUrl: string;
  exportFileName: string;
  onImport?: () => void;
  importLabel?: string;
}) {
  const toast = useToast();
  const run = (url: string, fallback: string) => async () => {
    try {
      await downloadMergeOneWorkbook(url, fallback);
    } catch (error) {
      toast.error({
        title: "Export Excel impossible.",
        description: userErrorMessage(error, "Le fichier Excel n’a pas pu être généré."),
      });
    }
  };

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="px-2 py-2 text-micro uppercase tracking-wide">Excel</DropdownMenuLabel>
      <DropdownMenuItem className="min-h-10 px-2" onSelect={run(exportUrl, exportFileName)}>
        <FileSpreadsheetIcon aria-hidden="true" />
        Exporter vers Excel
      </DropdownMenuItem>
      <DropdownMenuItem className="min-h-10 px-2" onSelect={run(MERGEONE_TEMPLATE_URL, "mergeone-modele-vide.xlsx")}>
        <FileDownIcon aria-hidden="true" />
        Télécharger le modèle vide
      </DropdownMenuItem>
      {onImport ? (
        <DropdownMenuItem className="min-h-10 px-2" onSelect={onImport}>
          <UploadIcon aria-hidden="true" />
          {importLabel}
        </DropdownMenuItem>
      ) : null}
    </DropdownMenuGroup>
  );
}
