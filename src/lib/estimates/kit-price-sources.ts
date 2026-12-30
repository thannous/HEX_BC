import { z } from "zod";

import { supplierOfferValidityEnd, supplierOfferValidityState } from "@/lib/catalogue/supplier-offer-validity";
import { selectedFoPriceOrigin, type FoPriceOrigin } from "@/lib/estimates/fo-price-origin";
import { automaticSupplyFactor, foProvisionsBySupplyType } from "./fo-provision";
import { selectedReferencePriceSchema } from "./reference-quantity";

/**
 * Kits built from articles, lot B: where the prices of a kit's article lines come from when the kit is inserted into
 * an estimate. Every line starts on its article's reference price; one global choice « Prendre les prix chez
 * [fournisseur] quand il a un tarif valable » applies to every article line of every kit being inserted, a line whose
 * article has no valid tariff at that supplier keeping the reference price; a line may then be set to another valid
 * tariff of its article, or back to the reference price.
 *
 * The tariffs offered are the server's: public.estimate_assembly_price_options lists, per line, only those valid on the
 * day (public.supplier_offer_validity_state, « À jour » or « À surveiller »), in the line's unit and the estimate's
 * currency, with the price they give the line. The insertion checks each choice again (KIT_PRICE_CHOICE_INVALID).
 */

const uuid = z.string().uuid();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const cents = z.number().int().nonnegative();

const kitTariffSchema = z.object({
  supplier_price_id: uuid,
  supplier_id: uuid,
  supplier_name: z.string(),
  supplier_reference: z.string().nullable(),
  unit: z.string().nullable(),
  line_price_cents: cents,
  valid_from: day,
  valid_to: day,
  validity_end: day,
  validity_state: z.enum(["current", "watch"]),
  transport_mode: z.string().nullish(),
});

const kitPriceLineSchema = z.object({
  assembly_item_id: uuid,
  assembly_id: uuid,
  title: z.string(),
  unit: z.string().nullable(),
  product_id: uuid,
  product_reference: z.string().nullable(),
  product_designation: z.string(),
  reference_price_cents: cents,
  tariffs: z.array(kitTariffSchema),
});

const kitPriceKitSchema = z.object({
  assembly_id: uuid,
  name: z.string(),
  lines: z.array(kitPriceLineSchema),
  // Only automatic supplies are projected. Includes free lines and nested kits.
  kfo_lines: z.array(z.object({
    assembly_item_id: uuid, title: z.string(), k_fo: z.number(), supply_type_id: uuid.nullable(),
    transport_mode: z.string().nullable(), base: z.number().nullable(),
    included: z.number().nullable(), preference: z.number().nullable(),
  })).optional(),
});

export const kitPriceOptionsSchema = z.object({
  day,
  currency: z.string(),
  kits: z.array(kitPriceKitSchema),
});

export type KitTariff = z.infer<typeof kitTariffSchema>;
export type KitPriceLine = z.infer<typeof kitPriceLineSchema>;
export type KitPriceKit = z.infer<typeof kitPriceKitSchema>;
export type KitPriceOptions = z.infer<typeof kitPriceOptionsSchema>;

/** What the insertion sends for one line: only lines taking a tariff; the others keep the reference price. */
export type KitPriceChoice = { assembly_item_id: string; supplier_price_id: string };

/** « reference » or a tariff id. */
export type KitLineSourceKey = "reference" | string;

export type KitLineSource =
  | { kind: "reference"; priceCents: number }
  | { kind: "supplier"; priceCents: number; tariff: KitTariff };

/** A line of the form: a kit's line, keyed by its kit, since a nested kit can be inserted on its own as well. */
export function kitLineKey(kitId: string, line: Pick<KitPriceLine, "assembly_item_id">) {
  return `${kitId}:${line.assembly_item_id}`;
}

export function parseKitPriceOptions(value: unknown): KitPriceOptions {
  return kitPriceOptionsSchema.parse(value);
}

