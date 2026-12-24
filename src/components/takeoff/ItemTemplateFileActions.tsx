"use client";

import { ChevronDownIcon, FileDown } from "lucide-react";
import { useMemo, useState } from "react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { ItemTemplateDefinition } from "@/lib/takeoff/item-template";
import { freshItemTemplateId } from "@/lib/takeoff/item-template-ids";
import { downloadItemTemplateJson, downloadItemTemplateWorkbook } from "@/lib/takeoff/item-template-file";
import type { ItemTemplateMergeOptions } from "@/lib/takeoff/item-template-merge";

import { ItemTemplateImportDialog, type ItemTemplateImported } from "./ItemTemplateImportDialog";

/**
 * Import a template's lines from a file, export them to Excel or JSON: one bar above the families of both editors. A
 * company template's new lines take identifiers made of their designation, never one the template ever used (and a
 * retired line brought back by a file takes a new one); a member's take a UUID, as the editor gives them.
 */
export function ItemTemplateFileActions({ definition, onImport, company, disabled = false }: {
  definition: ItemTemplateDefinition;
  onImport: (imported: ItemTemplateImported) => void;
  /** The company template: every identifier it ever used, and those of the version published now. */
  company?: { usedLineIds: readonly string[]; publishedLineIds: readonly string[] };
  disabled?: boolean;
}) {
  const [error, setError] = useState("");
  const merge = useMemo<Omit<ItemTemplateMergeOptions, "mode">>(() => {
    const newFamilyId = (title: string, taken: ReadonlySet<string>) => freshItemTemplateId(title, taken);
    if (!company) return { newFamilyId, newLineId: () => `poste-${crypto.randomUUID()}` };
    const published = new Set(company.publishedLineIds);
    return {
      newFamilyId,
      newLineId: (label, taken) => freshItemTemplateId(label, taken),
      reservedLineIds: new Set(company.usedLineIds),
      retiredLineIds: new Set(company.usedLineIds.filter((id) => !published.has(id))),
    };
  }, [company]);
  const empty = definition.families.every((family) => family.lines.length === 0);
  return <div className="space-y-2">
    <div role="group" aria-label="Fichier du gabarit" className="flex flex-wrap items-center gap-2">
      <ItemTemplateImportDialog definition={definition} merge={merge} onImport={onImport} disabled={disabled} />
      <DropdownMenu>
        <DropdownMenuTrigger disabled={disabled || empty}
          render={<Button type="button" variant="outline" leftIcon={<FileDown aria-hidden="true" />} rightIcon={<ChevronDownIcon aria-hidden="true" />} />}>
          Exporter
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-40">
          <DropdownMenuItem onSelect={() => {
            setError("");
            downloadItemTemplateWorkbook(definition).catch(() => setError("L’export Excel a échoué. Réessayez."));
          }}>
            Excel (.xlsx)
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => downloadItemTemplateJson(definition)}>JSON</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
  </div>;
}
