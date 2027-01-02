import {
  BusinessDocumentBrandHeader, BusinessDocumentFooter, BusinessDocumentFrame, EstimateCoverBrand,
} from "@/components/documents/BusinessDocumentPrimitives";
import {
  OfferAgreement, OfferConditions, OfferDelay, OfferEstablishmentDate, OfferSummary,
} from "@/components/estimate-document/OfferSections";
import { ESTIMATE_FINANCIAL_SUMMARY_TITLE, estimateReverseChargeNotice, offerTextFor } from "@/lib/estimates/document-copy";
import { offerClientContactLines } from "@/lib/estimates/offer-client-contact";
import type { ClientContract1 } from "@/lib/estimates/offer-contract";
import type { ClientContract2 } from "@/lib/estimates/offer-contract-v2";
import { ESTIMATE_DRAFT_TERMS_NOTICE, estimateTermsHeading, parseEstimateTermsClauses } from "@/lib/estimates/pdf-terms";
import { estimateDocumentTitle, preliminaryOffer } from "@/lib/estimates/preliminary";
import {
  buildEstimateV3FooterRows, describeEstimateV3Rates, footerFromClientContract2, formatEstimateV3FooterAmount, type EstimateV3FooterRow,
} from "@/lib/estimates/v3-document-presentation";
import { formatCurrency } from "@/lib/money";

import {
  coverAmount, formatDate, headings, preliminarySummary, rowCells, termsReview, validate, visibleRows,
  type CommercialEstimateDocumentProps,
} from "./CommercialEstimateDocument";
import { PreliminaryNotice } from "./PreliminaryNotice";
import { DocumentDesignation } from "./DocumentDesignation";

type FooterRow = { label: string; amount: string; emphasis?: EstimateV3FooterRow["emphasis"] };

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
        <section className="rounded-control border border-border p-4"><h2 className="text-xs font-semibold uppercase">{offerText("Informations de l'offre")}</h2>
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
        <tbody>{visibleRows(model).map((row) => {
          const { values, mention } = rowCells(row, model);
          return <tr key={row.id} className={row.kind === "section" ? "bg-surface-subtle font-bold" : "border-b border-border"}>
            {values.map((value, index) => <td key={index} className={`px-3 ${padding} ${index === 0 ? "text-left" : "text-right"}`}
              style={index === 0 ? { paddingLeft: 12 + row.depth * 14 } : undefined}>
              {index === 0 ? <DocumentDesignation title={offerText(value)} mention={mention} /> : value}
            </td>)}
          </tr>;
        })}</tbody>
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
