"use client";

import Link from "next/link";

import { TemplateActionMenu } from "@/components/estimates/TemplateActionMenu";
import { EmptyState } from "@/components/layout/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { RegisterTableScroll } from "@/components/ui/register-card";
import type { EstimateTemplateSummary } from "@/lib/estimates/templates-client";
import { formatDay } from "@/lib/format/fr";

type TemplateLibraryTableProps = {
  templates: EstimateTemplateSummary[];
  /** The search that left nothing, when there is one. */
  searched: boolean;
  busyTemplateId: string | null;
  onRename: (template: EstimateTemplateSummary) => void;
  onDuplicate: (template: EstimateTemplateSummary) => void;
  onDelete: (template: EstimateTemplateSummary) => void;
};

export function TemplateLibraryTable({
  templates,
  searched,
  busyTemplateId,
  onRename,
  onDuplicate,
  onDelete,
}: TemplateLibraryTableProps) {
  if (templates.length === 0) {
    return searched ? (
      <EmptyState variant="plain" title="Aucun modèle ne correspond" />
    ) : (
      <EmptyState
        variant="plain"
        title="Aucun modèle"
        description="Depuis un chiffrage : « Plus d’actions », puis « Sauvegarder comme modèle »."
        action={<Link href="/dashboard/estimates/list" className={buttonVariants({ variant: "outline" })}>Voir les chiffrages</Link>}
      />
    );
  }
  return (
    <RegisterTableScroll label="Modèles de chiffrage" className="register-table-frame">
      <table className="register-table" data-register="synthese" data-rows="airy">
        <thead>
          <tr>
            <th scope="col">Nom</th>
            <th scope="col" data-fold-below="48">Description</th>
            <th scope="col" data-figure>Lignes</th>
            <th scope="col">Créé le</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {templates.map((template) => {
            const description = template.description?.trim();
            return (
              <tr key={template.id}>
                <td className="font-medium text-foreground">
                  {template.name}
                  {description ? (
                    <p data-unfold-below="48" className="text-xs font-normal text-muted-foreground">{description}</p>
                  ) : null}
                </td>
                <td data-fold-below="48" className="max-w-96 text-foreground-secondary">
                  <OneLine>{description || "—"}</OneLine>
                </td>
                <td data-figure>{template.itemCount}</td>
                <td className="typo-data whitespace-nowrap">{formatDay(template.createdAt)}</td>
                <td className="text-end">
                  <TemplateActionMenu
                    itemName={template.name}
                    disabled={busyTemplateId === template.id}
                    onRename={() => onRename(template)}
                    onDuplicate={() => onDuplicate(template)}
                    onDelete={() => onDelete(template)}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </RegisterTableScroll>
  );
}
