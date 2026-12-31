import type { AffaireIntakeBriefDraft, AffaireIntakeBriefSource } from "./intake";
import { briefLotKeyFor, briefLotLabels } from "./brief-lots";
import { isDocumentUse, savedCategory, type DossierDocument } from "./document-triage";
import { drawingPurpose, type DrawingKind } from "../takeoff/drawing-view";

const planRoles = {
  implantation: "Mesure sur plan",
  synoptique: "Recoupement sans cumul",
  coupe: "Contrôle des hauteurs",
  detail: "Contrôle des cotes",
  mixte: "Rôles à préciser par vue",
  autre: "Rôle à préciser",
} satisfies Record<DrawingKind, string>;

const usable = (file: DossierDocument) => !file.isBeingDeleted && (!file.uploadStatus || file.uploadStatus === "uploaded");

export function documentRole(document?: DossierDocument): { role: string; view?: DrawingKind } {
  if (!document) return { role: planRoles.autre, view: "autre" };
  const category = savedCategory(document);
  if (category !== "plans") return { role: {
    cctp: "Prescriptions techniques", dpgf: "Postes à chiffrer", bpu_dqe: "Prix et quantités de référence",
    commercial_quote: "Offre commerciale", accepted_quote: "Devis accepté",
    planning: "Dates et enchaînement des travaux", methodology: "Contraintes de pose",
    reference_estimate: "Comparaison des prix historiques",
    reglement: "Règles de consultation", annexes: "Document complémentaire",
    emails: "Échanges et précisions", a_classer: planRoles.autre,
  }[category] };

  const view = document.extractedMetadata.drawingView;
  const manual = view?.manual && view.kind !== "mixte";
  const mixed = view?.scaleSheets?.sheets.length || view?.pages?.some(page => page.kind !== view.kind);
  const kind = manual ? view.kind : mixed ? "mixte"
    : drawingPurpose({ document_name: document.fileName, drawing_view: view }, 1);
  const role = planRoles[kind ?? "autre"];
  return { role: document.extractedMetadata.drawingPartial ? role + " - lecture partielle" : role, view: kind ?? "autre" };
}

type LotEvidence =
  | { origin: "brief" | "constat"; source: AffaireIntakeBriefSource }
  | { origin: "détection"; source?: undefined };
export type BriefDocumentRow = {
  id: string;
  name: string;
  lots: Map<string, LotEvidence>;
  otherLots: string[];
  role: string;
  context?: boolean;
  view?: DrawingKind;
  inventorySource?: AffaireIntakeBriefSource;
  available: boolean;
  document?: DossierDocument;
  finding?: AffaireIntakeBriefSource;
};

