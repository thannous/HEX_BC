import { BASIS_TITLE, displayReference, splitBasis } from "./offer-basis";
import { PassThrough, Readable } from "node:stream";

import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import { usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import {
  createWorkbookWriterFactory,
  ESTIMATE_EXPORT_PROGRESS_COMPLETE,
  ESTIMATE_EXPORT_XLSX_CONTENT_TYPE,
  type EstimateExportStreamResult,
  type WorkbookWriterFactory,
} from "@/lib/estimates/export-stream";
import { fullyIncludedKitIds, isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import { sanitizeFilenameSegment } from "@/lib/estimates/legacy-export-projection";
import { isPoseOnlyLine, poseOnlyDesignation } from "@/lib/estimates/line-nature";
import { hasUnreadableOfferChoice, readOfferProvisionalQuantity, readOfferReserve } from "@/lib/estimates/offer-choice";
import type { EstimateItem } from "@/lib/estimates/prepare-estimate-document-data";
import {
  checkProvisionalQuantityMentions,
  composeProvisionalQuantityMention,
  type ProvisionalQuantityMentionEntry,
} from "@/lib/estimates/provisional-quantity";
import {
  buildEstimateV3FooterRows,
  ESTIMATE_V3_STATUS_DOCUMENT_LABELS,
  footerFromStoredV3Document,
} from "@/lib/estimates/v3-document-presentation";
import {
  currencyOf,
  ESTIMATE_V3_CURRENCY_FORMATS,
  euros,
  loadEstimateV3ExportDocument,
  type EstimateV3ExportDocument,
} from "@/lib/estimates/v3-export";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { ESTIMATE_SERVICE_LIMITS_TITLE } from "@/lib/estimates/document-copy";
import { conflict } from "@/lib/http/api-response";

/**
 * DPGF à remettre au client (GET …/export?mode=dpgf_client) : six colonnes (N°, Désignation, Quantité, Unité, PU HT,
 * Montant HT), les sections du devis en rubriques, un sous-total HT par section et le total HT. Aucune colonne ni
 * feuille interne (famille, coefficients, heures, rôles, déboursés), aucun commentaire, auteur du classeur vide.
 *
 * Les montants sont ceux du document v3 (`loadEstimateV3ExportDocument` : gel d'une version émise, ou aperçu d'un
 * brouillon calculé par le moteur), en centimes convertis en euros, écrits en valeurs : aucun montant n'est calculé
 * ici, aucune formule ne peut s'en écarter. Une ligne sans prix reste visible, montant vide, et le total la compte
 * (« Total partiel : n postes à préciser ») : jamais un zéro silencieux. Le motif, la base et la note d'une réserve
 * restent internes (offer-choice.ts) : le client lit seulement qu'elle n'est pas chiffrée dans l'offre.
 * Comme le document client (CommercialEstimateDocument.tsx) : un kit métier tient sur une ligne, au montant agrégé, sans
 * ses composants ; une ligne POSE SEULE porte sa mention. Un brouillon ne part pas sans la phrase publique de chaque
 * quantité provisionnelle dans les précisions (même contrôle que l'envoi, gating.ts) ni avec un choix d'offre illisible ;
 * aucune version ne part avec une quantité provisionnelle sur un composant de kit (assertDpgfClientExportable).
 */

export const ESTIMATE_DPGF_CLIENT_EXPORT_V3_ONLY = "ESTIMATE_DPGF_CLIENT_EXPORT_V3_ONLY";
export const ESTIMATE_DPGF_CLIENT_PROVISIONAL_MENTION_REQUIRED = "ESTIMATE_DPGF_CLIENT_PROVISIONAL_MENTION_REQUIRED";
export const ESTIMATE_DPGF_CLIENT_OFFER_CHOICE_UNREADABLE = "ESTIMATE_DPGF_CLIENT_OFFER_CHOICE_UNREADABLE";
export const ESTIMATE_DPGF_CLIENT_KIT_COMPONENT_PROVISIONAL = "ESTIMATE_DPGF_CLIENT_KIT_COMPONENT_PROVISIONAL";

export const DPGF_CLIENT_COLUMNS = ["N°", "Désignation", "Quantité", "Unité", "PU HT", "Montant HT"] as const;
export const DPGF_CLIENT_SHEET_NAME = "DPGF";
export const DPGF_CLIENT_TO_SPECIFY = "À préciser";
export const DPGF_CLIENT_RESERVE = "Réserve : non chiffrée dans la présente offre";

const WIDTHS = [10, 60, 12, 10, 16, 18] as const;
const FILENAME_SEGMENT_MAX = 80;

type Cell = string | number | null;
type Style = "section" | "line" | "subtotal" | "total" | "detail" | "note";
/** Une ligne du classeur ; `depth` donne le retrait de la désignation (sections imbriquées). */
export type DpgfClientRow = { cells: [Cell, Cell, Cell, Cell, Cell, Cell]; style: Style; amounts: boolean; depth?: number };

type WorkbookCell = { numFmt?: string; font?: { bold?: boolean; italic?: boolean };
  alignment?: { horizontal?: "left" | "center" | "right"; indent?: number } };
type WorkbookRow = { commit: () => void; font?: { bold?: boolean; italic?: boolean }; getCell?: (index: number) => WorkbookCell;
  eachCell?: (callback: (cell: WorkbookCell) => void) => void };
type Worksheet = { columns?: Array<{ header: string; key: string; width?: number }>; addRow: (value: unknown[]) => WorkbookRow;
  getRow?: (index: number) => WorkbookRow; commit: () => void };
type WorkbookWriter = { addWorksheet: (name: string, options?: unknown) => Worksheet; commit: () => Promise<void>;
  creator?: string; lastModifiedBy?: string };

function postes(count: number): string {
  return `${count} ${count > 1 ? "postes" : "poste"} à préciser`;
}

/** Libellé d'un total qui ne compte pas tous les postes. */
function partial(label: string, toSpecify: number): string {
  return toSpecify > 0 ? `${label} — Total partiel : ${postes(toSpecify)}` : label;
}

export function dpgfAggregateLabel(title: string, beforeDiscount: boolean, toSpecify: number): string {
  return partial(beforeDiscount ? `${title} (avant remise)` : title, toSpecify);
}

type LineCell = { pu: Cell; amount: number | null; toSpecify: boolean };

/**
 * Prix d'une ligne pour le client : PU et montant publiés d'une ligne chiffrée de PU non nul, même quand son montant
 * s'arrondit à 0,00 € ; sinon la mention que lit le client et un montant vide. Une ligne chiffrée sans prix (PU nul)
 * est à préciser, comme une ligne « Non chiffrée » sans réserve.
 */
function lineCell(document: EstimateV3ExportDocument, item: EstimateItem): LineCell {
  const line = document.prepared.v3.linesById[item.id];
  if (line.pricingStatus === "priced") {
    if (line.unitSaleHtCents !== null && line.unitSaleHtCents !== 0) {
      return { pu: euros(line.unitSaleHtCents), amount: euros(line.saleHtCents), toSpecify: false };
    }
    return { pu: DPGF_CLIENT_TO_SPECIFY, amount: null, toSpecify: true };
  }
  if (line.pricingStatus === "not_priced") {
    return { pu: readOfferReserve(item) ? DPGF_CLIENT_RESERVE : DPGF_CLIENT_TO_SPECIFY, amount: null, toSpecify: true };
  }
  return { pu: ESTIMATE_V3_STATUS_DOCUMENT_LABELS[line.pricingStatus], amount: null, toSpecify: false };
}

/** Lignes du DPGF client, dans l'ordre du document (arbre par position), sous-totaux après chaque section. */
export function buildDpgfClientRows(document: EstimateV3ExportDocument): DpgfClientRow[] {
  const { prepared } = document;
  const children = new Map<string | null, EstimateItem[]>();
  for (const item of document.items) {
    const siblings = children.get(item.parent_id) ?? [];
    siblings.push(item);
    children.set(item.parent_id, siblings);
  }
  for (const siblings of children.values()) siblings.sort((left, right) => left.position - right.position);
  // Composants d'un kit métier : comptés (postes à préciser compris), jamais publiés.
  const hidden = kitComponentIds(document.items);
  const includedKits = fullyIncludedKitIds(document.items);
  // Sous-totaux et kits sont des sommes de bruts de lignes : avec une remise, l'éditeur affiche des nets ; le classeur
  // le dit plutôt que de répartir la remise (qui reste au pied, entre brut et net).
  const beforeDiscount = prepared.v3.totals.discount.appliedCents > 0;

  const rows: DpgfClientRow[] = [];
  const visit = (parentId: string | null, depth: number): number => {
    let toSpecify = 0;
    for (const item of children.get(parentId) ?? []) {
      const numero = prepared.numberingById[item.id] ?? "";
      const shown = !hidden.has(item.id);
      if (item.item_type === "section") {
        const kit = shown && isKitSection(item);
        if (shown && !kit) {
          rows.push({ cells: [numero, item.title, null, null, null, null], style: "section", amounts: false, depth });
        }
        const inner = visit(item.id, depth + 1);
        const total = euros(prepared.sectionTotalsById[item.id]?.totalHtCents ?? 0);
        if (kit && includedKits.has(item.id)) {
          rows.push({ cells: [numero, item.title, null, null, ESTIMATE_V3_STATUS_DOCUMENT_LABELS.included, null],
            style: "line", amounts: false, depth });
        } else if (kit) {
          rows.push({ cells: [numero, dpgfAggregateLabel(item.title, beforeDiscount, inner), null, null, null, total], style: "line", amounts: true, depth });
        } else if (shown) {
          rows.push({ cells: [null, dpgfAggregateLabel(`Sous-total HT ${item.title}`, beforeDiscount, inner), null, null, null, total],
            style: "subtotal", amounts: true, depth });
        }
        toSpecify += inner;
        continue;
      }
      const priced = lineCell(document, item);
      if (priced.toSpecify) toSpecify += 1;
      if (!shown) continue;
      const unit = prepared.v3.linesById[item.id]?.unitLabel ?? "";
      const designation = isPoseOnlyLine(item) ? poseOnlyDesignation(item.title) : item.title;
      rows.push({ cells: [numero, designation, item.quantity ?? null, unit, priced.pu, priced.amount],
        style: "line", amounts: typeof priced.pu === "number", depth });
    }
    return toSpecify;
  };
  const toSpecify = visit(null, 0);

  // Pied HT du document (brut, remise, arrondi commercial, HT net) : la TVA et le TTC restent au PDF.
  const footer = buildEstimateV3FooterRows(footerFromStoredV3Document(prepared.v3.totals), currencyOf(document));
  const netIndex = footer.findIndex((row) => row.key === "net");
  const ht = footer.slice(0, netIndex + 1);
  rows.push({ cells: [null, null, null, null, null, null], style: "note", amounts: false });
  if (ht.length === 2) {
    rows.push({ cells: [null, partial("Total HT", toSpecify), null, null, null, euros(ht[1].cents)], style: "total", amounts: true });
  } else {
    for (const row of ht) {
      const label = row.key === "net" ? partial(row.label, toSpecify) : row.label;
      const amount = euros(row.deduction ? -row.cents : row.cents);
      rows.push({ cells: [null, label, null, null, null, amount], style: row.key === "net" ? "total" : "detail", amounts: true });
    }
  }
  if (toSpecify > 0) {
    rows.push({ cells: [null, `Total partiel : ${postes(toSpecify)}, non compris dans le montant ci-dessus.`, null, null, null, null],
      style: "note", amounts: false });
  }

  const { references, limits } = splitBasis((document.version as { exclusions?: string | null }).exclusions);
  for (const [title, lines] of [
    [BASIS_TITLE, references.map(line => displayReference(line))],
    [ESTIMATE_SERVICE_LIMITS_TITLE, limits.trim() ? limits.trim().split(/\r?\n/) : []],
  ] as const) {
    if (!lines.length) continue;
    rows.push({ cells: [null, null, null, null, null, null], style: "note", amounts: false });
    rows.push({ cells: [null, title, null, null, null, null], style: "section", amounts: false });
    for (const text of lines) {
      rows.push({ cells: [null, text, null, null, null, null], style: "note", amounts: false });
    }
  }
  return rows;
}

export async function writeDpgfClientWorkbook(input: {
  document: EstimateV3ExportDocument;
  stream: NodeJS.WritableStream;
  workbookWriterFactory: WorkbookWriterFactory;
}) {
  const workbook = (await input.workbookWriterFactory(input.stream)) as unknown as WorkbookWriter;
  // Propriétés du classeur : ni auteur ni dernier modificateur (ExcelJS écrirait « ExcelJS »), aucun titre ni note.
  workbook.creator = "";
  workbook.lastModifiedBy = "";
  const currencyFormat = ESTIMATE_V3_CURRENCY_FORMATS[currencyOf(input.document)];
  const sheet = workbook.addWorksheet(DPGF_CLIENT_SHEET_NAME, { views: [{ state: "frozen", ySplit: 1 }] });
  sheet.columns = DPGF_CLIENT_COLUMNS.map((header, index) => ({ header, key: `c${index + 1}`, width: WIDTHS[index] }));
  const header = sheet.getRow?.(1);
  header?.eachCell?.((cell) => { cell.font = { bold: true }; });
  header?.commit();

  for (const row of buildDpgfClientRows(input.document)) {
    const written = sheet.addRow(row.cells);
    if (row.style === "section" || row.style === "total") written.font = { bold: true };
    if (row.style === "subtotal") written.font = { bold: true, italic: true };
    if (row.depth) {
      const designation = written.getCell?.(2);
      if (designation) designation.alignment = { indent: row.depth };
    }
    const format = (index: number) => {
      const cell = written.getCell?.(index);
      if (cell) cell.numFmt = currencyFormat;
    };
    if (row.amounts) {
      if (typeof row.cells[4] === "number") format(5);
      if (typeof row.cells[5] === "number") format(6);
    }
    if (row.style === "line" && typeof row.cells[4] === "string") {
      const cell = written.getCell?.(5);
      if (cell) cell.alignment = { horizontal: "right" };
    }
    written.commit();
  }
  sheet.commit();
  await workbook.commit();
}

/** Les lignes nommées pour le chiffreur : numéro du document et titre. */
function nameLines(document: EstimateV3ExportDocument, ids: readonly string[]): string {
  const byId = new Map(document.items.map((item) => [item.id, item]));
  return ids.map((id) => {
    const numero = document.prepared.numberingById[id];
    const title = `« ${byId.get(id)?.title ?? ""} »`;
    return numero ? `${numero} ${title}` : title;
  }).join(", ");
}

/**
 * Ce que le DPGF client ne peut pas publier tel quel :
 * - une quantité provisionnelle sur un composant de kit, masqué : sa phrase, dans les précisions recopiées par le
 *   classeur, publierait sa désignation, sa quantité et son unité (même pour une version émise) ;
 * - sur un brouillon, un choix d'offre illisible (même critère que l'envoi, `offer_choice_unreadable`) ;
 * - sur un brouillon, la phrase publique manquante ou périmée d'une quantité provisionnelle (même contrôle que l'envoi,
 *   gating.ts). Une version émise est exportée sur son gel : son texte est celui qui est parti.
 */
export function assertDpgfClientExportable(document: EstimateV3ExportDocument) {
  const hidden = kitComponentIds(document.items);
  const kitProvisional = document.items
    .filter((item) => hidden.has(item.id) && readOfferProvisionalQuantity(item) !== null)
    .map((item) => item.id);
  if (kitProvisional.length > 0) {
    const plural = kitProvisional.length > 1;
    throw conflict(
      `DPGF client non exporté. ${plural ? "Les lignes" : "La ligne"} ${nameLines(document, kitProvisional)} `
        + `${plural ? "sont des composants" : "est un composant"} de kit, que le DPGF client ne publie pas, et `
        + `${plural ? "portent" : "porte"} une quantité provisionnelle dont la phrase ${plural ? "les" : "le"} décrirait au client. `
        + "Retirez sa quantité provisionnelle, ou sortez ce composant du kit pour l'annoncer sur sa propre ligne.",
      { item_ids: kitProvisional },
      ESTIMATE_DPGF_CLIENT_KIT_COMPONENT_PROVISIONAL,
    );
  }
  if (document.version.status !== "draft") return;

  const unreadableIds = new Set(document.unreadableOfferChoiceIds ?? []);
  const unreadable = document.items.filter((item) => hasUnreadableOfferChoice(item, unreadableIds)).map((item) => item.id);
  if (unreadable.length > 0) {
    const plural = unreadable.length > 1;
    throw conflict(
      `DPGF client non exporté. Une réserve ou une quantité provisionnelle est déclarée sur ${plural ? "les lignes" : "la ligne"} `
        + `${nameLines(document, unreadable)}, mais l'outil ne sait pas la relire : un administrateur la déclare de nouveau `
        + "depuis la ligne (bouton « Hypothèse »).",
      { item_ids: unreadable },
      ESTIMATE_DPGF_CLIENT_OFFER_CHOICE_UNREADABLE,
    );
  }

  const entries: ProvisionalQuantityMentionEntry[] = [];
  for (const item of document.items) {
    const provisional = readOfferProvisionalQuantity(item);
    if (provisional) entries.push({ itemId: item.id, mention: composeProvisionalQuantityMention(item, provisional) });
  }
  const exclusions = (document.version as { exclusions?: string | null }).exclusions ?? null;
  const { missingItemIds, staleCount } = checkProvisionalQuantityMentions(exclusions, entries);
  if (missingItemIds.length === 0 && staleCount === 0) return;
  const plural = missingItemIds.length > 1;
  const messages = [
    ...(missingItemIds.length > 0 ? [`Le texte « ${ESTIMATE_SERVICE_LIMITS_TITLE} » doit annoncer la quantité provisionnelle `
      + `${plural ? "des lignes" : "de la ligne"} ${nameLines(document, missingItemIds)} : insérez ${plural ? "leurs phrases" : "sa phrase"}, `
      + "relisez, enregistrez."] : []),
    ...(staleCount > 0 ? [`Le texte « ${ESTIMATE_SERVICE_LIMITS_TITLE} » contient ${staleCount > 1 ? `${staleCount} phrases` : "une phrase"} `
      + `« quantité provisionnelle » qui ne correspond plus à aucune ligne : ${staleCount > 1 ? "retirez-les ou corrigez-les" : "retirez-la ou corrigez-la"}.`] : []),
  ];
  throw conflict(
    `DPGF client non exporté. ${messages.join(" ")}`,
    { item_ids: missingItemIds, stale_mentions: staleCount },
    ESTIMATE_DPGF_CLIENT_PROVISIONAL_MENTION_REQUIRED,
  );
}

/** `DPGF_<affaire>_v<n>.xlsx`, ASCII sans caractère interdit (il voyage dans Content-Disposition). */
export function buildDpgfClientFilename(input: { projectName: string | null; projectReference: string | null; versionNumber: number }) {
  const source = input.projectName?.trim() ? input.projectName : input.projectReference;
  const affaire = sanitizeFilenameSegment(source, "affaire").slice(0, FILENAME_SEGMENT_MAX).replaceAll(/[_.-]+$/g, "");
  return `DPGF_${affaire || "affaire"}_v${input.versionNumber}.xlsx`;
}

export async function streamEstimateVersionDpgfClientXlsx(
  versionId: string,
  options?: { workbookWriterFactory?: WorkbookWriterFactory }
): Promise<EstimateExportStreamResult> {
  // Contrôle d'accès à la version (propriétaire ou administrateur, entreprise active) avant de lire son document.
  const details = await getEstimateVersionDetails(versionId, { includeItems: false });
  if (!usesSaleCoefficients(resolveEstimateEngineVersion(details.version))) {
    throw conflict(
      "Le DPGF client est réservé aux devis du moteur de calcul 3. Utilisez l'export Excel standard pour cette version.",
      undefined,
      ESTIMATE_DPGF_CLIENT_EXPORT_V3_ONLY,
    );
  }
  const document = await loadEstimateV3ExportDocument(versionId);
  assertDpgfClientExportable(document);
  const filename = buildDpgfClientFilename({
    projectName: details.version.estimate_projects.name,
    projectReference: details.version.estimate_projects.reference,
    versionNumber: details.version.version_number,
  });
  const output = new PassThrough();
  writeDpgfClientWorkbook({
    document,
    stream: output,
    workbookWriterFactory: options?.workbookWriterFactory ?? createWorkbookWriterFactory(),
  }).catch((error) => {
    output.destroy(error as Error);
  });
  return {
    filename,
    contentType: ESTIMATE_EXPORT_XLSX_CONTENT_TYPE,
    progress: ESTIMATE_EXPORT_PROGRESS_COMPLETE,
    stream: Readable.toWeb(output) as unknown as ReadableStream<Uint8Array>,
  };
}
