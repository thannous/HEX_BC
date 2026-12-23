"use client";

import { useProposalSaveShortcut } from "./editor/proposal-context";
import { useMemo } from "react";
import { XIcon } from "lucide-react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { NativeSelect } from "@/components/ui/native-select";
import { PastePreviewRowsTable } from "@/components/estimates/PastePreviewRowsTable";
import type { PasteLaborRoleField } from "@/components/estimates/hooks/useEstimateClipboard";
import { plural } from "@/lib/text/plural";

export type PastePreviewDetectedFormat = "bdc" | "optima" | "generic" | null;

export type PastePreviewCellValue = string | number | boolean | null;

export type PastePreviewTargetFieldOption = {
  value: string;
  label: string;
  required?: boolean;
};

export type PastePreviewMappingEntry = {
  sourceColumn: string;
  targetField: string | null;
  targetOptions: PastePreviewTargetFieldOption[];
};

export type PastePreviewRow = {
  id: string;
  rowNumber: number;
  include: boolean;
  values: Record<string, PastePreviewCellValue>;
  invalidReasons: string[];
  /** v3 (sous-lot 2.8, règle 2) : valeurs interprétées qui seront écrites. */
  interpretation?: string[];
};

/** Rôle MO des lignes collées dans une v3 (règle de l'import OPTIMA, E17). */
export type PastePreviewLaborRole = PasteLaborRoleField & { onChange: (value: string) => void };

export type PastePreviewDialogProps = {
  isOpen: boolean;
  detectedFormat: PastePreviewDetectedFormat;
  proposalDestination?: string;
  mapping: PastePreviewMappingEntry[];
  rows: PastePreviewRow[];
  errors: string[];
  onMappingChange: (sourceColumn: string, targetField: string | null) => void;
  onToggleRow: (rowId: string, include: boolean) => void;
  onConfirm: () => void;
  onClose: () => void;
  laborRole?: PastePreviewLaborRole | null;
};

function getDetectedFormatBadge(
  detectedFormat: PastePreviewDetectedFormat
): { label: "BDC" | "OPTIMA" | "Générique"; variant: "success" | "info" | "neutral" } {
  if (detectedFormat === "bdc") {
    return {
      label: "BDC",
      variant: "success",
    };
  }

  if (detectedFormat === "optima") {
    return {
      label: "OPTIMA",
      variant: "info",
    };
  }

  return {
    label: "Générique",
    variant: "neutral",
  };
}

function uniqueRowsErrors(rows: PastePreviewRow[]) {
  const unique = new Set<string>();

  rows.forEach((row) => {
    row.invalidReasons.forEach((reason) => {
      const trimmed = reason.trim();
      if (trimmed.length > 0) {
        unique.add(trimmed);
      }
    });
  });

  return unique;
}

