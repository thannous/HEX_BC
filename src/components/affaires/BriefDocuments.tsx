"use client";

import { ClientRequestNotice } from "./ClientRequestNotice";
import { documentReading, readingLabels } from "@/lib/affaires/document-reading";
import { dossierLabels, savedCategory } from "@/lib/affaires/document-triage";
import { useId, useMemo, useState, type ReactNode } from "react";
import { FileTextIcon } from "lucide-react";
import type { ScopeDetails } from "./brief-scope-display";
import { InfoPopover } from "@/components/ui/info-popover";
import { Disclosure } from "@/components/ui/disclosure";
import { Button } from "@/components/ui/button";
import { briefDocumentRows, type BriefDocumentRow } from "@/lib/affaires/brief-documents";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import type { AffaireIntakeBriefDraft, AffaireIntakeBriefSource } from "@/lib/affaires/intake";

export function buildBriefSourceHref(projectId: string, source: AffaireIntakeBriefSource) {
  const params = new URLSearchParams({
    intakeDocument: source.sourceDocumentId,
    briefBlock: source.blockKey,
    briefEntry: String(source.entryIndex),
  });
  return `/dashboard/affaires/${projectId}?${params.toString()}#intake`;
}

function pieceCount(count: number) {
  return `${count} pièce${count === 1 ? "" : "s"}`;
}

function DocumentLine({ row, projectId, lot, duplicate, scopeDetails }: {
  scopeDetails?: ScopeDetails;
  row: BriefDocumentRow;
  projectId: string;
  lot?: string;
  duplicate: boolean;
}) {
  const name = duplicate ? `${row.name} - copie ${row.id.slice(-8)}` : row.name;
  const details = scopeDetails?.get(row.id);
  const evidence = lot ? row.lots.get(lot) : undefined;
  const source = evidence?.source ?? row.inventorySource ?? row.finding;
  const href = source ? buildBriefSourceHref(projectId, source)
    : `/dashboard/affaires/${projectId}?intakeDocument=${encodeURIComponent(row.id)}&briefBlock=received_pieces#intake`;
  const origin = evidence?.origin === "constat" ? "Selon le constat"
    : evidence?.origin === "détection" ? "Lot détecté" : undefined;
  return (
    <li className="brief-file-line">
      <div>
        {row.available ? <a href={href}><FileTextIcon size={16} aria-hidden="true" /><span>{name}</span></a>
          : <span>{name} - indisponible</span>}
        {row.document && <small>
          {dossierLabels[savedCategory(row.document)]} - {row.document.classificationSource === "manual" || row.document.manuallyOverriddenAt
            ? "Classement manuel" : "Classement proposé"} - {readingLabels[documentReading(row.document)]}
        </small>}
        {!lot && row.otherLots.length > 0 && <small>{[...new Set(row.otherLots)].join(", ")}</small>}
      </div>
      <div className="brief-file-role" data-view={row.view}>
        <span><span className="sr-only">Rôle indicatif - </span>{!lot && row.otherLots.length ? "Coordination uniquement" : row.role}
          <span className="block font-medium">{row.finding ? "Source de constats" : "Aucun constat cité"}</span>
        </span>
        {(details || origin) && <InfoPopover
          label={details ? `Détails de ${name}` : `Origine du rattachement de ${name} à ${lot}`}
          title={details ? "Constats sur la pièce" : origin ?? name} className="size-7 sm:size-7">
          {origin && (!details || evidence?.origin === "détection") && (evidence?.origin === "constat" ? "Ce lot est cité dans un constat associé à la pièce."
            : "Ce lot a été détecté dans la pièce.")}
          {details?.map(({ text, source }) => (
            <div className="wrap-anywhere" key={source.entryIndex}>
              <p>{text}</p>
              {row.available && <a className="brief-text-action" href={buildBriefSourceHref(projectId, source)}>Ouvrir la pièce</a>}
            </div>
          ))}
        </InfoPopover>}
      </div>
    </li>
  );
}

const pageSize = 12;

