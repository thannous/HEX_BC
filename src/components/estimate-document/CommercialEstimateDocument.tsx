import { ESTABLISHMENT_DATE_LABEL, OfferAgreement, OfferConditions, OfferDelay, OfferEstablishmentDate, OfferSummary } from "@/components/estimate-document/OfferSections";
import { offerSections } from "@/lib/estimates/commercial-document-text";
import { PreliminaryNotice } from "./PreliminaryNotice";
import { estimateDocumentTitle, PRELIMINARY_LABEL, PRELIMINARY_DOCUMENT_TEXT, PRELIMINARY_STATUS, PRELIMINARY_TITLE, preliminaryOffer } from "@/lib/estimates/preliminary";
import { BASIS_TITLE, readReference, referenceLabel } from "@/lib/estimates/offer-basis";
import { fullyIncludedKitIds, kitComponentIds } from "@/lib/estimates/kit-presentation";
import {
  Defs, Document, Image as PdfImage, LinearGradient, Page, Rect, renderToBuffer, Stop, StyleSheet, Svg, Text, View,
} from "@react-pdf/renderer";
import { Fragment, type ReactNode } from "react";

import { BusinessDocumentFrame, BusinessDocumentBrandHeader, EstimateCoverBrand, BusinessDocumentFooter, estimateCoverContact, estimateFooterLines } from "@/components/documents/BusinessDocumentPrimitives";
import { BUSINESS_DOCUMENT_THEME } from "@/lib/documents/document-theme";
import {
  commercialBlocks, formatOfferDate, offerRunningHeader, offerValidUntil,
} from "@/lib/estimates/commercial-document-text";
import {
  estimateAccordInstruction, ESTIMATE_CONDITIONS_PAGE_TITLE, ESTIMATE_FINANCIAL_SUMMARY_TITLE, ESTIMATE_RUBRIC_RECAP_TITLE, offerTextFor,
  ESTIMATE_SERVICE_LIMITS_TITLE,
  estimateReverseChargeNotice,
} from "@/lib/estimates/document-copy";
import { poseOnlyDesignation } from "@/lib/estimates/line-nature";
import { offerClientContactLines } from "@/lib/estimates/offer-client-contact";
import {
  parseOfferPresentation, type ClientContract1, type CommercialRow1,
  type OfferPresentation, type OfferTermsSnapshot,
} from "@/lib/estimates/offer-contract";
import type { ClientContract2, CommercialRow2 } from "@/lib/estimates/offer-contract-v2";
import type { EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";
import { maxPdfTextLines } from "@/lib/estimates/pdf-height-bound";
import { ESTIMATE_DRAFT_TERMS_NOTICE, estimateTermsHeading, parseEstimateTermsClauses } from "@/lib/estimates/pdf-terms";
import { PdfEstimateTotalsCard } from "@/lib/estimates/pdf-totals-card";
import { PDF_V3_TOTALS_UNBREAKABLE_ROWS, PdfEstimateTotalsV3, PdfSummaryRows } from "@/lib/estimates/pdf-v3-totals";
import {
  buildEstimateV3FooterRows,
  preliminaryReverseChargeSummary,
  describeEstimateV3Rates,
  ESTIMATE_V3_STATUS_DOCUMENT_LABELS,
  footerFromClientContract2,
  formatEstimateV3FooterAmount,
  formatEstimateV3Rate,
  type EstimateV3FooterRow,
} from "@/lib/estimates/v3-document-presentation";
import { formatCurrency } from "@/lib/money";

type PresentedRow2 = CommercialRow2 & { includedKit?: true };
type CommercialRow = CommercialRow1 | PresentedRow2;

export type CommercialEstimateDocumentProps = {
  /** Contrat client 1 (moteur 1) ou contrat client 2 (moteur 3, sous-lot 2.7). */
  /** Selected server-side from the authorized tenant, never a layout option. */
  templateA?: boolean;
  contract: ClientContract1 | ClientContract2;
  layout: EstimatePdfLayoutOptions;
  terms: OfferTermsSnapshot | null;
  /** Only a trusted local DEVELOPMENT caller can enable draft terms. */
  allowDevelopmentTerms?: boolean;
};

const colors = BUSINESS_DOCUMENT_THEME.colors;
const quantityFormatter = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });
const dateFormatter = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });

function validate(input: CommercialEstimateDocumentProps): OfferPresentation {
  return parseOfferPresentation({ contract: input.contract, layout: input.layout, terms: input.terms }, {
    allowDevelopmentTerms: input.allowDevelopmentTerms === true,
  });
}

function formatDate(value: string): string {
  return dateFormatter.format(new Date(value));
}

function visibleRows({ contract, layout }: OfferPresentation): CommercialRow[] {
  const depth = layout.detailLevel;
  const rows: CommercialRow[] = contract.rows;
  const items = rows.map(row => ({ id: row.id, parent_id: row.parentId, item_type: row.kind,
    pricing_status: "pricingStatus" in row ? row.pricingStatus : undefined,
    source_metadata: "kitMetier" in row && row.kitMetier ? { kit_metier: true } : undefined }));
  const hidden = kitComponentIds(items);
  const visible = rows.filter((row) => !hidden.has(row.id) && (depth === "lines" || (row.kind === "section" && row.depth + 1 <= depth)));
  if (contract.schemaVersion !== 2 || !hidden.size) return visible;
  const included = fullyIncludedKitIds(items);
  return visible.map(row => included.has(row.id) ? { ...row, includedKit: true } : row);
}

/**
 * Contrat 2 (moteur 3) : unité du référentiel et valeurs brutes publiées ; une ligne non chiffrée
 * imprime son statut au lieu d'un montant (D9).
 */
function rowValuesV3(row: PresentedRow2, model: OfferPresentation & DraftPdfCells): string[] {
  const { layout, contract } = model;
  const money = (cents: number) => formatCurrency(cents, contract.version.currency);
  const amounts = row.kind === "line" || layout.showSectionSubtotals || ("kitMetier" in row && row.kitMetier === true);
  if (row.kind === "section") {
    const title = layout.showNumbering ? `${row.number}  ${row.title}` : row.title;
    if (row.includedKit) {
      return [title, "", "", ...(layout.priceMode === "unit_and_total" ? [""] : []),
        ...(layout.priceMode === "fo_mo_and_total" ? ["-", "-"] : []), ESTIMATE_V3_STATUS_DOCUMENT_LABELS.included];
    }
    const split = row as CommercialRow2 & { foSaleHtCents: number; moSaleHtCents: number };
    return [title, "", "", ...(layout.priceMode === "unit_and_total" ? [""] : []),
      ...(layout.priceMode === "fo_mo_and_total" ? [amounts ? money(split.foSaleHtCents) : "", amounts ? money(split.moSaleHtCents) : ""] : []),
      amounts ? money(row.saleHtCents) : ""];
  }
  const priced = row.pricingStatus === "priced";
  const status = ESTIMATE_V3_STATUS_DOCUMENT_LABELS[row.pricingStatus];
  const split = row as CommercialRow2 & { foSaleHtCents: number; moSaleHtCents: number };
  // TI-539 : la mention validée s'imprime avec la désignation de la ligne, sur le portail comme dans le PDF.
  const designation = row.poseOnly ? poseOnlyDesignation(row.title) : row.title;
  const missing = !priced && model.draftMissingQuantities?.has(row.id);
  return [designation, missing ? "-" : quantityFormatter.format(row.quantity), row.unitLabel ?? "-",
    ...(layout.priceMode === "unit_and_total" ? [priced && row.unitSaleHtCents !== null ? money(row.unitSaleHtCents) : "-"] : []),
    ...(layout.priceMode === "fo_mo_and_total" ? [priced ? money(split.foSaleHtCents) : "-", priced ? money(split.moSaleHtCents) : "-"] : []),
    priced ? money(row.saleHtCents) : status];
}

function rowValues(row: CommercialRow, model: OfferPresentation & DraftPdfCells): string[] {
  if (model.contract.schemaVersion === 2) return rowValuesV3(row as PresentedRow2, model);
  const { layout, contract } = model;
  const historical = row as CommercialRow1;
  const amounts = historical.kind === "line" || layout.showSectionSubtotals || (historical.kind === "section" && historical.kitMetier === true);
  const title = historical.kind === "section" && layout.showNumbering ? `${historical.number}  ${historical.title}` : historical.title;
  const quantity = historical.kind === "line" ? quantityFormatter.format(historical.quantity) : "";
  const values = [title, model.draftMissingQuantities?.has(row.id) ? "-" : quantity, historical.kind === "line" ? historical.unit : ""];
  if (layout.priceMode === "unit_and_total") values.push(historical.kind === "line" ? formatCurrency(historical.unitSaleHtCents, contract.version.currency) : "");
  if (layout.priceMode === "fo_mo_and_total") {
    // Presentation validation requires the pair on every row in this mode.
    const split = historical as CommercialRow1 & { foSaleHtCents: number; moSaleHtCents: number };
    values.push(amounts ? formatCurrency(split.foSaleHtCents, contract.version.currency) : "",
      amounts ? formatCurrency(split.moSaleHtCents, contract.version.currency) : "");
  }
  values.push(amounts ? formatCurrency(historical.saleHtCents, contract.version.currency) : "");
  return values;
}

function headings(layout: EstimatePdfLayoutOptions): string[] {
  return ["Désignation", "Qté", "Unité", ...(layout.priceMode === "unit_and_total" ? ["PU HT"] : []),
    ...(layout.priceMode === "fo_mo_and_total" ? ["FO HT", "MO HT"] : []), "Total HT"];
}