export function PastePreviewDialog({
  isOpen,
  detectedFormat,
  proposalDestination,
  mapping,
  rows,
  errors,
  onMappingChange,
  onToggleRow,
  onConfirm,
  onClose,
  laborRole = null,
}: Readonly<PastePreviewDialogProps>) {
  useProposalSaveShortcut(isOpen && proposalDestination !== undefined);
  const formatBadge = useMemo(
    () => getDetectedFormatBadge(detectedFormat),
    [detectedFormat]
  );

  const sourceColumns = useMemo(() => {
    if (mapping.length > 0) {
      return mapping.map((entry) => entry.sourceColumn);
    }

    const firstRow = rows[0];
    if (!firstRow) return [];
    return Object.keys(firstRow.values);
  }, [mapping, rows]);

  // Given the wide fixed width once the rows table is virtualized.
  const wideColumns = useMemo(
    () => new Set(mapping
      .filter((entry) => entry.targetField === "designation")
      .map((entry) => entry.sourceColumn)),
    [mapping]
  );

  const targetUsage = useMemo(() => {
    const usage = new Map<string, number>();

    mapping.forEach((entry) => {
      const target = entry.targetField?.trim();
      if (!target) return;
      const count = usage.get(target) ?? 0;
      usage.set(target, count + 1);
    });

    return usage;
  }, [mapping]);

  const duplicateTargets = useMemo(
    () => new Set(Array.from(targetUsage.entries())
      .filter(([, count]) => count > 1)
      .map(([target]) => target)),
    [targetUsage]
  );

  const includedRowsCount = useMemo(
    () => rows.filter((row) => row.include).length,
    [rows]
  );

  const includedInvalidRowsCount = useMemo(
    () =>
      rows.filter(
        (row) =>
          row.include &&
          row.invalidReasons.some((reason) => reason.trim().length > 0)
      ).length,
    [rows]
  );

  const hasErrors = errors.length > 0;
  const hasDuplicateMapping = duplicateTargets.size > 0;
  const showsInterpretation = useMemo(
    () => rows.some((row) => row.interpretation !== undefined),
    [rows]
  );
  const canConfirm =
    includedRowsCount > 0 && includedInvalidRowsCount === 0 && !hasErrors && !hasDuplicateMapping &&
    !laborRole?.blocking;

  const allRowsErrors = useMemo(() => uniqueRowsErrors(rows), [rows]);

  return (
    <Dialog
      closeOnOutsidePress={false}
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        size="full"
        className="sm:max-w-7xl"
        showCloseButton={false}
        data-testid="paste-preview-dialog"
      >
        <DialogHeader>
          <DialogTitle>Aperçu du collage</DialogTitle>
          {proposalDestination && <p>Destination : {proposalDestination}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={formatBadge.variant} size="sm">{formatBadge.label}</Badge>
            <DialogDescription className="text-xs">
              {includedRowsCount}/{plural(rows.length, "ligne incluse", "lignes incluses")}
            </DialogDescription>
          </div>
        </DialogHeader>
        <IconButton
          label="Fermer"
          icon={<XIcon aria-hidden="true" />}
          className="absolute top-3 right-3 sm:top-4 sm:right-4"
          tooltipSide="left"
          onClick={onClose}
          data-testid="paste-preview-dialog-close-button"
        />

        {hasErrors ? (
          <div className="space-y-2" data-testid="paste-preview-dialog-errors">
            {errors.map((error, index) => (
              <Alert key={`${error}-${index}`} variant="danger">
                {error}
              </Alert>
            ))}
          </div>
        ) : null}

        {hasDuplicateMapping ? (
          <Alert variant="danger" data-testid="paste-preview-dialog-duplicate-mapping-error">
            Deux colonnes visent le même champ. Corrigez la correspondance.
          </Alert>
        ) : null}

        {laborRole ? (
          <div className="flex flex-wrap items-center gap-4" data-testid="paste-preview-labor-role">
            <label htmlFor="paste-preview-labor-role-select" className="text-sm font-medium text-foreground">
              Rôle MO des lignes collées
            </label>
            <NativeSelect
              id="paste-preview-labor-role-select"
              size="sm"
              value={laborRole.value}
              onChange={(event) => laborRole.onChange(event.target.value)}
              data-testid="paste-preview-labor-role-select"
            >
              {laborRole.options.map((option) => (
                <option key={option.value || "choose"} value={option.value}>
                  {option.label}
                </option>
              ))}
            </NativeSelect>
            {laborRole.message ? (
              <p className={laborRole.blocking ? "text-xs text-danger" : "text-xs text-muted-foreground"}>
                {laborRole.message}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="grid gap-4 xl:grid-cols-[360px_1fr]">
          <section
            className="min-w-0 overflow-hidden rounded-control border border-border"
            data-testid="paste-preview-mapping-section"
            aria-labelledby="paste-preview-mapping-title"
          >
            <div className="border-b border-border px-4 py-4">
              <h3 id="paste-preview-mapping-title" className="text-sm font-semibold text-foreground">
                Mapping des colonnes
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Associez chaque colonne source à un champ cible.
              </p>
            </div>

            {mapping.length === 0 ? (
              <div className="px-4 py-6 text-sm text-muted-foreground" data-testid="paste-preview-mapping-empty">
                Aucun mapping à afficher.
              </div>
            ) : (
              <div
                className="table-scroll max-h-[430px]"
                data-testid="paste-preview-mapping-table"
                role="region"
                aria-labelledby="paste-preview-mapping-title"
                tabIndex={0}
              >
                <table className="register-table">
                  <thead>
                    <tr>
                      <th scope="col">Source</th>
                      <th scope="col">Cible</th>
                      <th scope="col">État</th>
                    </tr>
                  </thead>
                  <tbody>
                    {mapping.map((entry) => {
                      const currentTarget = entry.targetField ?? "";
                      const hasDuplicate =
                        currentTarget.trim().length > 0 &&
                        duplicateTargets.has(currentTarget.trim());

                      return (
                        <tr key={entry.sourceColumn}>
                          <td className="whitespace-normal">
                            <span className="font-medium text-foreground">
                              {entry.sourceColumn}
                            </span>
                          </td>
                          <td>
                            <NativeSelect
                              size="sm"
                              disabled={proposalDestination !== undefined}
                              value={currentTarget}
                              onChange={(event) =>
                                onMappingChange(
                                  entry.sourceColumn,
                                  event.target.value || null
                                )
                              }
                              aria-label={`Champ cible de la colonne ${entry.sourceColumn}`}
                              data-testid="paste-preview-mapping-select"
                            >
                              <option value="">Ignorer</option>
                              {entry.targetOptions.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                  {option.required ? " (requis)" : ""}
                                </option>
                              ))}
                            </NativeSelect>
                          </td>
                          <td>
                            {currentTarget.trim().length === 0 ? (
                              <Badge variant="neutral" size="sm">Ignorée</Badge>
                            ) : hasDuplicate ? (
                              <Badge variant="danger" size="sm">Doublon</Badge>
                            ) : (
                              <Badge variant="success" size="sm">Associée</Badge>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section
            className="min-w-0 overflow-hidden rounded-control border border-border"
            data-testid="paste-preview-rows-section"
            aria-labelledby="paste-preview-rows-title"
          >
            <div className="border-b border-border px-4 py-4">
              <h3 id="paste-preview-rows-title" className="text-sm font-semibold text-foreground">
                Aperçu des lignes
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                Incluez ou excluez les lignes avant import.
              </p>
            </div>

            {rows.length === 0 ? (
              <div className="px-4 py-6 text-sm text-muted-foreground" data-testid="paste-preview-rows-empty">
                Aucune ligne détectée.
              </div>
            ) : (
              <PastePreviewRowsTable
                rows={rows}
                sourceColumns={sourceColumns}
                wideColumns={wideColumns}
                showsInterpretation={showsInterpretation}
                onToggleRow={onToggleRow}
                measurementKey={mapping}
              />
            )}

            <div className="border-t border-border px-4 py-4 text-xs text-muted-foreground">
              {allRowsErrors.size === 0
                ? "Aucune erreur de validation détectée dans l'aperçu."
                : `${plural(allRowsErrors.size, "type d’erreur détecté", "types d’erreur détectés")} dans cet aperçu.`}
            </div>
          </section>
        </div>

        <DialogFooter className="sm:justify-between">
          <p className="text-sm text-muted-foreground">
            {includedInvalidRowsCount > 0
              ? `${plural(includedInvalidRowsCount, "ligne invalide encore incluse", "lignes invalides encore incluses")}.`
              : "Toutes les lignes incluses sont valides."}
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
            <Button
              variant="outline"
              size="lg"
              onClick={onClose}
              data-testid="paste-preview-dialog-cancel-button"
            >
              Annuler
            </Button>
            <Button
              size="lg"
              onKeyDown={event => {
                if (proposalDestination !== undefined && event.key === "Enter") event.preventDefault();
              }}
              onClick={onConfirm}
              disabled={!canConfirm}
              data-testid="paste-preview-dialog-confirm-button"
            >
              Confirmer l&apos;import
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
