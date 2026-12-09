import { z } from "zod";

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

/** True when at least one article line has a valid tariff: otherwise there is nothing to choose. */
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
