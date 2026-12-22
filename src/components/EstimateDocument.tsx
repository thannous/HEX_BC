import { OfferAgreement, OfferConditions, OfferDelay, OfferEstablishmentDate, OfferSummary } from "@/components/estimate-document/OfferSections";
import { PreliminaryNotice } from "./estimate-document/PreliminaryNotice";
import { estimateDocumentTitle, preliminaryOffer } from "@/lib/estimates/preliminary";

import {
  BusinessDocumentBrandHeader,
  EstimateCoverBrand,
  BusinessDocumentFooter,
  BusinessDocumentFrame,
} from "@/components/documents/BusinessDocumentPrimitives";
import type { BusinessDocumentCompany } from "@/lib/documents/company-lines";
import { prepareDocumentTable } from "@/components/estimate-document/EstimateDocumentTableRows";
import { fullyIncludedKitIds } from "@/lib/estimates/kit-presentation";
import styles from "@/components/estimate-document/document-rows.module.css";
import { EstimateDocumentTotalsV3 } from "@/components/estimate-document/EstimateDocumentTotalsV3";
import {
  buildLegacyDocumentBreakdown,
  DOCUMENT_CALC_ENGINE_VERSION,
  prepareEstimateDocumentData,
  prepareEstimateV3DocumentData,
  type EstimateDocumentCalculationVersion,
  type EstimateItem,
  type PrepareEstimateDocumentV3Input,
} from "@/lib/estimates/prepare-estimate-document-data";
import { footerFromStoredV3Document } from "@/lib/estimates/v3-document-presentation";
import type { CalcEngineVersion } from "@/lib/estimates/engine/capabilities";
import { normalizeDocumentIssuerDisplay } from "@/lib/documents/issuer-display";
import {
  offerTextFor,
  ESTIMATE_FINANCIAL_SUMMARY_TITLE,
  estimateReverseChargeNotice,
} from "@/lib/estimates/document-copy";
import type { EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";
import {
  ESTIMATE_DRAFT_TERMS_NOTICE,
  estimateTermsHeading,
  parseEstimateTermsClauses,
  type EstimateTermsSnapshot,
} from "@/lib/estimates/pdf-terms";
import { offerClientContactLines } from "@/lib/estimates/offer-client-contact";
import type { OfferClientContact } from "@/lib/estimates/offer-contract-core";
import { formatEstimateReference } from "@/lib/estimates/reference";
import {
  formatCurrency,
  normalizeEstimateCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";

export type EstimateDocumentProps = {
  templateA?: boolean;
  projectName: string;
  projectSiteAddress?: string | null;
  projectClient?: string | null;
  /** TI-768 : l'interlocuteur du devis (aperçu v3 : celui de l'affaire, version émise : celui de la copie). */
  projectClientContact?: OfferClientContact | null;
  projectReference?: string | null;
  estimateReference?: string | null;
  portalUrl?: string | null;
  versionNumber: number;
  dateDevis: string;
  validiteJours: number;
  marginMultiplier: number;
  globalCoefficient?: number | null;
  discountCents: number;
  taxRateBp: number;
  currency?: string | null;
  isLaborSplitEnabled: boolean;
  laborRateById: Record<string, number>;
  totalHtCents: number;
  totalTaxCents: number;
  totalTtcCents: number;
  roundingAdjustmentCents?: number;
  items: EstimateItem[];
  exclusions?: string | null;
  issuerName?: string | null;
  issuerRole?: string | null;
  issuerPhone?: string | null;
  issuerEmail?: string | null;
  layout?: EstimatePdfLayoutOptions;
  terms?: EstimateTermsSnapshot | null;
  /** Moteur de calcul de la version rendue (EST-E26). Repli : moteur 1. */
  calcEngineVersion?: CalcEngineVersion;
  /** EST-E27 : sous-traitance — le document porte la mention d autoliquidation. */
  vatReverseCharge?: boolean;
  /** Version finalisee : rend uniquement ses montants contractuels persistes. */
  preserveStoredSnapshot?: boolean;
  /** Interactive reading only. Print previews keep one natural table. */
  deferOffscreenRows?: boolean;
  calculationVersion?: EstimateDocumentCalculationVersion;
  maxVisibleSectionLevel?: number | null;
  /**
   * Lot 2, sous-lot 2.7 : version v3 figée. Le document relit alors son gel (lignes brutes, pied
   * v3) au lieu du moteur historique ; les grandeurs v1 ci-dessus sont ignorées.
   */
  v3Version?: PrepareEstimateDocumentV3Input["version"];
  /**
   * Revue Codex de 3d78d662 : entreprise figée par la copie émise d'une v3 (contrat client 2), au lieu
   * de la configuration courante. Les autres champs d'identité arrivent de la copie par leurs props.
   */
  company?: BusinessDocumentCompany;
  /** Référence telle que la copie émise l'a figée, déjà suffixée de sa version : prime sur `estimateReference`. */
  issuedEstimateReference?: string | null;
};

function formatDate(dateStr: string): string {
  const date = new Date(dateStr);
  if (Number.isNaN(date.getTime())) return "-";
  return date.toLocaleDateString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function EstimateContinuationHeader({
  templateA,
  title,
  versionNumber,
  documentLabel = "Document contractuel",
  company,
}: Readonly<{
  title: string;
  templateA: boolean;
  versionNumber: number;
  documentLabel?: string;
  company?: BusinessDocumentCompany;
}>) {
  return (
    <div className="mb-8">
      <BusinessDocumentBrandHeader estimate templateA={templateA} company={company} />
      <div className="mt-6 flex items-end justify-between gap-4 border-b border-border pb-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-brand-orange">
            Devis V{versionNumber}
          </p>
          <h2 className="mt-1 text-2xl font-black uppercase tracking-tight text-foreground">
            {title}
          </h2>
        </div>
        <p className="text-xs font-medium text-muted-foreground">
          {documentLabel}
        </p>
      </div>
    </div>
  );
}

function EstimateTermsPage({
  templateA,
  terms,
  affaire,
  versionNumber,
  company,
}: Readonly<{ terms: EstimateTermsSnapshot; affaire: string; versionNumber: number; company?: BusinessDocumentCompany; templateA: boolean }>) {
  const offerText = offerTextFor(templateA);
  const clauses = parseEstimateTermsClauses(terms.body);
  const reviewLabel =
    terms.isDraft || !terms.legalReviewedAt
      ? "Maquette CGV - version " +
        terms.version +
        " - à valider, non contractuelle."
      : "Version des conditions : " +
        terms.version +
        " du " +
        formatDate(terms.legalReviewedAt);

  return (
    <BusinessDocumentFrame estimate company={company} className="print-page-break-before">
      <EstimateContinuationHeader
        templateA={templateA}
        title={offerText(estimateTermsHeading(terms.title))}
        versionNumber={versionNumber}
        documentLabel={
          terms.isDraft || !terms.legalReviewedAt ? "Maquette non contractuelle" : "Document contractuel"
        }
        company={company}
      />
      <p className="mb-3 text-center font-semibold wrap-anywhere">{offerText(affaire)}</p>
      {terms.isDraft || !terms.legalReviewedAt ? (
        <p
          className="mb-5 rounded-control border border-amber-300 bg-amber-50 px-4 py-3 text-[11px] font-semibold leading-4 text-amber-900 print:mb-3 print:px-3 print:py-2 print:text-[9px] print:leading-[1.35]"
          role="note"
        >
          {ESTIMATE_DRAFT_TERMS_NOTICE}
        </p>
      ) : null}
      <div className="columns-1 gap-6 text-slate-700 md:columns-2 print:columns-2 print:gap-5">
        {clauses.map((clause, index) => (
          <section
            key={[index, clause.heading].join("-")}
            className="wrap-anywhere mb-3 w-full align-top print:mb-2.5"
          >
            {clause.heading ? (
              <h3 className="text-[11px] font-bold uppercase leading-4 text-brand-blue print:text-[9.5px] print:leading-[1.35]">
                {offerText(clause.heading)}
              </h3>
            ) : null}
            <p className="mt-1 text-[11px] leading-[1.45] print:text-[9.5px] print:leading-[1.4]">
              {offerText(clause.text)}
            </p>
          </section>
        ))}
      </div>
      <p className="mt-5 text-[10px] text-muted-foreground print:mt-3 print:text-[8px]">
        {reviewLabel}
      </p>
      <BusinessDocumentFooter estimate templateA={templateA} company={company} />
    </BusinessDocumentFrame>
  );
}

export function EstimateDocument({
  templateA = false,
  projectName,
  projectSiteAddress,
  projectClient,
  projectClientContact,
  projectReference,
  estimateReference,
  portalUrl,
  versionNumber,
  dateDevis,
  validiteJours,
  marginMultiplier,
  globalCoefficient = 1,
  discountCents,
  taxRateBp,
  currency,
  isLaborSplitEnabled,
  laborRateById,
  totalHtCents,
  totalTaxCents,
  totalTtcCents,
  roundingAdjustmentCents = 0,
  items,
  exclusions,
  issuerName,
  issuerRole,
  issuerPhone,
  issuerEmail,
  layout,
  terms,
  calcEngineVersion = DOCUMENT_CALC_ENGINE_VERSION,
  vatReverseCharge = false,
  preserveStoredSnapshot = false,
  deferOffscreenRows = false,
  calculationVersion,
  maxVisibleSectionLevel = null,
  v3Version,
  company,
  issuedEstimateReference,
}: EstimateDocumentProps) {
  const offerText = offerTextFor(templateA);
  const resolvedCurrency: SupportedEstimateCurrency =
    normalizeEstimateCurrency(currency) ?? "EUR";
  const v3Prepared = v3Version
    ? prepareEstimateV3DocumentData({ calcEngineVersion: 3, items, version: v3Version, currency: resolvedCurrency,
        validiteJours, portalUrl, maxVisibleSectionLevel, layout })
    : null;

  const formattedEstimateReference = issuedEstimateReference !== undefined
    ? issuedEstimateReference
    : formatEstimateReference(estimateReference, versionNumber);
  const {
    rows,
    numberingById,
    sectionTotalsById,
    lineSplitsById,
    lineUnitPriceHtById,
    layout: resolvedLayout,
    taxEnabled,
    vatReverseCharge: isVatReverseCharge,
    discountLabel,
    validiteLabel,
    taxLabel,
    qrLikeCells,
  } = v3Prepared ?? prepareEstimateDocumentData({
    items,
    // EST-E26 (T6, étape 12) : le document dérive du moteur d'autorité. Le
    // breakdown est construit ici à partir des props actuelles (étape 13 le
    // fera descendre depuis les pages, étape 14 le mutualisera).
    breakdown: buildLegacyDocumentBreakdown({
      items,
      marginMultiplier,
      discountCents,
      taxRateBp,
      isLaborSplitEnabled,
      laborRateById,
      calcEngineVersion,
      globalCoefficient,
      preserveStoredSnapshot,
      versionTotals: {
        ...calculationVersion,
        total_ht_cents: totalHtCents,
        total_tax_cents: totalTaxCents,
        total_ttc_cents: totalTtcCents,
        rounding_adjustment_cents: roundingAdjustmentCents,
      },
    }),
    calcEngineVersion,
    preserveStoredSnapshot,
    vatReverseCharge,
    taxRateBp,
    currency: resolvedCurrency,
    validiteJours,
    portalUrl,
    maxVisibleSectionLevel,
    layout,
  });
  const { limits: conditionsText, references, preliminary } = preliminaryOffer(exclusions);
  const compactPreliminary = templateA && preliminary;
  const previewPreliminary = compactPreliminary && issuedEstimateReference === undefined;
  const showTerms =
    !compactPreliminary && resolvedLayout.includeTerms && terms !== null && terms !== undefined;
  const issuerDisplay = normalizeDocumentIssuerDisplay({
    issuerName,
    issuerRole,
    issuerEmail,
    fallbackName: company?.name || "Émetteur",
  });
  const documentTable = prepareDocumentTable({
    templateA,
    rows,
    numberingById,
    sectionTotalsById,
    lineSplitsById,
    lineUnitPriceHtById,
    currency: resolvedCurrency,
    layout: resolvedLayout,
    v3LinesById: v3Prepared?.v3.linesById,
    includedKits: v3Prepared ? fullyIncludedKitIds(items) : undefined,
  }, deferOffscreenRows);
  const tableMinWidth =
    resolvedLayout.priceMode === "fo_mo_and_total"
      ? "min-w-[48rem]"
      : "min-w-[40rem]";

  return (
    <>
      <BusinessDocumentFrame estimate company={company}
        className={`estimate-document estimate-document--${resolvedLayout.density}`}
      >
        <div className="mb-6">
          {templateA ? <EstimateCoverBrand company={company} /> : <BusinessDocumentBrandHeader estimate company={company} />}

          <div className="mt-5 grid gap-5 sm:grid-cols-[1fr_2fr_1fr] sm:items-start print:mt-3 print:grid-cols-[1fr_2fr_1fr] print:gap-3">
            <div className="min-w-0 text-sm">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Émis par
              </p>
              <p className="text-lg font-bold leading-tight text-brand-blue print:text-base">
                {offerText(issuerDisplay.displayName)}
              </p>
              {issuerDisplay.displayRole ? (
                <p className="text-muted-foreground">
                  {offerText(issuerDisplay.displayRole)}
                </p>
              ) : null}
              {issuerPhone?.trim() ? (
                <p className="text-muted-foreground">{issuerPhone}</p>
              ) : null}
              {issuerDisplay.displayEmail ? (
                <p className="text-muted-foreground [overflow-wrap:anywhere]">
                  {issuerDisplay.displayEmail}
                </p>
              ) : null}
            </div>

            <div className="min-w-0 justify-self-center pt-3 text-center print:pt-2">
              <h2 className="mb-2 text-[22px] font-black uppercase tracking-tight text-foreground print:mb-1 print:text-[25px]">
                {estimateDocumentTitle(preliminary, templateA)}
              </h2>
              {formattedEstimateReference ? (
                <p className="mb-1 text-sm font-semibold">{offerText(formattedEstimateReference)}</p>
              ) : null}
              {!templateA && <p className="mb-2 text-xs">Le {formatDate(dateDevis)}</p>}
              <p className="inline-block rounded-control border border-border bg-surface-subtle px-4 py-1.5 font-mono text-xs uppercase tracking-wide text-muted-foreground">
                Version :{" "}
                <span className="font-bold text-brand-orange">
                  V{versionNumber}
                </span>
              </p>
            </div>

            <div className="hidden min-w-0 sm:block" />
          </div>
        </div>

        {preliminary && <PreliminaryNotice templateA={templateA} />}
        <dl className="mb-4 flex justify-center flex-wrap gap-x-6 gap-y-2 text-xs">
          {!preliminary && <div className="flex items-center justify-between gap-4">
            <dt>Validité</dt>
            <dd className="font-semibold text-secondary-foreground">
              {validiteLabel}
            </dd>
          </div>}
          {!v3Prepared && discountCents > 0 ? (
            <div className="flex items-center justify-between gap-4">
              <dt>Remise</dt>
              <dd className="font-semibold text-secondary-foreground">
                {discountLabel}
              </dd>
            </div>
          ) : null}
          {taxEnabled ? (
            <div className="flex items-center justify-between gap-4">
              <dt>TVA</dt>
              <dd className="font-semibold text-secondary-foreground">
                {taxLabel}
              </dd>
            </div>
          ) : null}
          {isVatReverseCharge ? (
            <div className="flex items-center justify-between gap-4">
              <dt>TVA</dt>
              <dd className="font-semibold text-secondary-foreground">
                Autoliquidation
              </dd>
            </div>
          ) : null}
        </dl>

        <h2 data-offer-site="name" className="mb-4 bg-brand-blue p-1 text-center font-bold text-white wrap-anywhere">{offerText(projectName)}</h2>
        <div className="mb-8 grid gap-4 sm:grid-cols-2 sm:gap-8 print:mb-4 print:gap-7">
          <section className="purchase-order-party-card rounded-card border border-border bg-surface-subtle p-4 sm:p-6 print:p-5">
            <h3 className="mb-4 text-center text-xs font-bold uppercase tracking-wide text-brand-orange print:mb-2">
              Client
            </h3>
            <p className="text-2xl font-extrabold leading-tight text-foreground">
              {offerText(projectClient?.trim() || "Client à renseigner")}
            </p>
            {offerClientContactLines(projectClientContact).map((line, index) => (
              <p key={`${index}:${line}`} className="mt-1 text-sm text-muted-foreground">{offerText(line)}</p>
            ))}
            {!templateA && projectReference?.trim() ? (
              <p className="mt-2 text-sm text-muted-foreground">
                Référence projet : {offerText(projectReference)}
              </p>
            ) : null}
          </section>

          <section className="purchase-order-party-card rounded-card border border-border bg-surface-subtle p-4 sm:p-6 print:p-5">
            <h3 className="mb-4 text-center text-xs font-bold uppercase tracking-wide text-brand-orange print:mb-2">
              {offerText("Informations de l’offre")}
            </h3>
            {templateA && <OfferEstablishmentDate dateDevis={dateDevis} />}
            {templateA && projectReference?.trim() && <p>Référence interne : {offerText(projectReference)}</p>}
            {previewPreliminary
              ? <p>Montant HT : <strong>{formatCurrency(v3Prepared?.v3.totals.netHtCents ?? totalHtCents, resolvedCurrency)}</strong></p>
              : <p>Montant et conditions en fin de chiffrage.</p>}
            {showTerms && <p>Conditions générales de vente en annexe.</p>}
            <p data-offer-site="address" className="mt-2 whitespace-pre-line break-words text-sm text-muted-foreground">{offerText(projectSiteAddress?.trim() || "Adresse du chantier non renseignée")}</p>
          </section>
        </div>


        <OfferSummary templateA={templateA} limits={conditionsText} references={references} version={versionNumber} date={templateA ? null : formatDate(dateDevis)}
          lots={rows.flatMap(({ item, depth }) => depth === 0 && item.item_type === "section" && item.title ? [item.title] : [])} />
      {!preliminary && <h2 className="mb-2 text-lg font-bold text-brand-blue">Devis</h2>}
        <div
          className={`${documentTable.style ? styles.readViewport : ""} relative mb-6 overflow-x-auto rounded-card border border-border shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring print:mb-4 print:overflow-visible`}
          role="region"
          aria-label={preliminary ? "Lignes du préchiffrage" : "Lignes du devis"}
          tabIndex={0}
        >
          <table
            className={`w-full ${tableMinWidth} md:min-w-0 ${styles.table} ${documentTable.style ? styles.grouped : ""}`}
            role="table"
            style={documentTable.style}
          >
            <thead role="rowgroup">
              <tr role="row" className="table-head bg-brand-blue text-left text-xs font-bold uppercase tracking-wide text-white print-color-adjust">
                <th scope="col" role="columnheader" className="px-6 py-3 align-middle whitespace-nowrap print:px-4 print:py-2">
                  Designation
                </th>
                <th scope="col" role="columnheader" className="w-16 px-2 py-3 text-center align-middle whitespace-nowrap print:py-2">
                  Qte
                </th>
                <th scope="col" role="columnheader" className="w-14 px-2 py-3 text-center align-middle whitespace-nowrap print:py-2">
                  U
                </th>
                {resolvedLayout.priceMode === "unit_and_total" ? (
                  <th scope="col" role="columnheader" className="w-24 px-2 py-3 text-right align-middle whitespace-nowrap print:py-2">
                    P.U. HT
                  </th>
                ) : null}
                {resolvedLayout.priceMode === "fo_mo_and_total" ? (
                  <>
                    <th scope="col" role="columnheader" className="w-24 px-2 py-3 text-right align-middle whitespace-nowrap print:py-2">
                      FO HT
                    </th>
                    <th scope="col" role="columnheader" className="w-24 px-2 py-3 text-right align-middle whitespace-nowrap print:py-2">
                      MO HT
                    </th>
                  </>
                ) : null}
                <th scope="col" role="columnheader" className="w-28 px-3 py-3 text-right align-middle whitespace-nowrap print:py-2">
                  Total HT
                </th>
              </tr>
            </thead>
            {documentTable.body}
          </table>
        </div>

      <OfferConditions templateA={templateA} limits={conditionsText} preliminary={preliminary} newPage={resolvedLayout.conditionsPlacement === "new_page"} />
      <div className="mb-5 grid gap-3 sm:grid-cols-2 print:grid-cols-2 print:break-inside-avoid">
        <div>
          <h3 className="bg-brand-blue py-1 text-center text-xs font-bold text-white">{ESTIMATE_FINANCIAL_SUMMARY_TITLE}</h3>
        {v3Prepared ? (
          <EstimateDocumentTotalsV3 compactPreliminary={previewPreliminary} footer={footerFromStoredV3Document(v3Prepared.v3.totals)} currency={resolvedCurrency} />
        ) : (
        <div className="mb-8 flex justify-end print:mb-4">
          <div className="w-full max-w-[320px] overflow-hidden rounded-card border border-border">
            <div className="flex items-center justify-between bg-brand-blue px-5 py-3 print-color-adjust">
              <span className="text-xs font-bold uppercase tracking-wide text-white/80">
                Total HT
              </span>
              <span className="text-xl font-bold text-white">
                {formatCurrency(totalHtCents, resolvedCurrency)}
              </span>
            </div>
            {taxEnabled ? (
              <div className="flex items-center justify-between border-b border-border bg-surface-subtle px-5 py-2">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  TVA
                </span>
                <span className="text-sm font-medium text-slate-600">
                  {formatCurrency(totalTaxCents, resolvedCurrency)}
                </span>
              </div>
            ) : null}
            {isVatReverseCharge ? (
              <div className="border-b border-border bg-surface-subtle px-5 py-2 text-xs font-medium text-slate-600">
                {estimateReverseChargeNotice(previewPreliminary)}
              </div>
            ) : null}
            {!isVatReverseCharge && roundingAdjustmentCents !== 0 ? (
              <>
                <div className="flex items-center justify-between border-b border-border bg-surface-subtle px-5 py-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    TTC calculé
                  </span>
                  <span className="text-sm font-medium text-slate-600">
                    {formatCurrency(
                      totalTtcCents - roundingAdjustmentCents,
                      resolvedCurrency
                    )}
                  </span>
                </div>
                <div className="flex items-center justify-between border-b border-border bg-surface-subtle px-5 py-2">
                  <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                    Arrondi commercial
                  </span>
                  <span className="text-sm font-medium text-slate-600">
                    {formatCurrency(roundingAdjustmentCents, resolvedCurrency)}
                  </span>
                </div>
              </>
            ) : null}
            {!isVatReverseCharge ? (
              <div className="flex items-center justify-between bg-surface-subtle px-5 py-2">
                <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {roundingAdjustmentCents !== 0
                    ? "Montant à payer"
                    : "Total TTC"}
                </span>
                <span className="text-sm font-semibold text-slate-600">
                  {formatCurrency(totalTtcCents, resolvedCurrency)}
                </span>
              </div>
            ) : null}
          </div>
        </div>
        )}

          <OfferDelay templateA={templateA} limits={conditionsText} />
        </div>
        {!preliminary && <OfferAgreement templateA={templateA} />}
      </div>
        {portalUrl ? (
          <div className="print-portal-block print-avoid-break-inside mb-4 mt-1 flex items-center gap-3">
            <div className="print-portal-qr" aria-hidden>
              {qrLikeCells.map((cell) => (
                <span
                  key={cell.id}
                  className={
                    cell.enabled
                      ? "print-portal-qr-cell print-portal-qr-cell--on"
                      : "print-portal-qr-cell"
                  }
                />
              ))}
            </div>
            <div className="min-w-0">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                {preliminary ? "Portail client du préchiffrage" : "Portail client du devis"}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Ouvrez ce lien pour consulter la version partagée.
              </p>
              <p className="print-portal-url mt-2 text-[11px] font-medium text-secondary-foreground">
                {portalUrl}
              </p>
            </div>
          </div>
        ) : null}

        <BusinessDocumentFooter estimate templateA={templateA} company={company} />
      </BusinessDocumentFrame>

      {showTerms ? (
        <EstimateTermsPage templateA={templateA} affaire={[formattedEstimateReference, projectName].filter(Boolean).join(" - ")} terms={terms} versionNumber={versionNumber} company={company} />
      ) : null}
    </>
  );
}