function LotGroup({ label, rows, projectId, duplicates, kind = "lot", single = false, scopeDetails }: {
  scopeDetails?: ScopeDetails;
  single?: boolean;
  label: string;
  rows: BriefDocumentRow[];
  projectId: string;
  duplicates: Set<string>;
  kind?: "lot" | "outside" | "unassigned" | "context";
}) {
  const [limit, setLimit] = useState(pageSize);
  return (
    <Disclosure defaultOpen className="brief-lot" data-kind={kind}
      label={<strong className="wrap-anywhere font-semibold">{label}</strong>} count={single ? undefined : pieceCount(rows.length)}
      contentClassName="border-0 pt-0 pb-1 ps-6">
      {rows.length ? (
        <ul aria-label={label}>
          {rows.slice(0, limit).map(row =>
            <DocumentLine key={row.id} projectId={projectId} row={row} scopeDetails={scopeDetails}
              lot={kind === "lot" ? label : undefined} duplicate={duplicates.has(row.name)} />)}
        </ul>
      ) : <p className="brief-empty-text">Aucune pièce associée à ce lot.</p>}
      {rows.length > limit && <Button variant="link" size="sm" type="button"
        onClick={() => setLimit(limit + pageSize)}>Afficher la suite ({limit} sur {rows.length})</Button>}
    </Disclosure>
  );
}

export function BriefDocuments({ projectId, draft, documents, proposedLot, inventory, scopeDetails }: {
  scopeDetails?: ScopeDetails;
  projectId: string;
  draft: AffaireIntakeBriefDraft;
  documents?: readonly DossierDocument[];
  proposedLot?: string;
  inventory?: ReactNode;
}) {
  const titleId = useId();
  const { labels, rows, coordination } = useMemo(
    () => briefDocumentRows(draft, documents, proposedLot), [draft, documents, proposedLot]
  );
  const byLot = new Map<string, BriefDocumentRow[]>(labels.map(label => [label, []]));
  const unassigned: BriefDocumentRow[] = [];
  const outside: BriefDocumentRow[] = [];
  const context: BriefDocumentRow[] = [];
  const names = new Set<string>();
  const duplicates = new Set<string>();
  let shared = false;
  for (const row of rows) {
    if (names.has(row.name)) duplicates.add(row.name);
    names.add(row.name);
    if (!row.lots.size) {
      if (row.context) context.push(row);
      else if (row.otherLots.length) outside.push(row);
      else unassigned.push(row);
    }
    if (row.lots.size > 1) shared = true;
    for (const label of row.lots.keys()) byLot.get(label)?.push(row);
  }
  const attached = rows.length - unassigned.length - outside.length - context.length;
  const single = Boolean(inventory) && labels.length === 1 && attached === rows.length && rows.length === draft.receivedPieces.length;
  const counts = [
    pieceCount(attached) + (attached === 1 ? " rattachée" : " rattachées"),
    context.length > 0 && context.length + " de contexte ou de référence",
    unassigned.length > 0 && `${unassigned.length} sans lot`,
    outside.length > 0 && `${outside.length} hors lots retenus`,
  ].filter(Boolean);
  return (
    <section className="brief-files" aria-labelledby={titleId}>
      <ClientRequestNotice projectId={projectId} documents={documents}
        cited={rows.some(row => row.document?.clientRequest && row.finding)} />
      <div className="brief-lots-heading">
        <h4 id={titleId} className="sr-only">Pièces et rôles par lot</h4>
        {inventory}
        {coordination.length > 0 && <Disclosure className="basis-full" label="Coordination uniquement" count={coordination.length}>
          <p className="wrap-anywhere text-sm text-muted-foreground">{coordination.join(" - ")}</p>
        </Disclosure>}
      </div>
      {(shared || context.length > 0 || outside.length > 0 || unassigned.length > 0 || !inventory) && rows.length > 0 &&
        <p className="brief-empty-text">{counts.join(" - ")}</p>}
      {!labels.length && <p className="brief-empty-text">Précisez le numéro et le nom du lot.</p>}
      {[...byLot].map(([label, files]) => <LotGroup key={label} label={label} single={single}
        rows={files} projectId={projectId} duplicates={duplicates} scopeDetails={scopeDetails} />)}
      {context.length > 0 && <LotGroup kind="context" label="Contexte et références"
        rows={context} projectId={projectId} duplicates={duplicates} scopeDetails={scopeDetails} />}
      {unassigned.length > 0 && <LotGroup kind="unassigned" label="Sans lot identifié"
        rows={unassigned} projectId={projectId} duplicates={duplicates} scopeDetails={scopeDetails} />}
      {outside.length > 0 && <LotGroup kind="outside" label="Hors lots retenus"
        rows={outside} projectId={projectId} duplicates={duplicates} scopeDetails={scopeDetails} />}
      {shared && <p className="brief-empty-text">
        Une pièce commune compte une seule fois.
      </p>}
    </section>
  );
}
