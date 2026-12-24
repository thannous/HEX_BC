"use client";

import type { MouseEvent, ReactNode } from "react";
import { ArrowRight } from "lucide-react";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Badge } from "@/components/ui/badge";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { NotFilled } from "@/components/ui/not-filled";
import { NumberedItems, type NumberedItem } from "@/components/ui/numbered-items";
import { OneLine } from "@/components/ui/one-line";
import { Button } from "@/components/ui/button";
import { RegisterCard, RegisterCardNote, RegisterTableScroll } from "@/components/ui/register-card";
import { registerColumnTells } from "@/components/ui/register-columns";
import { StackedBar, StackedBarSwatch } from "@/components/ui/stacked-bar";
import { StateSign } from "@/components/ui/state-sign";
import { type AffaireIntakeWorkspaceMissingPiece } from "@/lib/affaires/intake";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import {
  registerKindLabel, buildAffaireRegisterHubHref, isEarlierBriefAssumption, type AffaireRegisterEntry, type AffaireRegisterSummary,
} from "@/lib/affaires/register";
import type { AffaireOverviewTab, AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";
import { affaireSectionHref } from "@/lib/affaires/sections";
import type { AffaireHubMarginCardData } from "@/lib/affaires/server";
import { dossierLabels, savedCategory, dossierDocumentState } from "@/lib/affaires/document-triage";
import { estimateStatusLabel } from "@/lib/estimates/status";
import { formatEUR } from "@/lib/money";

import { PIECE_STATES } from "./AffaireDossierOverview";
import { missingPricesLabel } from "./missing-prices";
import { keptDocuments, type OverviewVersion } from "./AffaireOverview.model";

const MARGIN = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** The pieces the overview lists; the dossier holds the others. */
const VISIBLE_PIECES = 5;
/** The register's points the overview lists one by one, a few more when that many block; the register holds the others. */
const VISIBLE_POINTS = 3;
const VISIBLE_BLOCKING_POINTS = 5;

/** A name without its case, accents and punctuation: « plb-01-rdc » is already said by « PLB-01-RDC.pdf ». */
const plainName = (value: string) => value.normalize("NFD").toLowerCase().replace(/[^a-z0-9]/g, "");

const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** A link to a section of the affaire: a real address, switched in place by a plain click. */
export function SectionLink({ projectId, section, onSelect, className = "journey-text-action", children }: {
  projectId: string;
  section: AffaireWorkbenchSection;
  onSelect?: (section: AffaireWorkbenchSection) => void;
  className?: string;
  children: ReactNode;
}) {
  return <a className={className} href={affaireSectionHref(projectId, section)} onClick={(event) => {
    // The hub may have switched the section already, from its own handling of such addresses.
    if (!onSelect || event.defaultPrevented || !plainClick(event)) return;
    event.preventDefault();
    onSelect(section);
  }}>{children}</a>;
}

/**
 * The address that opens a piece of the dossier in its drawer, from the overview: the drawer opens over the overview
 * (`view`), on the tab it was opened from (`tab`), which stay once it closes.
 */
export function pieceHref(projectId: string, documentId: string, tab: AffaireOverviewTab = "avancement") {
  const query = new URLSearchParams({ view: "overview" });
  if (tab !== "avancement") query.set("tab", tab);
  query.set("intakeDocument", documentId);
  return `/dashboard/affaires/${projectId}?${query}#intake`;
}

/**
 * A link of the overview: an anchor of the affaire page stays a plain link (the page hears the new hash); any other
 * address goes through the application's router, the page and the shell kept, never a whole reload.
 */
export function OverviewLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return href.startsWith("#") ? <a className={className} href={href}>{children}</a> : <Link className={className} href={href}>{children}</Link>;
}

/**
 * The current version's total: its figure, and where the margin is shown to this member (expert mode), its split into
 * the dry cost and the margin, read from the margin analysis of that very version. No version, no line: a dash.
 */
