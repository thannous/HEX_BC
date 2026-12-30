import "server-only";
import { price, rows, type Context, type Sheet } from "./workbook";

export async function labor({ supabase: db, tenantId, userId, has }: Context): Promise<Sheet[]> {
  const roles = await rows(() => db.from("labor_roles").select("id, name, hourly_rate_cents, is_active, position", { count: "exact" })
    .eq("tenant_id", tenantId).eq("user_id", userId).order("position"));
  const included = roles.filter(r => r.is_active || has("inactive"));
  const sheets: Sheet[] = [{
    title: "Qualifications", headers: ["Qualification", "Coût horaire", "Active", "Position", "ID qualification"],
    rows: included.map(r => [r.name, price(r.hourly_rate_cents), r.is_active ? "Oui" : "Non", r.position, r.id]),
  }];
  if (has("times")) {
    const products = await rows(() => db.from("products").select("id, reference, designation, unit, labor_role_id, labor_hours_per_unit, default_k_mo", { count: "exact" }).eq("tenant_id", tenantId));
    const ids = new Set(included.map(r => r.id));
    sheets.push({ title: "Temps de pose", headers: ["ID qualification", "Référence", "Désignation", "Unité", "Heures par unité", "K MO", "ID article"],
      rows: products.filter(p => p.labor_role_id && ids.has(p.labor_role_id)).map(p => [p.labor_role_id, p.reference, p.designation,
        p.unit, p.labor_hours_per_unit, p.default_k_mo, p.id]) });
  }
  return sheets;
}

export async function supplies({ supabase: db, tenantId, userId, has }: Context): Promise<Sheet[]> {
  const [types, preferences, suppliers] = await Promise.all([
    rows(() => db.from("supply_types").select("id, code, name, default_fo_provision, transport_fo_coefficient, preferred_supplier_id", { count: "exact" }).eq("tenant_id", tenantId)),
    rows(() => db.from("estimate_fo_preferences").select("id, supply_type_id, coefficient", { count: "exact" }).eq("tenant_id", tenantId).eq("user_id", userId)),
    has("preferred") ? rows(() => db.from("suppliers").select("id, name", { count: "exact" }).eq("tenant_id", tenantId)) : [],
  ]);
  const personal = new Map(preferences.map(p => [p.supply_type_id, p.coefficient]));
  const names = new Map(suppliers.map(s => [s.id, s.name]));
  return [{
    title: "Coefficients", headers: ["Famille", "Code", "Entreprise", "Transport", "Préférence personnelle", "ID famille", ...(has("preferred") ? ["Fournisseur préféré", "ID fournisseur"] : [])],
    rows: types.map(t => [t.name, t.code, t.default_fo_provision, t.transport_fo_coefficient, personal.get(t.id), t.id,
      ...(has("preferred") ? [names.get(t.preferred_supplier_id ?? ""), t.preferred_supplier_id] : [])]),
  }];
}

export async function customers({ supabase: db, tenantId, userId, isTenantAdmin, has }: Context): Promise<Sheet[]> {
  const companies = await rows(() => db.from("customers").select("id, name", { count: "exact" }).eq("tenant_id", tenantId).order("name"));
  const sheets: Sheet[] = [{ title: "Clients", headers: ["ID client", "Société"], rows: companies.map(c => [c.id, c.name]) }];
  if (has("contacts")) {
    const contacts = await rows(() => db.from("customer_contacts").select("id, customer_id, civility, first_name, last_name, job_title, email, phone", { count: "exact" })
      .eq("tenant_id", tenantId).order("customer_id").order("position"));
    sheets.push({ title: "Interlocuteurs", headers: ["ID client", "Civilité", "Prénom", "Nom", "Fonction", "Courriel", "Téléphone", "ID contact"],
      rows: contacts.map(c => [c.customer_id, c.civility, c.first_name, c.last_name, c.job_title, c.email, c.phone, c.id]) });
  }
  if (has("projects")) {
    const projects = await rows(() => {
      const q = db.from("estimate_projects").select("id, name, reference, customer_id, customer_contact_id", { count: "exact" })
        .eq("tenant_id", tenantId).eq("is_archived", false).not("customer_id", "is", null);
      return isTenantAdmin ? q : q.eq("user_id", userId);
    });
    sheets.push({ title: "Affaires", headers: ["ID client", "ID contact", "Affaire", "Référence", "ID affaire"],
      rows: projects.map(p => [p.customer_id, p.customer_contact_id, p.name, p.reference, p.id]) });
  }
  return sheets;
}

export async function suppliers({ supabase: db, tenantId, has }: Context): Promise<Sheet[]> {
  const entries = await rows(() => db.from("suppliers").select("id, name, is_active, siret, vat_number, payment_terms, contact_name, address, postal_code, city, country, email, phone",
    { count: "exact" }).eq("tenant_id", tenantId).order("name"));
  const sheets: Sheet[] = [{
    title: "Fournisseurs", headers: ["ID fournisseur", "Nom", "Actif", "SIRET", "TVA", "Paiement",
      ...(has("supplierContacts") ? ["Contact", "Courriel", "Téléphone", "Adresse", "Code postal", "Ville", "Pays"] : [])],
    rows: entries.map(s => [s.id, s.name, s.is_active ? "Oui" : "Non", s.siret, s.vat_number, s.payment_terms,
      ...(has("supplierContacts") ? [s.contact_name, s.email, s.phone, s.address, s.postal_code, s.city, s.country] : [])]),
  }];
  if (has("references")) {
    const refs = await rows(() => db.from("supplier_pricebook").select("id, supplier_id, supplier_sku, product_id", { count: "exact" }).eq("tenant_id", tenantId));
    sheets.push({ title: "Références", headers: ["ID fournisseur", "Référence d’achat", "ID article", "ID tarif"],
      rows: refs.map(r => [r.supplier_id, r.supplier_sku, r.product_id, r.id]) });
  }
  return sheets;
}
