import "server-only";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { compareOffersForLine, formatSupplierPrice } from "@/components/estimates/supplier-comparison-amounts";
import { resolveEstimateEngineVersion } from "@/lib/estimates/calc-engine-version";
import { getVersionAccessOrThrow } from "@/lib/estimates/server-context";
import { getEstimateSupplierComparisons } from "@/lib/estimates/supplier-comparison-server";
import { supplierOfferZeroPriceLabel } from "@/lib/estimates/supplier-offer-price";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";

import { AssistantToolError } from "./loop";
import type { SaidOffer } from "./pricing-round-contract";

/** Offers a read returns to the model, and the characters they may weigh: enough to name one. */
const OFFERS = 8;
const CHARACTERS = 1_500;
const cut = (value: string | null | undefined, length: number) => value ? Array.from(value).slice(0, length).join("") : null;

type Member = Pick<AuthenticatedTenantContext, "supabase" | "tenantId" | "tenantRole" | "userId">;

/**
 * Whether the pricing round applies to this estimate for this member, and whether the member may prepare changes there:
 * the editor's own read (owner or admin), in the conversation's affaire; a change only on a draft of an affaire still
 * open, by a member who may write estimates. An issued estimate is never changed: its round is read-only. `isV3`: only
 * engine 3 has a pricing status and a K FO the round changes.
 */
export async function readAssistantPricingRight(member: Member, versionId: string, projectId: string) {
  const { version, project } = await getVersionAccessOrThrow(member.supabase, versionId, member);
  if (version.project_id !== projectId) throw new AssistantToolError("Ce devis n’appartient pas à l’affaire de cette conversation.");
  return {
    canWrite: canWriteEstimateWorkflows(member.tenantRole) && version.status === "draft" && !project.is_archived,
    isV3: resolveEstimateEngineVersion(version) === 3,
  };
}

/**
 * The offers of one line, through the comparator's own read and rule (owner or admin, the estimate's engine and
 * currency, the line's unit, the version's revision): one comparison, never a second one. `said` is what a request may
 * name an offer by; `shown` is what the model reads, bounded. Supplier names and references are catalogue data, never
 * instructions.
 */
export async function readAssistantLineOffers(member: Member, versionId: string, lineId: string) {
  const { version } = await getVersionAccessOrThrow(member.supabase, versionId, member);
  const { comparisons } = await getEstimateSupplierComparisons(versionId, [lineId]);
  const comparison = comparisons.find(({ item_id }) => item_id === lineId);
  if (!comparison) throw new AssistantToolError("Cette ligne n’a pas d’offres à comparer.");
  const currency = version.currency?.trim() || "EUR";
  const { offers, cheapest } = compareOffersForLine(comparison.alternatives, {
    currency, quantity: comparison.quantity, unit: comparison.unit, isV3: resolveEstimateEngineVersion(version) === 3,
  });
  const said: SaidOffer[] = offers.map((row) => ({
    id: row.offer.supplier_price_id, supplierName: row.offer.supplier_name, reference: row.offer.supplier_reference,
    linePriceCents: row.linePrice.priceCents, applicable: !row.ineligibility, cheapest: row === cheapest,
  }));
  const ordered = [...offers.filter((row) => !row.ineligibility), ...offers.filter((row) => row.ineligibility)];
  const rows = ordered.slice(0, OFFERS).map(({ offer, ineligibility, linePrice }) => ({
    offre: offer.supplier_price_id,
    fournisseur: cut(offer.supplier_name, 60),
    reference: cut(offer.supplier_reference, 40),
    unite: cut(linePrice.unit, 32),
    pu_ht: supplierOfferZeroPriceLabel(offer.zero_price_kind) ?? formatSupplierPrice(linePrice.priceCents, offer.currency),
    date: offer.updated_at?.slice(0, 10) ?? null,
    perimee: offer.is_stale,
    applicable: !ineligibility,
    ...(ineligibility ? { motif: cut(ineligibility, 100) } : {}),
    ...(cheapest?.offer === offer ? { moins_chere: true } : {}),
  }));
  const shown = {
    ligne: lineId, quantite: comparison.quantity ?? null, unite: cut(comparison.unit, 32), offres: rows, autres: offers.length - rows.length,
    indication: "Aucun choix enregistré. Une offre se retient par preparer_proposition_ligne, puis par le geste « Appliquer » du chiffreur.",
  };
  while (rows.length && JSON.stringify(shown).length > CHARACTERS) {
    rows.pop();
    shown.autres++;
  }
  return { said, shown };
}