export function OverviewTotalCard({ version, lineCount, marginPercent, marginAnalysis, provisional, missingPrices }: {
  provisional: boolean;
  missingPrices: number;
  version: OverviewVersion | null;
  lineCount: number;
  /** Given only where the page shows the margin. */
  marginPercent: number | null;
  marginAnalysis?: AffaireHubMarginCardData | null;
}) {
  const priced = version && (version.totalHtCents !== 0 || lineCount > 0);
  const analysis = marginPercent !== null && marginAnalysis && "global" in marginAnalysis && marginAnalysis.currentVersionId === version?.id
    ? marginAnalysis.global : null;
  const label = version ? `Total HT${provisional ? " provisoire" : ""} · V${version.versionNumber} ${estimateStatusLabel(version.status).toLowerCase()}` : "Total HT";
  const notes = [
    missingPrices > 0 ? missingPricesLabel(missingPrices) : null,
    // A margin read while purchase prices are missing would be wrong: a dash beside their count.
    !analysis && marginPercent !== null ? `Marge ${missingPrices > 0 ? "—" : `${MARGIN.format(marginPercent)} %`}` : null,
  ].filter(Boolean).join(" · ");
  const margin = analysis ? Math.max(0, analysis.marginEurCents) : 0;
  return (
    <RegisterCard aria-label="Total HT" className="gap-4">
      <KeyFigure label={label} value={priced ? formatEUR(version.totalHtCents) : null}
        note={!version ? "Aucun devis pour l’instant" : !priced ? "Aucune ligne chiffrée"
          : notes || undefined} />
      {priced && analysis && missingPrices > 0 ? <DefinitionList items={[
        { term: "Déboursé sec", value: <NotFilled label="Non calculé" /> },
        { term: "Marge", value: <NotFilled label="Non calculée" /> },
      ]} /> : priced && analysis ? <>
        <StackedBar label="Répartition du total HT" segments={[
          { value: analysis.costCents, tone: "ink", label: "Déboursé sec", valueText: formatEUR(analysis.costCents) },
          { value: margin, tone: "soft", label: "Marge", valueText: formatEUR(analysis.marginEurCents) },
        ]} />
        <DefinitionList items={[
          { term: <span className="inline-flex items-center gap-2"><StackedBarSwatch tone="ink" />Déboursé sec</span>, value: formatEUR(analysis.costCents) },
          { term: <span className="inline-flex items-center gap-2"><StackedBarSwatch tone="soft" />Marge</span>,
            value: `${formatEUR(analysis.marginEurCents)} · ${MARGIN.format(marginPercent ?? 0)} %` },
        ]} />
      </> : null}
    </RegisterCard>
  );
}

/** The one severity a point's tag says: every point of the list is to decide, only what blocks stands out. */
export const BLOCKING_TAG = <Badge variant="danger">Bloquant</Badge>;

const entryRank = (entry: AffaireRegisterEntry) =>
  entry.severity === "critical" ? 0 : entry.status === "clarify_with_client" || entry.severity === "warning" ? 1 : 2;