/** A change of basis is visible before accepting the insertion, even without supplier offers. */
export function kitKfoChanges(kit: KitPriceKit, supplierId: string | null, overrides: Record<string, KitLineSourceKey>) {
  const inputs = kit.kfo_lines ?? [];
  const provisions = foProvisionsBySupplyType(inputs.flatMap(row => row.supply_type_id && row.base !== null
    ? [{ id: row.supply_type_id, name: null, default_fo_provision: row.base,
        transport_fo_coefficient: row.included, user_fo_coefficient: row.preference }]
    : []));
  const articles = new Map(kit.lines.map(line => [line.assembly_item_id, line]));
  return inputs.flatMap(row => {
    const article = articles.get(row.assembly_item_id);
    const source = article && resolveKitLineSource(article, supplierId, overrides[kitLineKey(kit.assembly_id, article)]);
    const transport = source?.kind === "supplier" ? source.tariff.transport_mode : row.transport_mode;
    const value = automaticSupplyFactor(row.supply_type_id, provisions, transport);
    if (value === row.k_fo) return [];
    const reason = row.preference !== null ? "préférence du chiffreur"
      : transport === "included" ? "transport inclus"
      : transport === "excluded" ? "transport hors tarif" : "transport non renseigné";
    return [{ id: row.assembly_item_id, title: row.title, model: row.k_fo, value, reason }];
  });
}

export function needsKitPriceReview(options: KitPriceOptions) {
  return kitPriceOptionsHaveTariffs(options) || options.kits.some(kit => kitKfoChanges(kit, null, {}).length > 0);
}

/** True when at least one article line has a valid tariff. */
export function kitPriceOptionsHaveTariffs(options: KitPriceOptions) {
  return options.kits.some((kit) => kit.lines.some((line) => line.tariffs.length > 0));
}

/** Suppliers with a valid tariff on at least one line, with how many lines they price, by name. */
export function kitPriceSuppliers(options: KitPriceOptions) {
  const suppliers = new Map<string, { supplierId: string; name: string; lineCount: number }>();
  for (const kit of options.kits) {
    for (const line of kit.lines) {
      const seen = new Set<string>();
      for (const tariff of line.tariffs) {
        if (seen.has(tariff.supplier_id)) continue;
        seen.add(tariff.supplier_id);
        const entry = suppliers.get(tariff.supplier_id) ?? { supplierId: tariff.supplier_id, name: tariff.supplier_name, lineCount: 0 };
        entry.lineCount += 1;
        suppliers.set(tariff.supplier_id, entry);
      }
    }
  }
  return [...suppliers.values()].sort((left, right) => left.name.localeCompare(right.name, "fr"));
}

/**
 * The tariff a supplier gives a line: its cheapest valid one (the server lists them cheapest first, then the most
 * recently updated), or null when the supplier has none for this line.
 */
export function supplierTariffForLine(line: KitPriceLine, supplierId: string): KitTariff | null {
  return line.tariffs.find((tariff) => tariff.supplier_id === supplierId) ?? null;
}

/**
 * The source of one line: the override when there is one and it still names a tariff of this line, else the global
 * supplier's tariff when it has one, else the reference price.
 */
export function resolveKitLineSource(
  line: KitPriceLine,
  globalSupplierId: string | null,
  override: KitLineSourceKey | undefined,
): KitLineSource {
  const reference: KitLineSource = { kind: "reference", priceCents: line.reference_price_cents };
  if (override === "reference") return reference;
  const chosen = override
    ? line.tariffs.find((tariff) => tariff.supplier_price_id === override) ?? null
    : globalSupplierId ? supplierTariffForLine(line, globalSupplierId) : null;
  return chosen ? { kind: "supplier", priceCents: chosen.line_price_cents, tariff: chosen } : reference;
}

/** The choices one kit's insertion sends: one per line taking a tariff. */
export function kitPriceChoices(
  kit: KitPriceKit,
  globalSupplierId: string | null,
  overrides: Readonly<Record<string, KitLineSourceKey>>,
): KitPriceChoice[] {
  return kit.lines.flatMap((line) => {
    const source = resolveKitLineSource(line, globalSupplierId, overrides[kitLineKey(kit.assembly_id, line)]);
    return source.kind === "supplier"
      ? [{ assembly_item_id: line.assembly_item_id, supplier_price_id: source.tariff.supplier_price_id }]
      : [];
  });
}

/** « 12/01/2027 » for a calendar day `YYYY-MM-DD`. */
export function formatKitTariffDay(value: string) {
  const [year, month, dayOfMonth] = value.split("-");
  return `${dayOfMonth}/${month}/${year}`;
}

/*
 * Lot C: in the estimate, an article line of an inserted kit changes price source between its reference price and a
 * tariff of its article valid today. The estimate never changes by itself: a tariff that expires after it was chosen
 * keeps its price on the line, which says « Tarif expiré depuis le … » and offers « Prendre le prix de référence ».
 * The sources are the server's (public.estimate_line_price_sources); the choice is written through the line patch the
 * editor already uses for « Retenir cette offre ».
 */

