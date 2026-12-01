import { isKitSection } from "@/lib/estimates/kit-presentation";
import { createHash } from "node:crypto";

import type {
  EstimateDocumentV3PreparedData,
  EstimateItem,
} from "@/lib/estimates/prepare-estimate-document-data";
import { isPoseOnlyLine } from "@/lib/estimates/line-nature";
import { incomplete, orderedOfferRows } from "@/lib/estimates/offer-contract-capture";
import {
  parseOfferDocumentProof,
  type OfferProofParseOptions,
  type OfferTermsSnapshot,
} from "@/lib/estimates/offer-contract";
import { canonicalJson, hash, invalid, object, parseWithOfferContractError } from "@/lib/estimates/offer-contract-core";
import {
  parseClientContract2Snapshot,
  parseContract2,
  type ClientContract2,
  type CommercialRow2,
} from "@/lib/estimates/offer-contract-v2-parser";
import type { EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";

/**
 * Lot 2, sous-lot 2.7 - contrat client 2 (conception D14, F1 à F3 ;
 * docs/testing/estimate-engine-v3-2.7.md §11) : construction de la copie commerciale d'une v3
 * figée, analyse stricte (`offer-contract-v2-parser.ts`) et sceau d'offre au marqueur 5, dont le
 * calcul est la charge 6. Le contrat 1 (`offer-contract.ts`), ses validateurs et son enveloppe
 * (charge 4) ne changent pas. Règle d'appariement : v3 ⇔ contrat 2, v1 ⇔ contrat 1.
 */

export {
  parseClientContract2Snapshot,
  type ClientContract2,
  type ClientContract2DiscountIntent,
  type ClientContract2TaxRate,
  type CommercialRow2,
} from "@/lib/estimates/offer-contract-v2-parser";

/** Enveloppe du marqueur 5 d'une v3 : contrat 2 lié à la charge de calcul 6. */
export type Seal5V3 = {
  meta: {
    payloadVersion: 5;
    versionId: string;
    tenantId: string;
    projectId: string;
    contentRevision: number;
    calcEngineVersion: 3;
  };
  calculation: { payloadVersion: 6; sha256: string };
  clientContract: ClientContract2;
  document: {
    sha256Hash: string;
    layoutOptions: EstimatePdfLayoutOptions;
    termsSnapshot: OfferTermsSnapshot | null;
  };
};

export type ClientContract2BuildInput = {
  version: ClientContract2["version"];
  project: ClientContract2["project"];
  issuer: ClientContract2["issuer"];
  company: ClientContract2["company"];
  sourceRows: readonly Pick<EstimateItem, "id" | "parent_id" | "position" | "item_type" | "title" | "quantity" | "line_nature">[] & readonly { source_metadata?: unknown }[];
  prepared: Pick<EstimateDocumentV3PreparedData, "layout" | "numberingById" | "sectionTotalsById" | "v3">;
  exclusions: string | null;
};

/**
 * Copie commerciale d'une v3 figée, à partir des valeurs déjà relues par le préparateur du
 * document (lignes brutes, pied du contexte figé) : aucun moteur n'est rejoué ici. La copie est
 * rendue par l'analyseur strict, qui refuse toute incohérence au lieu de la réparer.
 */
export function buildClientContract2(input: ClientContract2BuildInput): ClientContract2 {
  const showPortions = input.prepared.layout.priceMode === "fo_mo_and_total";
  const rows: CommercialRow2[] = orderedOfferRows<ClientContract2BuildInput["sourceRows"][number]>(input.sourceRows, (lineId) => Object.hasOwn(input.prepared.v3.linesById, lineId)).map(({ entry, common }) => {
    if (entry.item_type === "section") {
      if (!Object.hasOwn(input.prepared.sectionTotalsById, entry.id) || !Object.hasOwn(input.prepared.numberingById, entry.id)) incomplete();
      const sale = input.prepared.sectionTotalsById[entry.id];
      return { kind: "section", ...common, number: input.prepared.numberingById[entry.id], ...(isKitSection(entry) ? { kitMetier: true as const } : {}), saleHtCents: sale.totalHtCents,
        ...(showPortions ? { foSaleHtCents: sale.foTotalCents, moSaleHtCents: sale.moTotalCents } : {}) };
    }
    const line = input.prepared.v3.linesById[entry.id];
    if (entry.quantity === null) incomplete();
    return { kind: "line", ...common, quantity: entry.quantity, unitCode: line.unitCode, unitLabel: line.unitLabel,
      pricingStatus: line.pricingStatus, taxRateBp: line.taxRateBp, unitSaleHtCents: line.unitSaleHtCents,
      saleHtCents: line.saleHtCents,
      ...(showPortions ? { foSaleHtCents: line.foSaleHtCents, moSaleHtCents: line.moSaleHtCents } : {}),
      // TI-539 : le choix explicite POSE SEULE de la ligne figée s'imprime avec sa désignation.
      ...(isPoseOnlyLine(entry) ? { poseOnly: true as const } : {}) };
  });
  const totals = input.prepared.v3.totals;
  return parseClientContract2Snapshot({
    schemaVersion: 2, version: { ...input.version },
    project: input.project, issuer: input.issuer, company: input.company, rows,
    totals: {
      grossHtCents: totals.grossHtCents,
      commercialDiscountCents: totals.discount.appliedCents,
      discountIntent: totals.discount.kind === "rate"
        ? { kind: "rate", rateBp: totals.discount.rateBp }
        : { kind: totals.discount.kind },
      commercialRoundingCents: totals.commercialRoundingCents,
      netHtCents: totals.netHtCents,
      taxByRate: totals.taxByRate.map((entry) => ({ ...entry })),
      taxCents: totals.taxCents,
      payableTtcCents: totals.payableTtcCents,
      reverseCharge: totals.reverseCharge,
    },
    exclusions: input.exclusions,
  });
}

/** Seal5 d'une v3 : lie un hash de charge 6 réellement calculé à la copie 2 et au PDF publiés. */
export function computeOfferSealHashV2(input: {
  calculationHash: string;
  snapshot: unknown;
  documentProof: unknown;
}, options: OfferProofParseOptions = {}): string {
  return parseWithOfferContractError("OFFER_SEAL_INPUT_INVALID", () => {
    const source = object(input, ["calculationHash", "snapshot", "documentProof"], "seal input");
    const calculationHash = hash(source.calculationHash, "seal calculationHash");
    const captured = parseContract2(source.snapshot);
    const proof = parseOfferDocumentProof(source.documentProof, options);
    if (proof.clientContractVersion !== 2 || canonicalJson(captured) !== canonicalJson(proof.clientContractSnapshot)) invalid("seal document copy");
    const payload: Seal5V3 = {
      meta: { payloadVersion: 5, versionId: captured.version.id, tenantId: captured.version.tenantId,
        projectId: captured.version.projectId, contentRevision: captured.version.contentRevision, calcEngineVersion: 3 },
      calculation: { payloadVersion: 6, sha256: calculationHash },
      clientContract: captured,
      document: { sha256Hash: proof.sha256Hash, layoutOptions: proof.layoutOptions, termsSnapshot: proof.termsSnapshot },
    };
    return createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
  });
}