/** The register's open points, the blocking ones first: each its own item, with its source and its place in the register. */
export function registerPoints(projectId: string, entries: readonly AffaireRegisterEntry[], missingCategories: readonly AffaireIntakeWorkspaceMissingPiece[], assumptions?: readonly string[]) {
  const detectedLabels = new Map(missingCategories.map(({ code, label }) => [code, label]));
  const open = entries.filter((entry) => entry.status === "open" || entry.status === "clarify_with_client")
    // The intake also syncs undetected categories to the register. Keep explicitly reviewed points in the overview.
    .filter((entry) => !(entry.kind === "missing_piece" && entry.originKind === "system" && entry.status === "open"
      && entry.severity !== "critical" && !entry.severityDecision && !entry.followUp
      && !entry.continuationDecision && !entry.clientClarificationRequest && !entry.revalidationRequest
      && entry.code && detectedLabels.get(entry.code) === entry.text))
    .sort((left, right) => entryRank(left) - entryRank(right));
  const blocking = open.filter((entry) => entry.severity === "critical").length;
  const shown = open.slice(0, Math.max(VISIBLE_POINTS, Math.min(blocking, VISIBLE_BLOCKING_POINTS)));
  const items: NumberedItem[] = shown.map((entry) => {
    // What it is, unless its title says it (« DPGF manquant » needs no « Pièce manquante »), and where it holds.
    const nature = isEarlierBriefAssumption(entry, assumptions) ? "Hypothèse antérieure · à comparer au brief"
      : [entry.kind !== "missing_piece" && registerKindLabel(entry), entry.scopeType !== "project" && entry.scopeLabel].filter(Boolean).join(" · ");
    const source = entry.sourceDocumentId && entry.sourceFileName ? { id: entry.sourceDocumentId, name: entry.sourceFileName } : null;
    return {
      id: `register-${entry.id}`,
      title: entry.text,
      href: `${buildAffaireRegisterHubHref({ projectId, status: entry.status, severity: entry.severity, focusEntryId: entry.id })}#register`,
      tag: entry.severity === "critical" ? BLOCKING_TAG : undefined,
      // What it is and its source, on one line; the title leads to the register.
      action: nature || source ? <div className="affaire-point-actions">
        {nature ? <span className="text-muted-foreground">{nature}</span> : null}
        {source ? <a className="journey-text-action affaire-point-source" href={pieceHref(projectId, source.id)}>
          <OneLine>{source.name}</OneLine>
        </a> : null}
      </div> : undefined,
    };
  });
  return {
    items, openCount: open.length,
    hasOpenMissingPiece: open.some((entry) => entry.kind === "missing_piece"),
    /** The listed points by what the register's summaries count: its critical open points, its client clarifications. */
    listedCounts: {
      critical: shown.filter((entry) => entry.status === "open" && entry.severity === "critical").length,
      clarify: shown.filter((entry) => entry.status === "clarify_with_client").length,
    },
  };
}

/**
 * A register summary (« 2 points critiques à arbitrer ») the listed points already say one by one: every point it counts
 * is listed. The register is read by its latest changes, so a point it counts may be outside the entries read: the
 * summary then stays, with its own words and its filtered way into the register.
 */
export function registerSummaryListed(id: string, summary: AffaireRegisterSummary | null, listed: ReturnType<typeof registerPoints>) {
  if (!summary) return false;
  switch (id) {
    case "register-critical": return listed.listedCounts.critical >= summary.criticalOpenCount;
    case "register-clarify": return listed.listedCounts.clarify >= summary.clarifyWithClientCount;
    // The card's foot leads to all of them, with their count, as soon as it lists one.
    case "register-open": return listed.items.length > 0;
    default: return false;
  }
}

/** « Points à traiter »: its points, and the way to all of them. */
export function OverviewPointsCard({ items, unavailable, footer }: {
  items: NumberedItem[];
  /** The register could not be read: say so rather than « none ». */
  unavailable: boolean;
  footer?: ReactNode;
}) {
  return (
    <RegisterCard title="Points à traiter" footer={footer}>
      {items.length > 0 ? <div className="affaire-points"><NumberedItems label="Points à traiter" items={items} /></div>
        : <RegisterCardNote flush={false} className="border-t-0">{unavailable ? "Le registre n’a pas pu être lu." : "Aucun point ouvert dans le registre."}</RegisterCardNote>}
    </RegisterCard>
  );
}

/** The import the estimate's lines come from: its file by name, and when it was imported. */
export type OverviewImportedDpgf = { filename: string; importedAt: string };

/**
 * « Pièces »: the dossier's first pieces as a register table, each opening in the documents' drawer. The DPGF the
 * estimate's lines already come from is not offered again: « Chiffrage » keeps its import.
 */