type FooterRow = { label: string; amount: string; emphasis?: EstimateV3FooterRow["emphasis"] };

function coverAmount(c: ClientContract1 | ClientContract2) {
  return formatCurrency(c.schemaVersion === 2 ? c.totals.netHtCents : c.totals.saleHtCents, c.version.currency);
}

function preliminarySummary(c: ClientContract1 | ClientContract2, compactPreliminary: boolean) {
  return compactPreliminary && c.schemaVersion === 2
    ? preliminaryReverseChargeSummary(footerFromClientContract2(c.totals), c.version.currency)
    : null;
}

/** Pied HTML : contrat 2 (pied v3 du gel, avec l'emphase de chaque ligne) ou contrat 1 (inchangé). */
function footerRows(contract: ClientContract1 | ClientContract2): FooterRow[] {
  if (contract.schemaVersion === 2) {
    const currency = contract.version.currency;
    return buildEstimateV3FooterRows(footerFromClientContract2(contract.totals), currency)
      .map((row) => ({ label: row.label, amount: formatEstimateV3FooterAmount(row, currency), emphasis: row.emphasis }));
  }
  return totalRows(contract).map((entry) => ({ label: entry.label, amount: formatCurrency(entry.cents, contract.version.currency) }));
}

/**
 * Revue Codex de 3d78d662 : le contrat 2 suit l'emphase de buildEstimateV3FooterRows (HT net en bandeau, TTC
 * en gras), comme le PDF et l'impression, et non la position (sa première ligne est le brut). Contrat 1 :
 * inchangé, sa première ligne (Total HT) en bandeau.
 */
function footerRowStyle(entry: FooterRow, index: number): string {
  if (entry.emphasis === undefined) return index === 0 ? "bg-brand-blue font-bold text-white" : "border-t border-border";
  if (entry.emphasis === "net") return "bg-brand-blue font-bold text-white";
  return [index === 0 ? null : "border-t border-border", entry.emphasis === "payable" ? "font-bold" : null].filter(Boolean).join(" ");
}

/** Taux d'en-tête : celui de la version (contrat 1) ou ceux du récapitulatif figé (contrat 2). */
function validityTax(contract: ClientContract1 | ClientContract2): string {
  // Sans ligne chiffrée, le récapitulatif est vide : le taux par défaut de la version reste affiché.
  if (contract.schemaVersion === 2 && contract.totals.taxByRate.length > 0) return `TVA : ${describeEstimateV3Rates(contract.totals)}`;
  return `TVA : ${contract.version.taxRateBp / 100} %`;
}

function totalRows(contract: ClientContract1): Array<{ label: string; cents: number }> {
  const amounts = contract.totals;
  const totals = [{ label: "Total HT", cents: amounts.saleHtCents }];
  if (contract.version.contractorRole === "subcontractor") return totals;
  if (contract.version.taxRateBp > 0) totals.push({ label: "TVA", cents: amounts.taxCents });
  if (amounts.roundingAdjustmentCents !== 0) {
    totals.push({ label: "TTC calculé", cents: amounts.calculatedTtcCents },
      { label: "Arrondi commercial", cents: amounts.roundingAdjustmentCents });
  }
  totals.push({ label: amounts.roundingAdjustmentCents !== 0 ? "Montant à payer" : "Total TTC", cents: amounts.payableTtcCents });
  return totals;
}

function termsReview(terms: OfferTermsSnapshot): string {
  return "isDraft" in terms ? `Maquette CGV - version ${terms.version} - à valider, non contractuelle.`
    : `Version des conditions : ${terms.version} du ${formatDate(terms.legalReviewedAt)}`;
}

/** Server-only presentation: no original items, pricing props or current identity. */
export function CommercialEstimateDocument(input: CommercialEstimateDocumentProps & { issuedCopy?: boolean }) {
  const model = validate(input);
  const { contract: c, layout, terms } = model;
  const templateA = input.templateA === true;
  const offerText = offerTextFor(templateA);
  const padding = layout.density === "compact" ? "py-1.5" : layout.density === "comfortable" ? "py-3.5" : "py-2.5";
  const { limits, references, preliminary } = preliminaryOffer(c.exclusions);
  // The portal must preserve any annex already sealed with a historical copy.
  const compactPreliminary = templateA && preliminary;
  const summary = preliminarySummary(c, compactPreliminary && !input.issuedCopy);
  const showTerms = layout.includeTerms && (!compactPreliminary || input.issuedCopy);
  return (
    <BusinessDocumentFrame estimate company={c.company}>
      <header className="mb-6">{templateA ? <EstimateCoverBrand company={c.company} />
        : <BusinessDocumentBrandHeader estimate company={c.company} />}</header>
      <div className="mb-5 grid gap-4 sm:grid-cols-[1fr_2fr_1fr] wrap-anywhere">
        <div className="text-sm"><p className="text-xs font-semibold uppercase">Émis par</p>
          <p className="text-lg font-bold text-brand-blue">{offerText(c.issuer.displayName)}</p>
          {c.issuer.displayRole ? <p>{offerText(c.issuer.displayRole)}</p> : null}
          {c.issuer.phone ? <p>{c.issuer.phone}</p> : null}{c.issuer.email ? <p>{c.issuer.email}</p> : null}
        </div>
        <div className="text-center"><h1 className="text-xl uppercase font-bold text-brand-blue">{estimateDocumentTitle(preliminary, templateA)}</h1>
          {c.project.estimateReference ? <p className="font-semibold">{offerText(c.project.estimateReference)}</p> : null}
          {!templateA && <p>Le {formatDate(c.version.dateDevis)}</p>}<p>Version : V{c.version.number}</p>
        </div>
      </div>
      {preliminary && <PreliminaryNotice templateA={templateA} />}
      <p className="mb-4 text-center text-xs">{!preliminary && <>Validité : {c.version.validiteJours} jours. </>}{c.version.contractorRole === "subcontractor"
        ? "Autoliquidation" : validityTax(c)}</p>
      <h2 className="mb-4 bg-brand-blue p-1 text-center font-bold text-white wrap-anywhere">{offerText(c.project.name)}</h2>
      <div className="mb-5 grid gap-4 sm:grid-cols-2 wrap-anywhere">
        <section className="rounded-control border border-border p-4"><h2 className="text-xs font-semibold uppercase">Client</h2>
          <p className="font-bold">{offerText(c.project.clientName ?? "Client à renseigner")}</p>
          {offerClientContactLines(c.project.clientContact).map((line, index) => <p key={`${index}:${line}`}>{offerText(line)}</p>)}
          {!templateA && c.project.reference ? <p>Référence projet : {offerText(c.project.reference)}</p> : null}
        </section>
        <section className="rounded-control border border-border p-4"><h2 className="text-xs font-semibold uppercase">{offerText("Informations de l’offre")}</h2>
          {templateA && <OfferEstablishmentDate dateDevis={c.version.dateDevis} />}
          {templateA && c.project.reference && <p>Référence interne : {offerText(c.project.reference)}</p>}
          {compactPreliminary && !input.issuedCopy
            ? <p>Montant HT : <strong>{coverAmount(c)}</strong></p>
            : <p>Montant et conditions en fin de chiffrage.</p>}
          {showTerms && terms && <p>Conditions générales de vente en annexe.</p>}<p>{offerText(c.project.siteAddress ?? "Adresse du chantier non renseignée")}</p>
        </section>
      </div>
      <OfferSummary templateA={templateA} limits={limits} references={references} version={c.version.number} date={templateA ? null : formatDate(c.version.dateDevis)}
        lots={visibleRows(model).filter(row => row.kind === "section" && row.depth === 0).map(row => row.title)} />
      {!preliminary && <h2 className="mb-2 text-lg font-bold text-brand-blue">Devis</h2>}
      <div className="overflow-x-auto"><table className="mb-5 w-full text-sm">
        <thead className="bg-brand-blue text-white"><tr>{headings(layout).map((label, index) =>
          <th key={label} className={`px-3 ${padding} ${index === 0 ? "text-left" : "text-right"}`}>{label}</th>)}</tr></thead>
        <tbody>{visibleRows(model).map((row) => <tr key={row.id} className={row.kind === "section" ? "bg-surface-subtle font-bold" : "border-b border-border"}>
          {rowValues(row, model).map((value, index) => <td key={index} className={`px-3 ${padding} ${index === 0 ? "text-left" : "text-right"}`}
            style={index === 0 ? { paddingLeft: 12 + row.depth * 14 } : undefined}>{offerText(value)}</td>)}
        </tr>)}</tbody>
      </table></div>
      <OfferConditions templateA={templateA} limits={limits} preliminary={preliminary} newPage={layout.conditionsPlacement === "new_page"} />
      <div className="mb-5 grid gap-3 sm:grid-cols-2 print:grid-cols-2 print:break-inside-avoid">
        <div>
          <h3 className="bg-brand-blue py-1 text-center text-xs font-bold text-white">{ESTIMATE_FINANCIAL_SUMMARY_TITLE}</h3>
      <dl className="mb-6 ml-auto w-full max-w-xs rounded-control border border-border bg-surface-subtle">
        {(summary ?? footerRows(c)).map((entry, index) => <div key={entry.label} data-emphasis={entry.emphasis}
          className={`flex justify-between px-4 py-2 ${footerRowStyle(entry, index)}`}>
          <dt>{entry.label}</dt><dd>{entry.amount}</dd>
        </div>)}
      </dl>
      {!summary && c.version.contractorRole === "subcontractor" ? <p className="mb-5 text-xs">{estimateReverseChargeNotice(compactPreliminary && !input.issuedCopy)}</p> : null}
          <OfferDelay templateA={templateA} limits={limits} />
        </div>
        {!preliminary && <OfferAgreement templateA={templateA} />}
      </div>
      {showTerms && terms ? <section className="mb-5 wrap-anywhere print:break-before-page">
        <h2 className="font-bold">{offerText(estimateTermsHeading(terms.title))}</h2><p>{offerText(c.project.estimateReference ?? "")} {offerText(c.project.name)}</p><p className="mb-3 text-xs">{termsReview(terms)}</p>
        {"isDraft" in terms ? <p className="mb-3 text-xs">{ESTIMATE_DRAFT_TERMS_NOTICE}</p> : null}
        {parseEstimateTermsClauses(terms.body).map((clause, index) => <div key={index} className="mb-3 text-sm">
          {clause.heading ? <h3 className="font-bold">{offerText(clause.heading)}</h3> : null}<p className="whitespace-pre-wrap">{offerText(clause.text)}</p>
        </div>)}
      </section> : null}
      <BusinessDocumentFooter estimate templateA={templateA} company={c.company} />
    </BusinessDocumentFrame>
  );
}

