"use client";

import { useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import { EmptyState } from "@/components/layout/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/ui/chips";
import { Input } from "@/components/ui/input";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AFFAIRE_INTAKE_AWAITING_LAUNCH_LABEL, isAffaireIntakeDocumentAwaitingLaunch } from "@/lib/affaires/intake";
import { dossierLabels, savedCategory } from "@/lib/affaires/document-triage";
import { formatFileSize } from "@/lib/file-validation";
import { plural } from "@/lib/text/plural";
import { IntakeDocumentCard, type IntakeDocumentData } from "./IntakeDocumentCard";

export function IntakeDocumentTable({ documents, projectId, onRefresh, canManage, focusDocumentId }: {
  documents: IntakeDocumentData[]; projectId: string; onRefresh: () => void; canManage: boolean; focusDocumentId?: string | null;
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [opened, setOpened] = useState<string | null>(null);
  const selected = documents.find((document) => document.documentId === opened);
  const filtered = documents.filter((document) => (filter === "all" || savedCategory(document) === filter) && document.fileName.toLocaleLowerCase("fr").includes(search.toLocaleLowerCase("fr")));
  const hasDriveLinks = documents.some((document) => document.driveSource);
  const counts = new Map<string, number>();
  documents.forEach((document) => counts.set(savedCategory(document), (counts.get(savedCategory(document)) ?? 0) + 1));
  const fact = `${plural(documents.length, "pièce")} · ${!hasDriveLinks ? "Copies dans l’affaire" : documents.every((document) => document.driveSource) ? "Liens Google Drive" : "Copies et liens Drive"}`;
  return <RegisterCard flush title="Dossier documentaire" headingLevel={3} fact={fact}
    footer={<p className="text-xs text-muted-foreground">{hasDriveLinks ? "Pièces Google Drive : l’affaire garde un lien, le fichier reste dans Drive." : "Les fichiers déposés sont conservés dans l’affaire."}</p>}>
    <div className="flex flex-wrap items-center justify-between gap-4 px-6 pb-4">
      <ChoiceChips variant="filter" label="Catégories documentaires" value={filter} onValueChange={setFilter}
        options={[{ value: "all", label: "Tous", count: documents.length },
          ...[...counts].map(([category, count]) => ({ value: category, label: dossierLabels[category as keyof typeof dossierLabels], count }))]} />
      <Input type="search" className="w-full sm:w-64" aria-label="Rechercher une pièce" placeholder="Nom du fichier…" value={search} onChange={(event) => setSearch(event.target.value)} />
    </div>
    <RegisterTableScroll label="Pièces du dossier">
      <table className="register-table" data-register="atelier">
        <thead><tr>
          <th scope="col">Document</th><th scope="col">Catégorie</th><th scope="col">Source</th><th scope="col">État</th>
          <th scope="col" data-figure>Taille</th><th scope="col"><span className="sr-only">Détails</span></th>
        </tr></thead>
        <tbody>{filtered.map((document) => {
          const waiting = isAffaireIntakeDocumentAwaitingLaunch(document);
          const toConfirm = document.detectedCategory === "a_classer" || document.confidence < .65;
          const focused = focusDocumentId === document.documentId;
          return <tr key={document.documentId} data-document-id={document.documentId} data-highlighted={focused ? "true" : undefined} data-selected={focused ? "" : undefined}>
            <th scope="row"><Button type="button" variant="link" className="h-auto min-w-44 justify-start text-left whitespace-normal wrap-anywhere" onClick={() => setOpened(document.documentId)}>{document.fileName}</Button></th>
            <td className="whitespace-nowrap">{dossierLabels[savedCategory(document)]}</td>
            <td>
              <span className="whitespace-nowrap text-muted-foreground">{document.driveSource ? "Lien Google Drive" : "Dépôt local"}</span>
              {document.driveSource?.folderName && <span className="block text-xs text-muted-foreground">{document.driveSource.folderName}</span>}
            </td>
            <td><Badge size="sm" variant={waiting ? "neutral" : toConfirm ? "warning" : "success"}>{waiting ? AFFAIRE_INTAKE_AWAITING_LAUNCH_LABEL : document.confidence === 0 && !document.issues.length ? "En cours" : toConfirm ? "À confirmer" : "Classé"}</Badge></td>
            <td data-figure>{document.sizeBytes === undefined ? "—" : formatFileSize(document.sizeBytes)}</td>
            <td><Button type="button" variant="ghost" size="icon-sm" aria-label={`Détails de ${document.fileName}`} onClick={() => setOpened(document.documentId)}><ChevronRightIcon aria-hidden="true" /></Button></td>
          </tr>;
        })}</tbody>
      </table>
    </RegisterTableScroll>
    {filtered.length === 0 && <EmptyState variant="plain" title="Aucune pièce ne correspond à cette sélection" />}
    <Dialog open={Boolean(selected)} onOpenChange={(open) => { if (!open) setOpened(null); }}><DialogContent size="lg"><DialogHeader><DialogTitle>Document et provenance</DialogTitle></DialogHeader>{selected && <IntakeDocumentCard document={selected} projectId={projectId} canManage={canManage} onReclassified={onRefresh} />}</DialogContent></Dialog>
  </RegisterCard>;
}
