"use client";

import { LayoutTemplateIcon } from "lucide-react";

import { TemplateActionMenu } from "@/components/estimates/TemplateActionMenu";
import reading from "@/components/estimates/estimate-reading.module.css";
import { EmptyTableRow } from "@/components/layout/empty-state";
import type { EstimateTemplateSummary } from "@/lib/estimates/templates-client";

type TemplateLibraryTableProps = {
  templates: EstimateTemplateSummary[];
  busyTemplateId: string | null;
  onRename: (template: EstimateTemplateSummary) => void;
  onDuplicate: (template: EstimateTemplateSummary) => void;
  onDelete: (template: EstimateTemplateSummary) => void;
};

function formatDate(dateIso: string) {
  const parsed = new Date(dateIso);
  if (Number.isNaN(parsed.getTime())) return "-";
  const day = String(parsed.getDate()).padStart(2, "0");
  const month = String(parsed.getMonth() + 1).padStart(2, "0");
  const year = parsed.getFullYear();
  return `${day}/${month}/${year}`;
}

export function TemplateLibraryTable({
  templates,
  busyTemplateId,
  onRename,
  onDuplicate,
  onDelete,
}: TemplateLibraryTableProps) {
  return (
    <div
      className={reading.libraryViewport}
      role="region"
      aria-label="Modèles de chiffrage"
      tabIndex={0}
    >
      <table className={reading.libraryTable} role="table">
        <thead role="rowgroup">
          <tr role="row">
            <th scope="col" role="columnheader">Nom</th>
            <th scope="col" role="columnheader">Description</th>
            <th scope="col" role="columnheader">Lignes</th>
            <th scope="col" role="columnheader">Créé le</th>
            <th scope="col" role="columnheader">Actions</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {templates.length === 0 ? (
            <EmptyTableRow
              colSpan={5}
              icon={<LayoutTemplateIcon />}
              title="Aucun modèle disponible"
              description="Enregistrez une version de chiffrage comme modèle pour la retrouver ici."
            />
          ) : (
            templates.map((template) => (
              <tr key={template.id} className={reading.libraryRow} role="row">
                <td role="cell">
                  <div className="font-semibold text-foreground">{template.name}</div>
                </td>
                <td role="cell" className="text-foreground-secondary">
                  {template.description?.trim() || "-"}
                </td>
                <td role="cell" className="tabular-nums" data-label="Lignes">{template.itemCount}</td>
                <td role="cell" data-label="Créé le" className="whitespace-nowrap">{formatDate(template.createdAt)}</td>
                <td role="cell">
                  <TemplateActionMenu
                    itemName={template.name}
                    disabled={busyTemplateId === template.id}
                    onRename={() => onRename(template)}
                    onDuplicate={() => onDuplicate(template)}
                    onDelete={() => onDelete(template)}
                  />
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}