/** Hauteur d'une page A4 en points PDF. */
const A4_HEIGHT_PT = 841.89;
const FOOTER_BOTTOM_PT = 18;
const ACCENT_WIDTH_PT = 9;
const FOOTER_FONT_PT = 7;
const FOOTER_LINE_HEIGHT = 1.35;
const FOOTER_LINE_PT = FOOTER_FONT_PT * FOOTER_LINE_HEIGHT;
const A4_WIDTH_PT = 595.28;
const LINE_HEIGHT = 1.35;
const ROW_FONT_PT = 8.5;
/**
 * Interligne de tout le contenu : react-pdf convertit en points l'interligne relatif de la page (1,35 × 9,5 pt) et
 * le transmet tel quel, même aux rangées en 8,5 pt (une désignation de 90 lignes mesure 90 × 12,825 pt).
 */
const PAGE_LINE_PT = 9.5 * LINE_HEIGHT;
/**
 * Interligne du tableau des prix, un multiple exact de 1/16 pt (#1642). Yoga donne les positions en float32 : avec
 * l'interligne de la page (12,825), elles s'arrondissent, et au-delà d'environ 16 000 pt de tableau l'écart dépasse
 * la tolérance de @react-pdf/paginate (0,001 pt). Il prend alors deux rangées voisines pour des colonnes qui se
 * chevauchent, ne coupe plus le tableau et le rogne sur une seule page. Des hauteurs exactes en binaire ne
 * s'arrondissent pas : toute hauteur ajoutée à une rangée ou à l'en-tête doit rester un multiple de 1/16.
 */
const TABLE_LINE_PT = 12.8125;
const TABLE_LINE_HEIGHT = `${TABLE_LINE_PT}pt`;
const PAGE_THEME = BUSINESS_DOCUMENT_THEME.page;
/** Largeur utile et hauteur utile des pages qui suivent la couverture. */
const CONTENT_WIDTH_PT = A4_WIDTH_PT - (PAGE_THEME.sidePaddingPt + 8) - PAGE_THEME.sidePaddingPt;
const RUNNING_CONTENT_PT = A4_HEIGHT_PT - (PAGE_THEME.topPaddingPt + 14) - (PAGE_THEME.bottomPaddingPt + 8);
/**
 * Revue de 366bef7e0 : un bloc insécable plus haut qu'une page est posé seul et rogné (texte, pied et numéro perdus).
 * Un bloc dont la hauteur dépend du contrat n'est donc insécable que si son majorant (`maxPdfTextLines`) tient dans
 * une demi-page ; sinon il se coupe, et `minPresenceAhead` évite les titres orphelins.
 */
type PaginationLimits = { maxBlock: number; maxGroup: number };
/**
 * Fenêtres `minPresenceAhead` du moteur de pagination, deux règles :
 * - Fenêtre minimale (1 pt) : pas de coupure juste après le nœud. Le suivant, insécable ou texte qui garde deux lignes
 *   de chaque côté, commence donc sur la même page, sinon le nœud part avec lui. Une fenêtre plus haute que le suivant
 *   s'enchaînerait à la fenêtre d'après (titres de clause d'une ligne) : la seule coupure permise resterait en haut
 *   de page et chaque page reculerait jusqu'à elle.
 * - Tout ce qu'une chaîne de fenêtres tient ensemble tient sur une page neuve, en-tête répété du tableau compris
 *   (`maxGroup`). Sinon le moteur recule jusqu'au haut de page et la laisse vide ; pour ne pas boucler,
 *   il cesse alors de répéter les éléments fixes, et pied, numéro et en-tête manquent aux pages suivantes.
 */
const KEEP_WITH_NEXT_PT = 1;
function paginationLimits(extra: number): PaginationLimits {
  const height = RUNNING_CONTENT_PT - extra;
  return { maxBlock: height / 2, maxGroup: height - 60 };
}
/** Ligne du récapitulatif (deux lignes de texte au plus, ≈ 39 pt, 43 pour le net), carte (marge et bordure) : majorants. */
const TOTALS_ROW_PT = 43;
const TOTALS_CARD_EDGE_PT = 14;
/** Largeur du montant d'une ligne du récapitulatif par rubrique : majorant (« 999 999 999 999,99 € » en 9,5 pt). */
const RECAP_AMOUNT_MAX_PT = 110;

const companyStyles = StyleSheet.create({
  page: { paddingTop: BUSINESS_DOCUMENT_THEME.page.topPaddingPt, paddingBottom: BUSINESS_DOCUMENT_THEME.page.bottomPaddingPt + 8,
    paddingLeft: BUSINESS_DOCUMENT_THEME.page.sidePaddingPt + 8, paddingRight: BUSINESS_DOCUMENT_THEME.page.sidePaddingPt,
    fontSize: 9.5, lineHeight: 1.35, color: colors.ink, fontFamily: "Helvetica" },
  /** Pages après la couverture : place pour la ligne d'en-tête. */
  running: { paddingTop: BUSINESS_DOCUMENT_THEME.page.topPaddingPt + 14 },
  cover: { paddingLeft: 28, paddingRight: 22, paddingTop: 32 },
  accent: { position: "absolute", left: 0, top: 0, width: ACCENT_WIDTH_PT, height: A4_HEIGHT_PT },
  /** Une seule ligne : le nom complet du chantier reste sur la couverture. */
  header: { position: "absolute", top: 18, left: 44, right: 36, paddingBottom: 3, fontSize: 7.5, color: colors.muted,
    borderBottom: `0.5px solid ${colors.border}`, maxLines: 1, textOverflow: "ellipsis" },
  /**
   * Pied et numéro de page sont ancrés par `top` : react-pdf place mal un nœud
   * dynamique (`render`) ancré par `bottom`. Le numéro s'aligne sur la dernière
   * ligne du pied.
   */
  footer: { position: "absolute", top: A4_HEIGHT_PT - 51, left: 28, right: 28, borderTop: "0.5 solid #b9b9b9", paddingTop: 3, paddingHorizontal: 56,
    fontSize: FOOTER_FONT_PT, lineHeight: FOOTER_LINE_HEIGHT, fontFamily: "Helvetica-Bold", textAlign: "center" },
  pageNumber: { position: "absolute", top: A4_HEIGHT_PT - FOOTER_BOTTOM_PT - FOOTER_LINE_PT, right: 36, width: 56,
    fontSize: FOOTER_FONT_PT, lineHeight: FOOTER_LINE_HEIGHT, color: colors.muted, textAlign: "right" },
  brand: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 8, minHeight: 66 },
  contact: { width: 270, textAlign: "right", fontSize: 9, lineHeight: 1.35, paddingTop: 4 },
  contactName: { fontSize: 12, fontWeight: 700, color: colors.brandBlue, marginBottom: 2 },
  logo: { width: 155, height: 66, objectFit: "contain", objectPosition: "left center" },
  company: { maxWidth: 320, fontSize: 15, fontWeight: 700, color: colors.brandBlue },
  coverTitle: { marginTop: 8, marginBottom: 10, textAlign: "center", textTransform: "uppercase", fontSize: 17, lineHeight: 1.2, fontWeight: 700, color: colors.brandBlue },
  banner: { marginBottom: 20, paddingVertical: 2, paddingHorizontal: 8, backgroundColor: colors.brandBlue,
    textAlign: "center", color: colors.white, fontSize: 12, lineHeight: 1.2, fontWeight: 700, textTransform: "uppercase" },
  // Keep the summary at the same position even when the two dates and annex are absent.
  cards: { flexDirection: "row", minHeight: 185, marginBottom: 14 },
  card: { flexGrow: 1, flexBasis: 0, backgroundColor: colors.surface, paddingHorizontal: 7, paddingBottom: 7, fontSize: 9, lineHeight: 1.25 },
  strip: { backgroundColor: colors.brandBlue, color: colors.white, fontWeight: 700, fontSize: 9, textAlign: "center", padding: 3, lineHeight: 1.2 },
  cardTitle: { marginHorizontal: -7, marginBottom: 5, textTransform: "uppercase" },
  summary: { padding: 5, minHeight: 100, backgroundColor: "#f1f4f7", marginBottom: 14, fontSize: 9, lineHeight: 1.35 },
  reference: { paddingHorizontal: 5, paddingVertical: 1.2, fontSize: 9, lineHeight: 1.2 },
  name: { fontSize: 13, lineHeight: 1.3, fontWeight: 700, color: colors.brandBlue, marginBottom: 2 },
  cardGap: { marginTop: 6 },
  muted: { color: colors.muted },
  infoRow: { flexDirection: "row", marginBottom: 3 },
  infoLabel: { width: "34%", fontSize: 8.7, color: "#415570" },
  infoValue: { width: "66%", fontFamily: "Helvetica-Bold" },
  infoDetail: { fontFamily: "Helvetica" },
  heading: { flexDirection: "row", backgroundColor: colors.ink, color: colors.white, fontWeight: 700, paddingVertical: 6, lineHeight: TABLE_LINE_HEIGHT },
  /**
   * Cellules à leur hauteur propre : étirée à la hauteur de la rangée, une cellule d'une ligne (« 2 », « u ») ne se
   * coupe pas, et une rangée plus haute qu'une page ne se couperait jamais.
   */
  row: { flexDirection: "row", alignItems: "flex-start", borderBottom: `1px solid ${colors.border}`, fontSize: 8.5, lineHeight: TABLE_LINE_HEIGHT },
  section1: { backgroundColor: colors.brandBlue, color: colors.white, fontWeight: 700 },
  section2: { backgroundColor: colors.brandBlueLight, color: colors.brandBlue, fontWeight: 700 },
  section3: { color: colors.brandBlue, fontWeight: 700 },
  /** Sous-total d'une rubrique de premier niveau, sous sa dernière rangée. */
  subtotal: { color: colors.brandBlue, fontWeight: 700, borderTop: `1px solid ${colors.brandBlue}` },
  limitHeading: { backgroundColor: colors.brandBlueLight, textAlign: "center", padding: 2, fontSize: 9, fontWeight: 700, color: colors.brandBlue, marginTop: 6, marginBottom: 4 },
  rateRow: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", paddingVertical: 4,
    borderBottom: `1px solid ${colors.border}` },
  conditionsHeader: { position: "absolute", top: 12, left: 28, right: 22 },
  pageTitle: { textAlign: "center", textTransform: "uppercase", fontSize: 18.5, lineHeight: 1.25,
    fontWeight: 700, color: colors.brandBlue, marginTop: 5 },
  conditionsReference: { textAlign: "center", color: "#b95106", fontSize: 8, marginTop: 3, maxLines: 1, textOverflow: "ellipsis" },
  block: { marginBottom: 16 },
  blockTitle: { textAlign: "center", padding: 3, backgroundColor: colors.brandBlue, fontSize: 9, fontWeight: 700, color: colors.white, marginBottom: 4 },
  paragraph: { marginBottom: 4 },
  /**
   * Puce et texte en cellules alignées en haut : une puce courte part entière avec sa marque, une longue se coupe en
   * gardant la marque sur sa première partie et le retrait sur la suite (une marque en absolu restait seule en bas de
   * page quand son texte passait à la suivante).
   */
  bullet: { flexDirection: "row", alignItems: "flex-start", marginBottom: 3 },
  bulletMark: { width: 12, color: colors.brandBlue },
  bulletText: { flexGrow: 1, flexBasis: 0 },
  accord: { flexGrow: 1, flexBasis: 0, border: `1px solid ${colors.border}`, fontSize: 9.5 },
  fields: { flexDirection: "row", gap: 12, margin: 6 },
  field: { flexGrow: 1, flexBasis: 0 },
  fieldLabel: { fontSize: 9, fontWeight: 700, color: colors.muted, marginBottom: 20 },
  fieldLine: { borderBottom: `1px solid ${colors.border}` },
  signature: { minHeight: 68, padding: 6 },
  conditionsTitle: { textAlign: "center", fontSize: 15, lineHeight: 1.3, fontWeight: 700, color: colors.brandBlue, marginBottom: 7 },
  clause: { marginBottom: 7, fontSize: 9.25, lineHeight: 1.25 },
  compactClause: { marginBottom: 3, fontSize: 9, lineHeight: 1.15 },
  /** Sans marge finale, une page de CGV pleine n'ouvre pas une page blanche. */
  lastClause: { marginBottom: 0 },
  clauseTitle: { color: colors.brandBlue, backgroundColor: colors.brandBlueLight, padding: 2, fontSize: 9, fontWeight: 700, marginBottom: 3 },
  notice: { marginBottom: 8, fontSize: 9, color: colors.muted },
  reverseCharge: { marginTop: 8, fontSize: 9, color: colors.muted },
});

