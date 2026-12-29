import "server-only";

import { hasArticleReferencePrice, isArticleToChooseLine, readLineHoursPerUnit } from "@/lib/estimates/assembly-article-link";
import { isSupplierOfferPriceEligible, supplierOfferZeroPriceLabel } from "@/lib/estimates/supplier-offer-price";
import { isRecord } from "@/lib/value-guards";
import { price, rows, type Context, type Sheet } from "./workbook";

const yes = (flag: boolean) => flag ? "Oui" : "Non";

export async function articles({ supabase: db, tenantId, userId, has }: Context): Promise<Sheet[]> {
  const [products, families, roles] = await Promise.all([
    rows(() => db.from("products").select(
      "id, reference, designation, unit, supply_type_id, unit_price_cents, reference_price_validation_id, reference_price_source_date, material, grade, dimensions, standard, product_type, labor_role_id, labor_hours_per_unit, default_k_fo, default_k_mo, is_active, catalogue_status, reference_quantity, reference_transport_mode, updated_at",
      { count: "exact" }).eq("tenant_id", tenantId).order("designation")),
    rows(() => db.from("supply_types").select("id, name", { count: "exact" }).eq("tenant_id", tenantId)),
    has("pose") ? rows(() => db.from("labor_roles").select("id, name", { count: "exact" })
      .eq("tenant_id", tenantId).eq("user_id", userId)) : [],
  ]);
  const family = new Map(families.map(x => [x.id, x.name]));
  const role = new Map(roles.map(x => [x.id, x.name]));
  const sheets: Sheet[] = [{
    title: "Articles",
    headers: ["Référence", "Désignation", "Unité", "Prix de référence HT", "Famille", "Type", "Matière", "Nuance", "Dimensions", "Norme", "Actif", "Statut", "Mise à jour", "ID article", "ID famille"],
    rows: products.map(p => [p.reference, p.designation, p.unit,
      hasArticleReferencePrice(p) ? price(p.unit_price_cents) : null,
      family.get(p.supply_type_id ?? ""), p.product_type, p.material, p.grade, p.dimensions, p.standard,
      yes(p.is_active), p.catalogue_status, p.updated_at, p.id, p.supply_type_id]),
  }];
  if (has("pose")) sheets.push({
    title: "Pose", headers: ["ID article", "Référence", "Qualification", "Heures par unité", "K FO", "K MO", "ID qualification"],
    rows: products.map(p => [p.id, p.reference, role.get(p.labor_role_id ?? ""), p.labor_hours_per_unit,
      p.default_k_fo, p.default_k_mo, role.has(p.labor_role_id ?? "") ? p.labor_role_id : null]),
  });
  if (has("sources")) sheets.push({
    title: "Sources de prix", headers: ["ID article", "Référence", "Date source", "Quantité de référence", "Transport", "ID validation"],
    rows: products.map(p => [p.id, p.reference, p.reference_price_source_date, p.reference_quantity, p.reference_transport_mode, p.reference_price_validation_id]),
  });
  return sheets;
}

