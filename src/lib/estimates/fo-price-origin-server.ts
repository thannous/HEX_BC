import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { badRequest, mapSupabaseError } from "@/lib/http/api-response";
import { articleFoTypeId, clearStaleFoPriceOrigin, readFoPriceOrigin, sameFoPriceOrigin, sameFoPriceSelection, type FoPriceLine } from "./fo-price-origin";

type Line = FoPriceLine & { supply_type_id?: string | null };
type Offer = { id: string; product_id: string; transport_mode: "included" | "excluded" | null };
type Product = { id: string; product_type: string | null; supply_type_id: string | null; reference_transport_mode: string | null };
type SupplyType = { id: string; code: string; name: string };

/** SQL-trigger mirror. Batched preparation loads references once, never one HTTP call per line. */
export function createFoPriceResolver(supabase: SupabaseClient<Database>, tenantId: string) {
  const offers = new Map<string, Offer>();
  const products = new Map<string, Product>();
  const retained = new Set<string>();
  let types: SupplyType[] | undefined;

  async function preload(lines: readonly Line[]) {
    const offerIds = [...new Set(lines.map(line => line.selected_supplier_price_id).filter((id): id is string => Boolean(id)))];
    const tokens = [...new Set(lines.map(line => readFoPriceOrigin(line.fo_price_origin)?.selection_id).filter((id): id is string => Boolean(id)))];
    if (tokens.length) {
      const { data, error } = await readAllRowsInChunks(tokens, chunk =>
        supabase.from("estimate_items").select("id, fo_price_origin", { count: "exact" })
          .eq("tenant_id", tenantId).in("fo_price_origin->>selection_id", chunk));
      if (error) throw mapSupabaseError(error, "Impossible de lire la provenance conservée.");
      for (const row of data ?? []) {
        const origin = readFoPriceOrigin(row.fo_price_origin);
        if (origin) retained.add(JSON.stringify(origin));
      }
    }
    if (offerIds.length) {
      const { data, error } = await selectInChunks(offerIds, chunk => supabase.from("supplier_pricebook").select("id, product_id, transport_mode")
        .eq("tenant_id", tenantId).in("id", chunk));
      if (error) throw mapSupabaseError(error, "Impossible de lire le transport des offres.");
      for (const offer of data ?? []) offers.set(offer.id, offer);
    }
    const productIds = [...new Set([...lines.map(line => line.product_id), ...[...offers.values()].map(offer => offer.product_id)]
      .filter((id): id is string => Boolean(id)))];
    if (productIds.length) {
      const { data, error } = await selectInChunks(productIds, chunk => supabase.from("products").select("id, product_type, supply_type_id, reference_transport_mode")
        .eq("tenant_id", tenantId).in("id", chunk));
      if (error) throw mapSupabaseError(error, "Impossible de lire les références de fourniture.");
      for (const product of data ?? []) products.set(product.id, product);
    }
    if (!types && lines.length) {
      const { data, error } = await readAllRows(() => supabase.from("supply_types").select("id, code, name", { count: "exact" }).eq("tenant_id", tenantId));
      if (error) throw mapSupabaseError(error, "Impossible de lire les familles de fourniture.");
      types = data ?? [];
    }
  }

  /**
   * `statesNoOrigin`: this update names a null origin (an undo back to a price typed by hand). The merged line cannot
   * tell it from an origin the update does not mention; the SQL writer passes it to the trigger as {}.
   */
  async function resolve<T extends Line>(next: T, previous?: Line, statesNoOrigin = false): Promise<T> {
    if (previous ? statesNoOrigin : Object.hasOwn(next, "fo_price_origin") && next.fo_price_origin === null) return next;
    const origin = readFoPriceOrigin(next.fo_price_origin);
    // TI-541: a site cost newly typed for this quote, or copied with its line. It reads nothing from the catalogue,
    // wins over the article of the line and cannot keep a catalogue offer selected, as in the SQL trigger, which
    // also reads any change of the saved origin as a new site cost.
    if (origin?.kind === "site" && (!previous || !sameFoPriceOrigin(previous.fo_price_origin, next.fo_price_origin))) {
      if (next.selected_supplier_price_id) throw badRequest("Un coût chantier remplace l’offre du catalogue : retirez d’abord l’offre retenue.");
      return next;
    }
    const newOffer = Boolean(next.selected_supplier_price_id && next.selected_supplier_price_id !== previous?.selected_supplier_price_id);
    const newProduct = Boolean(next.product_id && next.product_id !== previous?.product_id);
    const selected = !previous || newOffer || newProduct || !sameFoPriceSelection(previous, next) && origin !== null;
    if (!selected) return previous ? clearStaleFoPriceOrigin(previous, next) : next;
    // Manual source-free creations need no catalogue lookup. A retained origin
    // still passes through the copy check even if its source FK was cleared.
    if (!origin && !next.selected_supplier_price_id && !next.product_id) return { ...next, fo_price_origin: null };
    if (!types) await preload([next]);
    // Copies keep a snapshot already recorded in this tenant. Later catalogue edits are irrelevant.
    if (!previous && origin && retained.has(JSON.stringify(origin)) && (next.selected_supplier_price_id ? origin.kind === "supplier" && origin.source_id === next.selected_supplier_price_id : !next.product_id || origin.kind === "reference" && origin.source_id === next.product_id)) return next;
    if (!next.selected_supplier_price_id && !next.product_id) return { ...next, fo_price_origin: null };
    const offer = next.selected_supplier_price_id ? offers.get(next.selected_supplier_price_id) : null;
    if (next.selected_supplier_price_id && (!offer || next.product_id && next.product_id !== offer.product_id)) {
      throw badRequest("L’offre ne correspond pas à l’article de la ligne.");
    }
    const product = products.get(offer?.product_id ?? next.product_id ?? "");
    if (!product) throw badRequest("Article de fourniture invalide.");
    const mode = offer ? offer.transport_mode : product.reference_transport_mode;
    const sourceId = offer?.id ?? product.id;
    const kind = offer ? "supplier" : "reference";
    // A complete origin of this very source states the whole supply: an undo, a line created again, or a choice sent
    // with its family. The family is the one written, none included.
    const stated = origin?.kind === kind && origin.source_id === sourceId
      && (!previous || !sameFoPriceOrigin(previous.fo_price_origin, next.fo_price_origin));
    return { ...next,
      // A family changed by this write is kept too. Otherwise the article gives its own, or the line keeps the one it has.
      supply_type_id: !stated && (!next.supply_type_id || previous && next.supply_type_id === previous.supply_type_id)
        ? articleFoTypeId(product, types ?? []) ?? next.supply_type_id : next.supply_type_id,
      fo_price_origin: { selection_id: origin?.selection_id ?? sourceId, kind,
        source_id: sourceId, transport_mode: mode === "included" || mode === "excluded" ? mode : null },
    };
  }
  return Object.assign(resolve, { preload });
}