const standardStyles = {
  ...companyStyles,
  ...StyleSheet.create({
    cover: { paddingLeft: 28, paddingRight: 22, paddingTop: 20 },
    brand: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", marginBottom: 14, minHeight: 65 },
    coverTitle: { marginTop: 14, marginBottom: 10, textAlign: "center", textTransform: "uppercase", fontSize: 17, lineHeight: 1.2, fontFamily: "Helvetica-Bold" },
    banner: { marginBottom: 20, paddingVertical: 2, paddingHorizontal: 8, backgroundColor: colors.brandBlue,
      textAlign: "center", color: colors.white, fontSize: 12, lineHeight: 1.2, fontFamily: "Helvetica-Bold", textTransform: "uppercase" },
    cards: { flexDirection: "row", marginBottom: 14 },
    card: { flexGrow: 1, flexBasis: 0, backgroundColor: colors.surface, paddingHorizontal: 7, paddingBottom: 6, fontSize: 8.2, lineHeight: 1.16 },
    strip: { backgroundColor: colors.brandBlue, color: colors.white, fontFamily: "Helvetica-Bold", fontSize: 8, textAlign: "center", padding: 2, lineHeight: 1.2 },
    summary: { padding: 5, minHeight: 100, backgroundColor: "#f1f4f7", marginBottom: 14, fontSize: 8.5, lineHeight: 1.35 },
    reference: { paddingHorizontal: 3, paddingVertical: 0.6, fontSize: 7.8, lineHeight: 1.17 },
    infoLabel: { width: "34%", fontSize: 7.6, color: "#50627a" },
    pageTitle: { textAlign: "center", textTransform: "uppercase", fontSize: 18.5, lineHeight: 1.25,
      fontFamily: "Helvetica-Bold", color: colors.brandBlue, marginTop: 5 },
    accord: { flexGrow: 1, flexBasis: 0, border: `1px solid ${colors.border}`, fontSize: 8.5 },
    fieldLabel: { fontSize: 8, fontWeight: 700, color: colors.muted, marginBottom: 20 },
    clause: { marginBottom: 7, fontSize: 8.5, lineHeight: 1.25 },
    clauseTitle: { color: colors.brandBlue, backgroundColor: colors.brandBlueLight, padding: 2, fontSize: 8.5, fontWeight: 700, marginBottom: 3 },
    notice: { marginBottom: 8, fontSize: 8, color: colors.muted },
    reverseCharge: { marginTop: 8, fontSize: 8, color: colors.muted },
    recapLabel: { flexGrow: 1, flexBasis: 0, paddingRight: 12 },
  }),
};

type FixedSheet = "cover" | "conditions" | "terms";
const overflowMessages = {
  cover: "La page de garde dépasse le format A4. Vérifiez les coordonnées et le titre du chantier.",
  conditions: "La page des conditions dépasse le format A4. Vérifiez les précisions et le délai.",
  terms: "Les CGV dépassent une page A4. Utilisez des CGV plus courtes et validées. Si elles sont déjà figées, créez une nouvelle version du devis.",
};

export class EstimateSheetOverflow extends Error {
  constructor(sheet: FixedSheet) {
    super(overflowMessages[sheet]);
  }
}

/** A node of the laid-out document that react-pdf hands to `onRender`, just before it draws it. */
type LaidOutNode = { type: string; box?: { top?: number; height?: number }; style?: { position?: string; height?: number | string }; children?: LaidOutNode[] };

export class EstimatePdfClipped extends Error {
  constructor() {
    super("Le contenu du devis ne tient pas dans les pages du PDF : des lignes manqueraient. Le PDF n’a pas été préparé.");
  }
}

function lowestPoint(node: LaidOutNode, parentTop: number): number {
  if (node.style?.position === "absolute") return 0;
  const top = parentTop + (node.box?.top ?? 0);
  return (node.children ?? []).reduce((lowest, child) => Math.max(lowest, lowestPoint(child, top)), top + (node.box?.height ?? 0));
}

/**
 * The pagination engine only logs a block that it could not cut: it lays it over one page and the rest is lost, while the
 * totals stay right (#1642, a quote published on 4 pages out of 78). An incomplete offer is refused instead.
 */
export function assertNothingClipped(document: LaidOutNode | undefined) {
  if (!document?.children) throw new Error("react-pdf no longer hands its layout to onRender.");
  for (const page of document.children) {
    if ((page.children ?? []).some((child) => lowestPoint(child, 0) > A4_HEIGHT_PT + 1)) throw new EstimatePdfClipped();
  }
}

/** Style d'une section selon sa profondeur : niveau 1 bleu foncé, niveau 2 bleu clair, au-delà sans fond. */
function sectionStyle(row: CommercialRow) {
  if (row.kind !== "section" || ("kitMetier" in row && row.kitMetier === true)) return [];
  return [row.depth === 0 ? companyStyles.section1 : row.depth === 1 ? companyStyles.section2 : companyStyles.section3];
}

/** Une rangée du tableau, ou le sous-total qui ferme une rubrique de premier niveau (`subtotal`). */
type MeasuredRow = { key: string; row: CommercialRow; subtotal: boolean; values: string[]; heightPt: number };
type TableEntry = { row: CommercialRow; subtotal: boolean };

/**
 * Rangées du tableau PDF : le montant d'une rubrique de premier niveau (hors kit) passe de son titre à une rangée
 * « Sous-total » sous sa dernière rangée visible. Sans rangée visible sous elle (synthèse au premier niveau), ou sans
 * montants de rubrique, le titre garde son montant. Les rubriques plus profondes gardent le leur sur leur titre.
 */