/** Preserve the graph, including parent/child quantities. Flattening the UI's kit rows loses these links. */
export async function assemblies({ supabase: db, tenantId, userId }: Context): Promise<Sheet[]> {
  const [kits, lines, members, products, roles] = await Promise.all([
    rows(() => db.from("estimate_assemblies").select("id, reference_code, name, description, unit, ds_cents, review_state, updated_at", { count: "exact" })
      .eq("tenant_id", tenantId).order("name")),
    rows(() => db.from("estimate_assembly_items").select("id, assembly_id, position, cost_type, title, product_id, unit, default_quantity, unit_cost_ht_cents, h_mo, k_mo, k_fo, labor_role_id, supply_type_id, loss_coeff_bp, yield_value, yield_unit, source_metadata",
      { count: "exact" }).eq("tenant_id", tenantId).order("assembly_id").order("position")),
    rows(() => db.from("estimate_assembly_members").select("id, parent_assembly_id, child_assembly_id, position, quantity", { count: "exact" })
      .eq("tenant_id", tenantId).order("parent_assembly_id").order("position")),
    rows(() => db.from("products").select("id, reference, unit_price_cents, reference_price_validation_id", { count: "exact" }).eq("tenant_id", tenantId)),
    rows(() => db.from("labor_roles").select("id, name", { count: "exact" }).eq("tenant_id", tenantId).eq("user_id", userId)),
  ]);
  const code = new Map(kits.map(k => [k.id, k.reference_code ?? k.name]));
  const ref = new Map(products.map(p => [p.id, p]));
  const role = new Map(roles.map(r => [r.id, r.name]));
  return [{
    title: "Ouvrages", headers: ["Code", "Désignation", "Unité", "Déboursé sec HT", "Description", "État", "Mise à jour", "ID ouvrage"],
    rows: kits.map(k => [k.reference_code, k.name, k.unit, price(k.ds_cents), k.description, k.review_state, k.updated_at, k.id]),
  }, {
    title: "Compositions", headers: ["Ouvrage", "Position", "Type", "Désignation", "Réf. article", "Quantité", "Unité", "Coût unitaire HT", "Heures", "K MO", "K FO", "Qualification", "Perte (pb)", "Rendement", "Unité rendement", "ID ligne", "ID ouvrage", "ID article", "ID famille", "ID qualification", "Heures par unité"],
    rows: lines.map(l => {
      const article = ref.get(l.product_id ?? "");
      const missing = l.product_id ? !article || !hasArticleReferencePrice(article) : isArticleToChooseLine(l);
      return [code.get(l.assembly_id), l.position, l.cost_type, l.title, article?.reference, l.default_quantity,
        l.unit, missing ? null : price(article?.unit_price_cents ?? l.unit_cost_ht_cents), l.h_mo, l.k_mo, l.k_fo,
        role.get(l.labor_role_id ?? ""), l.loss_coeff_bp, l.yield_value, l.yield_unit,
        l.id, l.assembly_id, l.product_id, l.supply_type_id, role.has(l.labor_role_id ?? "") ? l.labor_role_id : null,
        isRecord(l.source_metadata) ? readLineHoursPerUnit(l.source_metadata, l.default_quantity ?? 1, l.h_mo ?? 0) : null];
    }),
  }, {
    title: "Sous-ouvrages", headers: ["Parent", "Position", "Sous-ouvrage", "Quantité", "ID parent", "ID enfant", "ID lien"],
    rows: members.map(m => [code.get(m.parent_assembly_id), m.position, code.get(m.child_assembly_id), m.quantity,
      m.parent_assembly_id, m.child_assembly_id, m.id]),
  }];
}

export async function prices({ supabase: db, tenantId, has }: Context): Promise<Sheet[]> {
  const [offers, suppliers, products] = await Promise.all([
    rows(() => db.from("supplier_pricebook").select("id, product_id, supplier_id, supplier_sku, unit, unit_price_cents, zero_price_kind, currency, valid_from, valid_to, min_quantity, transport_mode, purchase_rounding, estimate_unit_code, estimate_units_per_purchase_unit, is_active",
      { count: "exact" }).eq("tenant_id", tenantId)),
    rows(() => db.from("suppliers").select("id, name", { count: "exact" }).eq("tenant_id", tenantId)),
    rows(() => db.from("products").select("id, reference, designation", { count: "exact" }).eq("tenant_id", tenantId)),
  ]);
  const product = new Map(products.map(p => [p.id, p]));
  const supplier = new Map(suppliers.map(s => [s.id, s.name]));
  const today = new Date().toISOString().slice(0, 10);
  const included = offers.filter(o => has("expired") || (o.is_active && (!o.valid_from || o.valid_from <= today) && (!o.valid_to || o.valid_to >= today)));
  const sheets: Sheet[] = [{
    title: "Tarifs", headers: ["Fournisseur", "Réf. achat", "Réf. article", "Désignation", "Prix HT", "Devise", "Unité", "Du", "Au", "Actif", "ID tarif", "ID article", "ID fournisseur", "Nature du prix nul"],
    rows: included.map(o => [supplier.get(o.supplier_id), o.supplier_sku, product.get(o.product_id)?.reference,
      product.get(o.product_id)?.designation, isSupplierOfferPriceEligible(o) ? price(o.unit_price_cents) : null,
      o.currency, o.unit, o.valid_from, o.valid_to, yes(o.is_active), o.id, o.product_id, o.supplier_id, supplierOfferZeroPriceLabel(o.zero_price_kind)]),
  }];
  if (has("conditions")) sheets.push({
    title: "Conditions", headers: ["ID tarif", "Minimum", "Transport", "Arrondi", "Unité devis", "Unités par achat"],
    rows: included.map(o => [o.id, o.min_quantity, o.transport_mode, o.purchase_rounding, o.estimate_unit_code, o.estimate_units_per_purchase_unit]),
  });
  return sheets;
}