export function OverviewPiecesCard({ projectId, documents, onSelectSection, onImport, importedDpgf = null }: {
  importedDpgf?: OverviewImportedDpgf | null;
  onImport?: (id: string) => void;
  projectId: string;
  documents: AffaireIntakeWorkspace["documents"] | null;
  onSelectSection?: (section: AffaireWorkbenchSection) => void;
}) {
  const kept = keptDocuments(documents);
  // Known by its name alone: a second piece of that name, or one classed since the import, may be a newer DPGF.
  const sameName = kept.filter((document) => document.fileName === importedDpgf?.filename);
  const importedId = importedDpgf && sameName.length === 1 &&
    !(Date.parse(sameName[0].classificationUpdatedAt ?? "") > Date.parse(importedDpgf.importedAt)) ? sameName[0].documentId : null;
  const pieces = kept.map((document) => {
    const identity = document.extractedMetadata.planRevisionProof?.identity ?? null;
    return {
      document, type: dossierLabels[savedCategory(document)], state: dossierDocumentState(document),
      reference: identity?.number ?? null, index: identity?.revision ?? null,
      importable: Boolean(onImport) && document.documentId !== importedId && document.driveSource?.connectionAvailable !== false && document.detectedCategory === "dpgf"
        && document.uploadStatus === "uploaded" && document.classificationStatus === "classified",
    };
  });
  // The pieces that ask for something come first: the short list never hides one behind « Tout le dossier ».
  const settled = (piece: typeof pieces[number]) => piece.state === "valid" && !piece.importable;
  const rows = [...pieces.filter((piece) => !settled(piece)), ...pieces.filter(settled)].slice(0, VISIBLE_PIECES);
  // A column every line of which says the same tells nothing: « Validé » shows only beside a piece that is not.
  const showType = registerColumnTells(rows.map((row) => row.type), () => true);
  const showIndex = registerColumnTells(rows.map((row) => row.index));
  const showState = rows.some((row) => row.state !== "valid");
  const showImport = rows.some((row) => row.importable);
  return (
    <RegisterCard title="Pièces" flush
      actions={<SectionLink projectId={projectId} section="dossier" onSelect={onSelectSection}>
        Tout le dossier{kept.length > rows.length ? ` (${kept.length})` : ""}<ArrowRight size={14} aria-hidden="true" />
      </SectionLink>}>
      {rows.length > 0 ? <RegisterTableScroll label="Pièces de l'affaire" className="register-table-frame">
        <table className="register-table affaire-overview-pieces" data-register="synthese" aria-label="Pièces de l'affaire">
          <thead className={showType || showIndex || showState ? undefined : "sr-only"}>
            <tr>
              <th scope="col">Pièce</th>
              {showType ? <th scope="col" className="affaire-piece-type">Type</th> : null}
              {showIndex ? <th scope="col" className="affaire-piece-index">Indice</th> : null}
              {showState ? <th scope="col" className="affaire-piece-status">État</th> : null}
              {showImport ? <th scope="col" className="affaire-piece-import"><span className="sr-only">Action</span></th> : null}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ document, type, reference, index, state, importable }) => {
              const word = PIECE_STATES[state];
              return (
                <tr key={document.documentId}>
                  <th scope="row">
                    <a className="affaire-overview-piece" href={pieceHref(projectId, document.documentId)}>
                      {reference && !plainName(document.fileName).includes(plainName(reference)) ? <span className="typo-data">{reference}</span> : null}
                      <OneLine>{document.fileName}</OneLine>
                    </a>
                  </th>
                  {showType ? <td>{type}</td> : null}
                  {showIndex ? <td className="typo-data">{index ?? "—"}</td> : null}
                  {showState ? <td data-tone={word.sign === "blocking" ? "danger" : undefined} className="affaire-overview-piece-state">
                    <StateSign kind={word.sign} />{word.label}
                  </td> : null}
                  {showImport ? <td>
                    {importable ? <Button type="button" variant="link" size="sm" className="font-medium text-primary underline pointer-coarse:min-h-11"
                      onClick={() => onImport?.(document.documentId)}>Importer cette DPGF</Button> : null}
                  </td> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </RegisterTableScroll> : <RegisterCardNote>{documents === null ? "Le dossier n’a pas pu être lu." : "Aucune pièce reçue pour l’instant."}</RegisterCardNote>}
    </RegisterCard>
  );
}