function tableEntries(model: OfferPresentation): TableEntry[] {
  const entries: TableEntry[] = [];
  let open: { section: CommercialRow; hasRows: boolean } | null = null;
  const close = () => {
    if (open?.hasRows) entries.push({ row: open.section, subtotal: true });
    open = null;
  };
  for (const row of visibleRows(model)) {
    if (row.depth === 0) {
      close();
      if (closesWithSubtotal(row, model)) open = { section: row, hasRows: false };
    } else if (open) {
      open.hasRows = true;
    }
    entries.push({ row, subtotal: false });
  }
  close();
  return entries;
}

function closesWithSubtotal(row: CommercialRow, model: OfferPresentation): boolean {
  return row.kind === "section" && row.depth === 0 && model.layout.showSectionSubtotals && !("kitMetier" in row && row.kitMetier === true);
}

/** Les cellules d'une entrée : le titre d'une rubrique fermée par un sous-total perd ses montants, le sous-total les porte. */
function entryValues({ row, subtotal }: TableEntry, model: OfferPresentation, closed: ReadonlySet<string>): string[] {
  const values = rowValues(row, model);
  if (subtotal) return [`Sous-total ${values[0]}`, ...values.slice(1)];
  return closed.has(row.id) ? [values[0]!, ...values.slice(1).map(() => "")] : values;
}
type TableBlock = { rows: MeasuredRow[]; presencePt: number };

/**
 * Rangées en blocs : une section part avec sa première rangée visible (une sous-section, de proche en proche, avec la
 * sienne) dans un bloc insécable, tant que le bloc tient dans `maxBlock`. Au-delà, pas de bloc : la section
 * réserve sous elle (`presencePt`, pour `minPresenceAhead`) la première rangée entière, ou deux de ses lignes si
 * cette rangée se coupe. Une section plus haute qu'une demi-page se coupe comme une longue rangée, sans réserve.
 */
function tableBlocks(rows: MeasuredRow[], rowPadding: number, { maxBlock, maxGroup }: PaginationLimits): TableBlock[] {
  const blocks: TableBlock[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const block = [rows[index]!];
    let heightPt = rows[index]!.heightPt;
    let presencePt = 0;
    while (block.at(-1)!.row.kind === "section" && !block.at(-1)!.subtotal && heightPt <= maxBlock) {
      const next = rows[index + 1];
      if (!next || next.subtotal || next.row.depth <= block.at(-1)!.row.depth) break;
      if (heightPt + next.heightPt <= maxBlock) {
        block.push(next);
        heightPt += next.heightPt;
        index += 1;
        continue;
      }
      // Rangée insécable : fenêtre minimale, la rangée entière suit. Rangée coupée : deux de ses lignes, padding compris.
      const part = 2 * rowPadding + 2 * TABLE_LINE_PT + 1;
      const nextBreaks = next.heightPt > maxBlock;
      if (heightPt + (nextBreaks ? part : next.heightPt) <= maxGroup) presencePt = nextBreaks ? part : KEEP_WITH_NEXT_PT;
      break;
    }
    // Un sous-total n'ouvre jamais une page seul sous un bloc ou une rangée insécable (au plus une demi-page) : la
    // fenêtre minimale le garde avec eux. Sous une rangée qui se coupe, c'est au mieux : le moteur ne coupe un texte
    // qu'en bas de page, ou par ses veuves quand il déborde (le padding bas est dans les cellules pour cela), et ne sait
    // pas garder les dernières lignes d'un texte qui tient avec ce qui le suit. Une telle rangée qui finit au ras du bas
    // de page laisse son sous-total, qui porte le titre de sa rubrique, ouvrir la page suivante. Pas de fenêtre sous une
    // rangée qui, avec le sous-total, dépasse une page neuve : le moteur reculerait jusqu'à l'en-tête répété et
    // perdrait pied et numéro (`maxGroup`).
    const subtotal = rows[index + 1]?.subtotal ? rows[index + 1]! : null;
    if (subtotal && presencePt === 0 && heightPt + subtotal.heightPt <= maxGroup) presencePt = KEEP_WITH_NEXT_PT;
    blocks.push({ rows: block, presencePt });
  }
  return blocks;
}

/** Two immutable renderers share the table, pricing and pagination primitives.
 * A request never changes the styles of another company rendering concurrently. */