// Project the evidence into the brief only. It never sets a measurement role,
// selects a plan or creates a new lot for a manually restricted scope.
export function briefDocumentRows(draft: AffaireIntakeBriefDraft, documents?: readonly DossierDocument[], proposedLot?: string) {
  const labels = proposedLot ? [proposedLot] : briefLotLabels(draft.lots);
  const findings = new Map<string, AffaireIntakeBriefSource>();
  for (const source of draft.sources) {
    const text = source.blockKey === "scope" ? draft.scope[source.entryIndex]
      : source.blockKey === "assumptions" ? draft.assumptions[source.entryIndex]
      : source.blockKey === "vigilance_points" ? draft.vigilancePoints[source.entryIndex] : null;
    // The rules also link inventory reminders to planning and methodology files.
    if (!text || text === "Vérifier les dates, les zones et les chevauchements de travaux." ||
      text === "Vérifier les accès, les moyens de levage et les contraintes de pose." ||
      text.endsWith("doivent encore être confirmées ou reclassées avant le cadrage final.")) continue;
    findings.set(source.sourceDocumentId, source);
  }
  const inventory = draft.sources.filter(source => source.blockKey === "received_pieces")
    .sort((left, right) => left.entryIndex - right.entryIndex);
  const ids = new Set(inventory.map(source => source.sourceDocumentId));
  const cited = new Set(draft.sources.map(source => source.sourceDocumentId));
  const files = new Map(documents?.filter(file => ids.size ? cited.has(file.documentId)
    : file.classificationStatus !== "awaiting_launch").map(file => [file.documentId, file]));
  function isContext(id: string) {
    const file = files.get(id);
    return file && isDocumentUse(savedCategory(file));
  }
  const keyFor = briefLotKeyFor([...labels, ...draft.lots,
    ...[...files.values()].flatMap(file => isContext(file.documentId) ? [] : file.extractedMetadata.detectedLots)]);
  const retained = new Map(labels.map(label => [keyFor(label), label]));
  const rows = new Map<string, BriefDocumentRow>();
  const rowFor = (id: string, name: string) => {
    const known = rows.get(id);
    if (known) return known;
    const file = files.get(id);
    const row: BriefDocumentRow = {
      id, document: file, finding: findings.get(id), context: isContext(id), name: file?.fileName ?? name, lots: new Map(), otherLots: [], ...documentRole(file),
      available: !documents || Boolean(file && usable(file)),
    };
    rows.set(id, row);
    return row;
  };
  for (const source of inventory) rowFor(source.sourceDocumentId, source.sourceFileName).inventorySource = source;
  if (!inventory.length) {
    for (const file of files.values()) {
      if (usable(file)) rowFor(file.documentId, file.fileName);
    }
  }
  for (const source of findings.values()) rowFor(source.sourceDocumentId, source.sourceFileName);
  // Older briefs may have links to documents only in their original summary.
  // Keep the link to the cited block without guessing lot membership.
  for (const source of draft.sources) {
    if (source.blockKey === "summary") {
      rowFor(source.sourceDocumentId, source.sourceFileName).inventorySource ??= source;
    }
  }
  for (const source of draft.sources) {
    if (source.blockKey !== "lots" || isContext(source.sourceDocumentId) || (ids.size && !ids.has(source.sourceDocumentId))) continue;
    const row = rowFor(source.sourceDocumentId, source.sourceFileName);
    const candidate = draft.lots[source.entryIndex];
    if (!candidate) continue;
    const label = retained.get(keyFor(candidate));
    if (!label) row.otherLots.push(candidate);
    else if (!row.lots.has(label)) row.lots.set(label, { origin: "brief", source });
  }

  // A legacy edit may have removed the direct link. Show the surviving
  // evidence and its origin, only for explicit, unambiguous lot references.
  for (const source of draft.sources) {
    if (source.blockKey !== "scope" || isContext(source.sourceDocumentId)) continue;
    const scope = draft.scope[source.entryIndex];
    const match = scope?.match(/^Lot\s+(.+?)\s+(?:—|–|-|:)\s+/i);
    if (!match) continue;
    const label = retained.get(keyFor(match[1]));
    if (ids.size && !ids.has(source.sourceDocumentId)) continue;
    const row = rowFor(source.sourceDocumentId, source.sourceFileName);
    if (label && !row.lots.has(label)) row.lots.set(label, { origin: "constat", source });
  }
  for (const row of rows.values()) {
    if (isContext(row.id)) continue;
    for (const detected of briefLotLabels(files.get(row.id)?.extractedMetadata.detectedLots ?? [])) {
      const label = retained.get(keyFor(detected));
      if (!label) row.otherLots.push(detected);
      else if (!row.lots.has(label)) row.lots.set(label, { origin: "détection" });
    }
  }
  // A legacy text-only inventory has no stable ids. Never associate by file name.
  if (!rows.size && !documents?.length) {
    draft.receivedPieces.forEach((text, index) => {
      const row = rowFor("legacy-" + index, text);
      row.available = false;
    });
  }
  const coordination = briefLotLabels([...draft.lots, ...[...rows.values()].flatMap(row => row.otherLots)]
    .filter(label => !retained.has(keyFor(label))));
  return { labels, rows: [...rows.values()], coordination };
}