const lineTariffSchema = kitTariffSchema.extend({ transport_mode: z.string().nullable() });

const currentTariffSchema = z.object({
  supplier_price_id: uuid,
  supplier_name: z.string().nullable(),
  supplier_reference: z.string().nullable(),
  valid_from: day,
  valid_to: day,
  validity_end: day.nullable(),
  validity_state: z.enum(["current", "watch", "expired", "upcoming"]).nullable(),
});

export const estimateLinePriceSourcesSchema = z.object({
  reference_price: selectedReferencePriceSchema.optional(),
  item_id: uuid,
  version_id: uuid,
  day,
  currency: z.string(),
  unit: z.string().nullable(),
  product_id: uuid,
  product_reference: z.string().nullable(),
  product_designation: z.string(),
  reference_price_cents: cents,
  /** The FO family of the article, declared or named by its type, or none. */
  article_supply_type_id: uuid.nullable().optional(),
  current: currentTariffSchema.nullable(),
  tariffs: z.array(lineTariffSchema),
});

export type EstimateLineTariff = z.infer<typeof lineTariffSchema>;
export type EstimateLinePriceSources = z.infer<typeof estimateLinePriceSourcesSchema>;

export function parseEstimateLinePriceSources(value: unknown): EstimateLinePriceSources {
  return estimateLinePriceSourcesSchema.parse(value);
}

/** A line whose price source can change: an article line inserted from a kit. */
export function isKitArticleLine(item: { item_type?: string | null; source_provider?: string | null; product_id?: string | null }) {
  return (item.item_type ?? "line") === "line" && item.source_provider === "assembly_library" && Boolean(item.product_id);
}

export type KitLinePricePatch = {
  unit_price_ht_cents: number;
  selected_supplier_price_id: string | null;
  fo_price_origin?: FoPriceOrigin | null;
  supply_type_id?: string;
};

/**
 * The line patch for a source: the reference price, or a tariff the server offers today. Engine 3 also records the
 * price origin (« référence » or « fournisseur ») with the article's family, if it has one; engine 1 has none. Null for a tariff that is not offered (expired
 * since the sources were read, another article's): the line is then left as it is.
 */
export function kitLineSourcePatch(
  sources: Pick<EstimateLinePriceSources, "product_id" | "reference_price_cents" | "tariffs" | "article_supply_type_id">,
  key: KitLineSourceKey,
  isV3: boolean,
): KitLinePricePatch | null {
  const family = isV3 && sources.article_supply_type_id ? { supply_type_id: sources.article_supply_type_id } : {};
  if (key === "reference") {
    return {
      unit_price_ht_cents: sources.reference_price_cents,
      selected_supplier_price_id: null,
      ...(isV3 ? { fo_price_origin: selectedFoPriceOrigin({ price_source: "reference", product_id: sources.product_id, supplier_price_id: null }) } : {}),
      ...family,
    };
  }
  const tariff = sources.tariffs.find((entry) => entry.supplier_price_id === key);
  if (!tariff) return null;
  return {
    unit_price_ht_cents: tariff.line_price_cents,
    selected_supplier_price_id: tariff.supplier_price_id,
    ...(isV3 ? { fo_price_origin: selectedFoPriceOrigin({ product_id: sources.product_id, supplier_price_id: tariff.supplier_price_id, transport_mode: tariff.transport_mode }) } : {}),
    ...family,
  };
}

/** The local calendar day `YYYY-MM-DD`, the day the estimator reads the estimate on. */
export function localDay(date: Date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * When the tariff a line holds has expired (public.supplier_offer_validity_state, mirrored in supplier-offer-validity),
 * the first day it no longer counts: « Tarif expiré depuis le … ». Null when it is still valid, or its dates are
 * unknown.
 */
export function selectedTariffExpiredSince(
  tariff: { valid_from?: string | null; valid_to?: string | null } | null | undefined,
  today: string,
): string | null {
  if (!tariff?.valid_from || !tariff.valid_to) return null;
  if (supplierOfferValidityState(tariff.valid_from, tariff.valid_to, today) !== "expired") return null;
  const lastDay = supplierOfferValidityEnd(tariff.valid_from, tariff.valid_to);
  if (!lastDay) return null;
  const next = new Date(`${lastDay}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}