function createPdfTemplate(templateA: boolean) {
  const pdfStyles = templateA ? companyStyles : standardStyles;
  const offerText = offerTextFor(templateA);

  /** Helvetica (WinAnsi) n'encode ni les espaces insécables d'Intl ni le signe moins U+2212. */
  function pdfText(value: string): string {
    return offerText(value).replace(/[  ]/g, " ").replace(/−/g, "-");
  }

  /** Each page reserves the same space above its fixed footer, including
   * continuation pages. Long addresses grow upwards, away from the page edge. */
  function footerExtraSpace(lines: string[]) {
    const count = lines.reduce((sum, line) => sum + maxPdfTextLines(line, 425, FOOTER_FONT_PT), 0);
    return Math.max(0, count - 4) * FOOTER_LINE_PT;
  }

  function PdfChrome({ lines, extra, onOverflow }: {
    lines: string[]; extra: number; onOverflow?: () => void;
  }) {
    return <>
      <View style={pdfStyles.accent} fixed>
        <Svg width={ACCENT_WIDTH_PT} height={A4_HEIGHT_PT}>
          <Defs>
            <LinearGradient id="estimateAccent" x1="1" x2="1" y1="0" y2="1">
              <Stop offset="0%" stopColor="#1e395c" />
              <Stop offset="48%" stopColor="#775247" />
              <Stop offset="57%" stopColor="#845644" />
              <Stop offset="93%" stopColor="#ff7a27" />
              <Stop offset="100%" stopColor="#ff7d25" />
            </LinearGradient>
          </Defs>
          <Rect width={ACCENT_WIDTH_PT} height={A4_HEIGHT_PT} fill="url(#estimateAccent)" />
        </Svg>
      </View>
      <View style={[pdfStyles.footer, { top: pdfStyles.footer.top - extra }]} fixed>
        {lines.map((line, index) => <Text key={index} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(line)}</Text>)}
      </View>
      <Text style={pdfStyles.pageNumber} fixed render={({ pageNumber, totalPages, subPageTotalPages }) => {
        if (templateA && subPageTotalPages > 1) onOverflow?.();
        return `Page ${pageNumber} / ${totalPages}`;
      }} />
    </>;
  }

  /** Ligne d'en-tête des pages qui suivent la couverture. */
  function PdfRunningHeader({ contract: c }: { contract: ClientContract1 | ClientContract2 }) {
    return <Text style={pdfStyles.header} fixed>{runningHeader(c)}</Text>;
  }

  function runningHeader(c: ClientContract1 | ClientContract2) {
    return pdfText(offerRunningHeader({
      estimateReference: c.project.estimateReference, versionNumber: c.version.number, dateDevis: c.version.dateDevis,
      projectName: c.project.name, preliminary: templateA && preliminaryOffer(c.exclusions).preliminary,
    }));
  }

  function hyphenatePdfIdentity(word: string): string[] {
    return word.length > 18 ? (word.match(/[\s\S]{1,16}/gu) ?? [word]) : [word];
  }

  /** Renvois de la couverture : retour à la ligne entre les mots, jamais de césure. */
  function keepPdfWords(word: string): string[] {
    return [word];
  }

  function PdfBrand({ contract: c }: { contract: ClientContract1 | ClientContract2 }) {
    if (!templateA) return <View style={pdfStyles.brand}>
      {c.company.logo ? <PdfImage src={c.company.logo} style={pdfStyles.logo} />
        : <Text style={pdfStyles.company} hyphenationCallback={hyphenatePdfIdentity}>{c.company.name}</Text>}
    </View>;
    const contact = estimateCoverContact(c.company);
    return <View style={pdfStyles.brand}>
      {c.company.logo ? <PdfImage src={c.company.logo} style={pdfStyles.logo} />
        : <Text style={[pdfStyles.company, { maxWidth: 250 }]} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(c.company.name)}</Text>}
      <View style={pdfStyles.contact}>
        {contact.name && <Text style={pdfStyles.contactName} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(contact.name)}</Text>}
        {contact.address && <Text hyphenationCallback={hyphenatePdfIdentity}>{pdfText(contact.address)}</Text>}
        {contact.phone && <Text hyphenationCallback={hyphenatePdfIdentity}>{pdfText(contact.phone)}</Text>}
      </View>
    </View>;
  }

  function PdfInfoRow({ label, children }: { label: string; children: ReactNode }) {
    return <View style={pdfStyles.infoRow}><Text style={pdfStyles.infoLabel}>{label}</Text><View style={pdfStyles.infoValue}>{children}</View></View>;
  }

  /**
   * Taux de TVA de la couverture : celui de l'en-tête de validité (`validityTax`), ou « Autoliquidation ». Contrat 2
   * sans ligne chiffrée : récapitulatif vide, le taux par défaut de la version reste imprimé.
   */
  function pdfTaxRate(contract: ClientContract1 | ClientContract2): string {
    if (contract.version.contractorRole === "subcontractor" || (contract.schemaVersion === 2 && contract.totals.reverseCharge)) {
      return "Autoliquidation";
    }
    if (contract.schemaVersion === 2 && contract.totals.taxByRate.length > 0) return describeEstimateV3Rates(contract.totals);
    return `${formatEstimateV3Rate(contract.version.taxRateBp)} %`;
  }

  /** Renvoi vers un titre de la page « Conditions, précisions et accord », jamais vers une position de page. */
  function pdfSeeTitle(title: string): string {
    // Espaces insécables (Helvetica les encode) : un guillemet ne reste jamais seul en début de ligne.
    return `Voir «\u00a0${title}\u00a0»`;
  }

  /** When the cover is full, move whole sections before the prices. */
  function coverContent(model: OfferPresentation, adjust: boolean) {
    const { contract: c } = model;
    const { references, limits } = preliminaryOffer(c.exclusions);
    const { summary, history } = offerSections(limits);
    const scope = summary.length ? summary : visibleRows(model)
      .filter(row => row.kind === "section" && row.depth === 0).map(row => row.title);
    const address = pdfText(c.project.siteAddress ?? "Adresse du chantier non renseignée");
    const moveAddress = adjust && maxPdfTextLines(address, 250, 9) > 8;
    const moveSummary = adjust && [...scope, ...history].reduce((n, line) => n + maxPdfTextLines(line, 520, 9), 0) > 8;
    const moveReferences = adjust && references.length > 0;
    const summaryText = <>
      {scope.map((line, i) => <Text key={i} hyphenationCallback={hyphenatePdfIdentity}>• {pdfText(line)}</Text>)}
      {history.map((line, i) => <Text key={i} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(line)}</Text>)}
    </>;
    const list = <>
      {references.length > 0 && <Text style={pdfStyles.strip} minPresenceAhead={1}>{BASIS_TITLE}</Text>}
      {references.map((line, i) => {
        const entry = readReference(line);
        // Fit an unbroken filename within the column even at 1 em per glyph.
        // Explicit line breaks avoid inserting hyphens into a real filename.
        const label = entry ? referenceLabel(entry).replace(/\S{52}(?=\S)/gu, "$&\n") : pdfText(line);
        return <Text key={i} hyphenationCallback={entry ? keepPdfWords : hyphenatePdfIdentity}
          {...(templateA && i === references.length - 2 ? { minPresenceAhead: KEEP_WITH_NEXT_PT } : {})}
          style={[pdfStyles.reference, { backgroundColor: i % 2 ? colors.white : colors.surface }]}>{label}</Text>;
      })}
    </>;
    const details = (moveAddress || moveSummary || moveReferences) && <>
      {moveAddress && <>
        <Text style={pdfStyles.blockTitle}>Adresse du chantier</Text>
        <Text style={pdfStyles.block} hyphenationCallback={hyphenatePdfIdentity}>{address}</Text>
      </>}
      {moveSummary && <>
        <Text style={pdfStyles.blockTitle}>{offerText("Résumé de l’offre et historique des versions")}</Text>
        <View style={pdfStyles.summary}>{summaryText}</View>
      </>}
      {moveReferences && list}
    </>;
    return { address, moveAddress, moveSummary, moveReferences, summaryText, list, details };
  }

  function pdfCover(model: OfferPresentation, content: ReturnType<typeof coverContent>, separateRates: boolean) {
    const { contract: c } = model;
    const { preliminary } = preliminaryOffer(c.exclusions);
    const { address, moveAddress, moveSummary, moveReferences, summaryText, list } = content;
    const compactPreliminary = templateA && preliminary;
    const seeDetails = "Voir le détail avant le tableau des prix.";
    const validUntil = offerValidUntil(c.version.dateDevis, c.version.validiteJours);
    const issuerDetails = [c.issuer.displayRole, c.issuer.phone, c.issuer.email].filter((value): value is string => Boolean(value));
    return <>
      <PdfBrand contract={c} />
      <Text style={pdfStyles.coverTitle}>{estimateDocumentTitle(preliminary, templateA)}</Text>
      {preliminary && !templateA && <View wrap={false} style={{ borderLeft: "3 solid #ae1c28", backgroundColor: "#fff1f2", padding: 9, marginBottom: 12, color: "#ae1c28" }}>
        <Text style={{ fontSize: 12, fontFamily: "Helvetica-Bold", marginBottom: 4 }}>{PRELIMINARY_TITLE}</Text>
        <Text style={{ fontSize: 10 }}>{PRELIMINARY_DOCUMENT_TEXT.replace("\n", " ")}</Text>
      </View>}
      <Text style={pdfStyles.banner} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(c.project.name)}</Text>
      <View style={pdfStyles.cards}>
        <View style={pdfStyles.card}>
          <Text style={[pdfStyles.strip, pdfStyles.cardTitle]}>Client</Text>
          <Text style={pdfStyles.name} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(c.project.clientName ?? "Client à renseigner")}</Text>
          {offerClientContactLines(c.project.clientContact).map((line, index) => <Text key={`${index}:${line}`} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(line)}</Text>)}
          {!templateA && c.project.reference ? <Text hyphenationCallback={hyphenatePdfIdentity} style={pdfStyles.cardGap}>Référence projet : {pdfText(c.project.reference)}</Text> : null}
          <View style={pdfStyles.cardGap}><Text style={pdfStyles.muted}>Adresse du chantier</Text>
            <Text hyphenationCallback={hyphenatePdfIdentity}>{moveAddress ? seeDetails : address}</Text></View>
        </View>
        <View style={pdfStyles.card}>
          <Text style={[pdfStyles.strip, pdfStyles.cardTitle]}>{offerText("Informations de l’offre")}</Text>
          {c.project.estimateReference ? <PdfInfoRow label={compactPreliminary ? "Référence" : "Référence devis"}><Text hyphenationCallback={hyphenatePdfIdentity}>{pdfText(c.project.estimateReference)}</Text></PdfInfoRow> : null}
          {templateA && c.project.reference && <PdfInfoRow label="Référence interne"><Text hyphenationCallback={hyphenatePdfIdentity}>{pdfText(c.project.reference)}</Text></PdfInfoRow>}
          <PdfInfoRow label="Version"><Text>{c.version.number}</Text></PdfInfoRow>
          <PdfInfoRow label={templateA ? ESTABLISHMENT_DATE_LABEL : offerText("Date d’émission")}>
            <Text>{formatOfferDate(c.version.dateDevis)}</Text>
          </PdfInfoRow>
          {compactPreliminary && <PdfInfoRow label="Statut">
            <Text style={{ color: "#a0202c" }}>{PRELIMINARY_STATUS}</Text>
          </PdfInfoRow>}
          {!preliminary && (validUntil ? <PdfInfoRow label={offerText("Valable jusqu’au")}><Text style={{ color: templateA ? "#a34308" : "#bd510c" }}>{formatOfferDate(validUntil)}</Text></PdfInfoRow>
            : <PdfInfoRow label="Validité"><Text>{c.version.validiteJours} jours</Text></PdfInfoRow>)}
          <PdfInfoRow label="TVA"><Text>{separateRates ? "Voir le détail de la TVA par taux" : pdfText(pdfTaxRate(c))}</Text></PdfInfoRow>
          <PdfInfoRow label="Émetteur"><Text hyphenationCallback={hyphenatePdfIdentity}>{pdfText(c.issuer.displayName)}</Text>
            {issuerDetails.map((line, index) => <Text key={`${index}:${line}`} style={pdfStyles.infoDetail} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(line)}</Text>)}</PdfInfoRow>
          <PdfInfoRow label="Conditions"><Text hyphenationCallback={keepPdfWords}>{pdfSeeTitle(preliminary ? "Précisions et limites" : ESTIMATE_CONDITIONS_PAGE_TITLE)}</Text></PdfInfoRow>
          {!compactPreliminary && model.layout.includeTerms && model.terms && <PdfInfoRow label="Annexe"><Text>Conditions générales de vente</Text></PdfInfoRow>}
          {compactPreliminary
            ? <PdfInfoRow label="Montant HT"><Text hyphenationCallback={keepPdfWords}>{pdfText(coverAmount(c))}</Text></PdfInfoRow>
            : <PdfInfoRow label="Montant"><Text hyphenationCallback={keepPdfWords}>{pdfSeeTitle(ESTIMATE_FINANCIAL_SUMMARY_TITLE)}</Text></PdfInfoRow>}
          {compactPreliminary && <Text style={{ fontSize: 9, marginTop: 4 }} hyphenationCallback={keepPdfWords}>
            {PRELIMINARY_DOCUMENT_TEXT.replace("\n", " ")}
          </Text>}
        </View>
      </View>
      <Text style={pdfStyles.strip} minPresenceAhead={1}>{offerText("Résumé de l’offre et historique des versions")}</Text>
      <View style={pdfStyles.summary}>
        {moveSummary ? <Text>{seeDetails}</Text> : summaryText}
        <Text style={{ fontWeight: 700 }}>Version {c.version.number}{!templateA && ` du ${formatOfferDate(c.version.dateDevis)}`}</Text>
      </View>
      {moveReferences ? <>
        <Text style={pdfStyles.strip}>{BASIS_TITLE}</Text>
        <Text style={pdfStyles.reference}>{seeDetails}</Text>
      </> : list}
    </>;
  }

  function PdfTable({ model, limits }: { model: OfferPresentation; limits: PaginationLimits }) {
    const { layout } = model;
    const widths = layout.priceMode === "fo_mo_and_total" ? [46, 8, 7, 13, 13, 13]
      : layout.priceMode === "unit_and_total" ? [51, 9, 8, 14, 18] : [64, 10, 8, 18];
    const rowPadding = layout.density === "compact" ? 4 : layout.density === "comfortable" ? 8 : 6;
    const cellPadding = (row: CommercialRow, index: number) => index === 0 ? 5 + row.depth * 9 : 5;
    const entries = tableEntries(model);
    const closed = new Set(entries.filter((entry) => entry.subtotal).map((entry) => entry.row.id));
    const measured = entries.map((entry): MeasuredRow => {
      const { row, subtotal } = entry;
      const values = entryValues(entry, model, closed).map(pdfText);
      const lines = Math.max(...values.map((value, index) =>
        maxPdfTextLines(value, (widths[index]! / 100) * CONTENT_WIDTH_PT - cellPadding(row, index) - 5, ROW_FONT_PT)));
      return { key: subtotal ? `${row.id}:subtotal` : row.id, row, subtotal, values, heightPt: lines * TABLE_LINE_PT + 2 * rowPadding + 1 };
    });
    const presence = (presencePt: number) => presencePt > 0 ? { minPresenceAhead: presencePt } : {};
    // Une rangée reste entière tant que son majorant tient dans une demi-page ; plus haute, elle se coupe entre deux lignes.
    // Le padding bas est porté par les cellules : au bord de la rangée, le moteur le couperait seul en bas de page alors
    // que tout le texte tient, et la rangée suivante (un sous-total) ouvrirait la page sans elle. Dans la cellule, il
    // suit les deux dernières lignes du texte (veuves).
    const pdfRow = ({ key, row, subtotal, values, heightPt }: MeasuredRow, presencePt = 0) => <View key={key}
      style={[pdfStyles.row, ...(subtotal ? [pdfStyles.subtotal] : sectionStyle(row)), { paddingTop: rowPadding }]}
      wrap={heightPt > limits.maxBlock}
      {...presence(presencePt)}>
      {values.map((value, index) => <Text key={index} style={{ width: `${widths[index]}%`, paddingHorizontal: 5,
        paddingLeft: cellPadding(row, index), paddingBottom: rowPadding, textAlign: index === 0 ? "left" : "right" }}>{value}</Text>)}
    </View>;
    return <View>
      {/* Fixed: repeated at the top of every quote page after a break. */}
      <View style={pdfStyles.heading} wrap={false} fixed>{headings(layout).map((label, index) =>
        <Text key={label} style={{ width: `${widths[index]}%`, paddingHorizontal: 5, textAlign: index === 0 ? "left" : "right" }}>{label}</Text>)}</View>
      {tableBlocks(measured, rowPadding, limits).map(({ rows, presencePt }) => rows.length === 1 ? pdfRow(rows[0]!, presencePt)
        : <View key={rows[0]!.key} wrap={false} {...presence(presencePt)}>{rows.map((entry) => pdfRow(entry))}</View>)}
    </View>;
  }

  /**
   * Une puce longue continue sur la page suivante (5 000 caractères dépassent une page A4) ; une puce courte ne se coupe
   * pas, le texte gardant au moins deux lignes de chaque côté (veuves et orphelines de react-pdf). Le titre est un frère
   * du bloc au niveau de la page, pour que sa fenêtre `minPresenceAhead` joue.
   */
  function PdfLimits({ text, title = ESTIMATE_SERVICE_LIMITS_TITLE }: { text: string; title?: string }) {
    const blocks = commercialBlocks(text);
    // Un sous-titre garde sous lui le contenu qui le suit ; une suite de sous-titres sans contenu (rubriques vides) ne
    // s'enchaîne pas en une chaîne de fenêtres plus haute qu'une page (pied et numéro perdus).
    const keepsNext = (index: number) => blocks[index + 1] !== undefined && blocks[index + 1]!.kind !== "heading";
    return <>
      {blocks[0]?.kind !== "heading" && <Text style={pdfStyles.blockTitle} minPresenceAhead={KEEP_WITH_NEXT_PT}>{title}</Text>}
      <View style={pdfStyles.block}>
        {blocks.map((entry, index) => entry.kind === "heading"
          ? <Text key={index} style={/^Limites /iu.test(entry.text) || ["Non compris", "Compris", "Conditions"].includes(entry.text) ? pdfStyles.limitHeading : pdfStyles.blockTitle} {...(keepsNext(index) ? { minPresenceAhead: KEEP_WITH_NEXT_PT } : {})}>{pdfText(entry.text)}</Text>
          : entry.kind === "rate" ? <View key={index}>
            {blocks[index - 1]?.kind !== "rate" && <View style={pdfStyles.rateRow} minPresenceAhead={1}><Text>Intervention</Text><Text>Taux HT</Text></View>}
            <View style={pdfStyles.rateRow}><Text style={{ width: "65%" }} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(entry.text)}</Text>
              <Text style={{ width: "35%", textAlign: "right" }} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(entry.amount)}</Text></View>
          </View>
          : entry.kind === "bullet"
            ? <View key={index} style={pdfStyles.bullet}><Text style={pdfStyles.bulletMark}>•</Text><Text style={pdfStyles.bulletText} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(entry.text)}</Text></View>
            : <Text key={index} style={pdfStyles.paragraph} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(entry.text)}</Text>)}
      </View>
    </>;
  }

  /**
   * Récapitulatif par rubrique : le montant HT figé de chaque rubrique de premier niveau (hors kit), avant le
   * récapitulatif financier. Seulement quand le devis imprime les montants de rubrique, compte au moins deux rubriques
   * et détaille plus que le premier niveau (sinon le tableau est déjà ce récapitulatif). Aucune somme : remises et
   * arrondis restent au récapitulatif financier.
   */
  function PdfRubricRecap({ model, maxBlock }: { model: OfferPresentation; maxBlock: number }) {
    const c = model.contract;
    // Les rubriques que le tableau ferme par un sous-total : une rubrique vide n'en a pas et n'est pas reprise, ni aucune
    // sans montants de rubrique ou détaillée au premier niveau seulement.
    const rubrics = tableEntries(model).filter((entry) => entry.subtotal).map((entry) => entry.row);
    if (rubrics.length < 2) return null;
    // Le titre tel que le tableau l'imprime, numéro compris quand la mise en page numérote.
    const label = (row: CommercialRow) => pdfText(rowValues(row, model)[0]!);
    // Revue de 366bef7e0 : une rangée reste entière tant que son majorant tient dans une demi-page, sinon elle se coupe.
    const breaks = (row: CommercialRow) =>
      maxPdfTextLines(label(row), CONTENT_WIDTH_PT - RECAP_AMOUNT_MAX_PT - 12, 9.5) * PAGE_LINE_PT + 9 > maxBlock;
    return <>
      <Text style={pdfStyles.blockTitle} minPresenceAhead={KEEP_WITH_NEXT_PT}>{ESTIMATE_RUBRIC_RECAP_TITLE}</Text>
      <View style={pdfStyles.block}>
        {rubrics.map((row) => <View key={row.id} style={pdfStyles.rateRow} wrap={breaks(row)}>
          <Text style={standardStyles.recapLabel}>{label(row)}</Text>
          <Text>{pdfText(formatCurrency(row.saleHtCents, c.version.currency))}</Text>
        </View>)}
      </View>
    </>;
  }

  function PdfTotals({ contract: c, separateRates }: { contract: ClientContract1 | ClientContract2; separateRates: boolean }) {
    return c.schemaVersion === 2
      ? <PdfEstimateTotalsV3 footer={footerFromClientContract2(c.totals)} currency={c.version.currency} part={separateRates ? "summary" : "all"} />
      : <PdfEstimateTotalsCard templateA={templateA} totalHtCents={c.totals.saleHtCents} totalTaxCents={c.totals.taxCents}
        amountDueCents={c.totals.payableTtcCents} roundingAdjustmentCents={c.totals.roundingAdjustmentCents}
        currency={c.version.currency} taxRateBp={c.version.taxRateBp} vatReverseCharge={c.version.contractorRole === "subcontractor"} />;
  }

  function PdfField({ label }: { label: string }) {
    return <View style={pdfStyles.field}><Text style={pdfStyles.fieldLabel}>{label}</Text><View style={pdfStyles.fieldLine} /></View>;
  }

  function PdfAgreement() {
    return <View style={pdfStyles.accord} wrap={false}>
      <Text style={[pdfStyles.blockTitle, { backgroundColor: "#bd510c", marginBottom: 0 }]}>Bon pour accord du client</Text>
      <Text style={{ padding: 6, backgroundColor: "#fff2e9" }}>{estimateAccordInstruction(templateA)}</Text>
      <View style={pdfStyles.fields}><PdfField label="Nom / Société" /><PdfField label="Date" /></View>
      <View style={pdfStyles.signature}><Text style={pdfStyles.fieldLabel}>Cachet et signature</Text></View>
    </View>;
  }

  function pdfConditionsAndAccord(model: OfferPresentation, maxBlock: number, separateLimits: boolean, separateRates: boolean) {
    const c = model.contract;
    const { limits, preliminary } = preliminaryOffer(c.exclusions);
    const { body, delay } = offerSections(limits);
    const footer = c.schemaVersion === 2 ? footerFromClientContract2(c.totals) : null;
    const summary = preliminarySummary(c, templateA && preliminary);
    const longCard = footer && buildEstimateV3FooterRows(footer, c.version.currency).length > PDF_V3_TOTALS_UNBREAKABLE_ROWS;
    const timing = delay && <View wrap={false} minPresenceAhead={1}>
      <Text style={[pdfStyles.blockTitle, { marginTop: 8 }]}>{offerText("Délai d’exécution")}</Text>
      <Text style={{ textAlign: "center", fontSize: templateA ? 9.5 : 8.5 }} hyphenationCallback={hyphenatePdfIdentity}>{pdfText(delay)}</Text>
    </View>;
    return <>
      <View style={pdfStyles.conditionsHeader} fixed>
        {c.company.logo ? <PdfImage src={c.company.logo} style={{ width: 110, height: 35, objectFit: "contain", objectPosition: "left center" }} />
          : <Text style={[pdfStyles.company, { height: 35, fontSize: 12, maxLines: 2, textOverflow: "ellipsis" }]}
              hyphenationCallback={hyphenatePdfIdentity}>{pdfText(c.company.name)}</Text>}
        <Text style={pdfStyles.pageTitle}>{preliminary ? "Précisions et limites" : ESTIMATE_CONDITIONS_PAGE_TITLE}</Text>
        <Text style={pdfStyles.conditionsReference}>{runningHeader(c)}</Text>
      </View>
      {body && (separateLimits
        ? <Text style={pdfStyles.block}>Les précisions et limites de prestation figurent à la suite du tableau des prix.</Text>
        : <PdfLimits text={body} />)}
      {separateRates && <Text style={pdfStyles.block}>Le détail de la TVA par taux figure à la suite du tableau des prix.</Text>}
      {!templateA && <PdfRubricRecap model={model} maxBlock={maxBlock} />}
      {/* Many tax rates must flow across pages. Keep the final rows with the signature. */}
      {!templateA && footer && longCard ? <>
        <Text style={pdfStyles.blockTitle} minPresenceAhead={TOTALS_CARD_EDGE_PT + 2 * TOTALS_ROW_PT}>{ESTIMATE_FINANCIAL_SUMMARY_TITLE}</Text>
        <PdfEstimateTotalsV3 footer={footer} currency={c.version.currency}
          keepEndWithNext={{ minPresenceAhead: KEEP_WITH_NEXT_PT, marginBottom: pdfStyles.block.marginBottom }} />
        {timing}
        {!preliminary && <PdfAgreement />}
      </> : <View wrap={false} style={{ flexDirection: "row", gap: 6 }}>
        <View style={{ width: footer ? 262 : 222 }}>
          <Text style={pdfStyles.blockTitle}>{ESTIMATE_FINANCIAL_SUMMARY_TITLE}</Text>
          {summary ? <PdfSummaryRows rows={summary} /> : <PdfTotals contract={c} separateRates={separateRates} />}
          {!summary && c.version.contractorRole === "subcontractor" && <Text style={pdfStyles.reverseCharge}>{estimateReverseChargeNotice(templateA && preliminary)}</Text>}
          {timing}
        </View>
        {!preliminary && <PdfAgreement />}
      </View>}
    </>;
  }

  function termsPage(terms: Pick<OfferTermsSnapshot, "title" | "body">, header: string, label: string,
    draft: boolean, lines: string[], compact: boolean, overflow?: () => void) {
    const extra = footerExtraSpace(lines);
    const page = { ...pdfStyles.page, paddingBottom: pdfStyles.page.paddingBottom + extra };
    const clauseStyle = [pdfStyles.clause, ...(compact ? [pdfStyles.compactClause] : [])];
    return <Page size="A4" style={[page, pdfStyles.running]} wrap experimentalPagination>
      <PdfChrome lines={lines} extra={extra} onOverflow={overflow} />
      <Text style={pdfStyles.header} fixed>{header}</Text>
      <Text hyphenationCallback={hyphenatePdfIdentity} style={pdfStyles.conditionsTitle}>{pdfText(estimateTermsHeading(terms.title))}</Text>
      <Text style={pdfStyles.notice}>{label}</Text>
      {draft ? <Text style={[pdfStyles.notice, { color: "#943800", fontWeight: 700 }]}>{ESTIMATE_DRAFT_TERMS_NOTICE}</Text> : null}
      {parseEstimateTermsClauses(terms.body).map((clause, index, clauses) => <Fragment key={index}>
        {clause.heading ? <Text hyphenationCallback={hyphenatePdfIdentity} style={pdfStyles.clauseTitle} minPresenceAhead={KEEP_WITH_NEXT_PT}>{pdfText(clause.heading)}</Text> : null}
        <Text hyphenationCallback={hyphenatePdfIdentity} style={index === clauses.length - 1 ? [...clauseStyle, pdfStyles.lastClause] : clauseStyle}>{pdfText(clause.text)}</Text>
      </Fragment>)}
    </Page>;
  }

  function buildTermsPreview(input: TermsPreview, compact: boolean) {
    return <Document title={input.title}>
      {termsPage(input, "Aperçu des conditions générales de vente", input.label, false, estimateFooterLines(input.company), compact)}
    </Document>;
  }

  function buildCommercialEstimatePdfDocument(
    model: OfferPresentation, adjust: ReadonlySet<FixedSheet> = new Set(), onOverflow?: (sheet: FixedSheet) => void,
  ) {
    const { contract: c, layout, terms } = model;
    const lines = estimateFooterLines(c.company);
    const extra = footerExtraSpace(lines);
    const limits = paginationLimits(extra);
    const page = { ...pdfStyles.page, paddingBottom: pdfStyles.page.paddingBottom + extra };
    const runningPage = [page, pdfStyles.running];
    const { preliminary, limits: text } = preliminaryOffer(c.exclusions);
    const { body } = offerSections(text);
    const cover = coverContent(model, adjust.has("cover"));
    const separateLimits = adjust.has("conditions") && Boolean(body);
    const footer = c.schemaVersion === 2 ? footerFromClientContract2(c.totals) : null;
    const separateRates = templateA && Boolean(footer && buildEstimateV3FooterRows(footer, c.version.currency).length > PDF_V3_TOTALS_UNBREAKABLE_ROWS);
    const title = `${preliminary ? PRELIMINARY_LABEL : "Devis"} ${c.project.estimateReference ?? c.project.name}`;
    return <Document title={pdfText(title)} author={pdfText(c.company.name)}
      creationDate={new Date(c.version.dateDevis + "T00:00:00Z")}
      onRender={(rendered) => assertNothingClipped((rendered as { _INTERNAL__LAYOUT__DATA_?: LaidOutNode })._INTERNAL__LAYOUT__DATA_)}>
      <Page size="A4" style={[page, pdfStyles.cover]}>
        <PdfChrome lines={lines} extra={extra} onOverflow={() => onOverflow?.("cover")} />
        {pdfCover(model, cover, separateRates)}
      </Page>
      {cover.details && <Page size="A4" style={runningPage} wrap experimentalPagination>
        <PdfChrome lines={lines} extra={extra} /><PdfRunningHeader contract={c} />
        {cover.details}
      </Page>}
      <Page size="A4" style={runningPage} wrap experimentalPagination>
        <PdfChrome lines={lines} extra={extra} /><PdfRunningHeader contract={c} /><PdfTable model={model} limits={limits} />
      </Page>
      {(separateLimits || separateRates) && <Page size="A4" style={runningPage} wrap experimentalPagination>
        <PdfChrome lines={lines} extra={extra} /><PdfRunningHeader contract={c} />
        {separateLimits && <PdfLimits text={body} />}
        {separateRates && footer && <>
          <Text style={pdfStyles.blockTitle} minPresenceAhead={44}>Détail de la TVA par taux</Text>
          <PdfEstimateTotalsV3 footer={footer} currency={c.version.currency} part="rates" />
        </>}
      </Page>}
      <Page size="A4" style={[...runningPage, { paddingTop: 97, paddingLeft: 28, paddingRight: 22 }]} wrap experimentalPagination>
        <PdfChrome lines={lines} extra={extra} onOverflow={() => onOverflow?.("conditions")} />
        {pdfConditionsAndAccord(model, limits.maxBlock, separateLimits, separateRates)}
      </Page>
      {(!templateA || !preliminary) && layout.includeTerms && terms
        ? termsPage(terms, runningHeader(c), termsReview(terms), "isDraft" in terms, lines, adjust.has("terms"), () => onOverflow?.("terms"))
        : null}
    </Document>;
  }
  return { document: buildCommercialEstimatePdfDocument, preview: buildTermsPreview };
}

type TermsPreview = {
  title: string;
  body: string;
  company: Parameters<typeof estimateFooterLines>[0];
  templateA: boolean;
  label: string;
};

const companyPdf = createPdfTemplate(true);
const standardPdf = createPdfTemplate(false);

type DraftPdfCells = { draftMissingQuantities?: ReadonlySet<string> };

/** Measure the actual PDF. A non-wrapping Page silently clips text. Only the
 * detail pages can flow, and the fallback keeps at least 9 pt for the CGV. */
export async function renderCommercialEstimatePdf(input: CommercialEstimateDocumentProps & DraftPdfCells): Promise<Buffer> {
  const model = { ...validate(input), draftMissingQuantities: input.draftMissingQuantities };
  if (!input.templateA) return renderToBuffer(standardPdf.document(model));
  const overflow = new Set<FixedSheet>();
  const render = (adjust: ReadonlySet<FixedSheet>) =>
    renderToBuffer(companyPdf.document(model, adjust, sheet => overflow.add(sheet)));
  const first = await render(new Set());
  if (!overflow.size) return first;

  const adjust = new Set(overflow);
  overflow.clear();
  const second = await render(adjust);
  const [failed] = overflow;
  if (failed) throw new EstimateSheetOverflow(failed);
  return second;
}


/** Same annex and footer as the issued document. No estimate or stored proof is needed. */
export async function renderTermsPreview(input: TermsPreview) {
  const { PDFDocument } = await import("pdf-lib");
  const template = input.templateA ? companyPdf : standardPdf;
  for (const compact of input.templateA ? [false, true] : [false]) {
    const bytes = await renderToBuffer(template.preview(input, compact));
    if ((await PDFDocument.load(bytes)).getPageCount() === 1) return bytes;
  }
  throw new EstimateSheetOverflow("terms");
}
