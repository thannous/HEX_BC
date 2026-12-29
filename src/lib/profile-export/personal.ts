import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";

import { readClientMailTemplates } from "@/lib/client-mail/server";
import { loadEstimateTemplateItems } from "@/lib/estimates/estimate-template-helpers";
import { readConsultationTemplates } from "@/lib/material-requests/consultation-templates-server";
import { readBank } from "@/lib/purchase-orders/templates";
import { itemTemplateDefinitionSchema } from "@/lib/takeoff/item-template";
import { readPublishedItemTemplate } from "@/lib/takeoff/item-template-server";
import type { Section } from "./selection";
import { excel, price, rows, textFile, type Context, type Output, type Sheet } from "./workbook";

type Bank = ReturnType<typeof readBank>["bank"];

async function identity({ supabase, userId, has }: Context, c: Bank["company"]): Promise<Sheet[]> {
  const sheets: Sheet[] = [{
    title: "Entreprise", headers: ["Champ", "Valeur"],
    rows: [
      ["Raison sociale", c.name], ["Adresse", c.address], ["Téléphone", c.phone], ["Siège", c.seat],
      ["Forme", c.form], ["Capital", c.capital], ["SIREN", c.siren], ["RCS", c.registry],
      ["SIRET", c.siret], ["TVA", c.vat], ["Complément", c.additional],
    ],
  }];
  if (has("personal")) {
    const { data: p, error } = await supabase.from("profiles")
      .select("full_name, phone, job_title, work_email").eq("id", userId).single();
    if (error || !p) throw new Error("Profil indisponible.");
    sheets.push({ title: "Profil", headers: ["Nom", "Téléphone", "Fonction", "Courriel professionnel"],
      rows: [[p.full_name, p.phone, p.job_title, p.work_email]] });
  }
  return sheets;
}

async function companyFiles(ctx: Context, c: Bank["company"], notes: string[]) {
  const files: Output[] = [excel("Parametres/Identite", "Identité professionnelle enregistrée", () => identity(ctx, c))];
  if (ctx.has("logo")) {
    if (!c.logo) notes.push("Aucun logo enregistré.");
    else files.push({
      name: "Parametres/Logo.jpg", detail: "Logo de l’entreprise",
      read: async () => c.logo === "hydro-v1"
        ? readFile(path.join(process.cwd(), "public", "order-hydro-v1.jpg"))
        : Buffer.from(c.logo.slice("data:image/jpeg;base64,".length), "base64"),
    });
  }
  if (ctx.has("terms")) {
    const { data, error } = await ctx.supabase.from("estimate_terms_templates").select("title, body, version")
      .eq("tenant_id", ctx.tenantId).eq("is_active", true).maybeSingle();
    if (error) throw new Error("CGV indisponibles.");
    if (!data) notes.push("Aucune condition générale de vente active.");
    else files.push(textFile("Parametres/CGV.txt", "Conditions générales de vente",
      async () => [data.title, "Version " + data.version, "", data.body].join("\n")));
  }
  return files;
}

async function messages(tenantId: string, userId: string): Promise<Sheet> {
  const [mails, consultations] = await Promise.all([
    readClientMailTemplates(), readConsultationTemplates(tenantId + "/" + userId),
  ]);
  if (mails.tenant_id !== tenantId || consultations.tenant_id !== tenantId || !mails.available || !consultations.available) {
    throw new Error("Modèles de messages indisponibles.");
  }
  return {
    title: "Messages", headers: ["Portée", "Document", "Objet", "Message", "Ligne ou signature"],
    rows: (["personal", "company"] as const).flatMap(scope => {
      const label = scope === "personal" ? "Personnel" : "Entreprise";
      const m = mails[scope];
      const c = consultations[scope];
      return [
        [label, "Avant-projet", m?.preliminary_subject, m?.preliminary_body, null],
        [label, "Devis", m?.quote_subject, m?.quote_body, scope === "personal" ? mails.personal?.signature : null],
        [label, "Consultation", null, c?.message_template, c?.line_template],
      ].filter(row => row.slice(2).some(Boolean));
    }),
  };
}

async function models({ supabase, tenantId, userId, has }: Context, bank: Bank) {
  const templates = await rows(() => supabase.from("estimate_templates").select(
    "id, name, description, currency, validite_jours, tax_rate_bp, global_coefficient, sale_coefficient_fo, sale_coefficient_mo, margin_mode, margin_bp, margin_multiplier, discount_mode, discount_bp, discount_amount_cents, discount_steps, rounding_mode, rounding_step_cents",
    { count: "exact" }).eq("tenant_id", tenantId).order("name"));
  const lines: Sheet = {
    title: "Lignes", headers: ["ID modèle", "ID ligne", "ID parent", "Position", "Type", "Désignation", "Description",
      "Unité", "Quantité", "Prix unitaire HT", "K FO", "K MO", "Heures", "ID famille", "ID qualification", "TVA (pb)", "Nature",
      "Statut prix", "Heures par unité", "Majoration", "Heures atelier", "Atelier par unité", "K MO atelier", "ID qualification atelier",
      "Heures chantier", "Chantier par unité", "K MO chantier", "ID qualification chantier", "K FO manuel"],
    rows: [],
  };
  for (const t of templates) {
    const items = await loadEstimateTemplateItems({ supabase, tenantId, templateId: t.id });
    for (const l of items) {
      if (l.template_id !== t.id || l.tenant_id !== tenantId) throw new Error("Modèle incohérent.");
      lines.rows.push([t.id, l.id, l.parent_id, l.position, l.item_type, l.title, l.description,
        l.unit_code, l.quantity, price(l.unit_price_ht_cents), l.k_fo, l.k_mo, l.h_mo,
        l.supply_type_id, l.labor_role_id, l.tax_rate_bp, l.line_nature, l.pricing_status, l.h_mo_per_unit, l.h_mo_majoration,
        l.h_mo_atelier, l.h_mo_atelier_per_unit, l.k_mo_atelier, l.labor_role_atelier_id, l.h_mo_chantier,
        l.h_mo_chantier_per_unit, l.k_mo_chantier, l.labor_role_chantier_id, l.k_fo_manual]);
    }
  }
  const sheets: Sheet[] = [{
    title: "Devis", headers: ["ID modèle", "Nom", "Description", "Devise", "Validité (jours)", "TVA (pb)", "Coefficient",
      "Vente FO", "Vente MO", "Marge", "Marge (pb)", "Multiplicateur", "Remise", "Remise (pb)", "Montant remise", "Arrondi", "Pas", "Paliers de remise (pb)"],
    rows: templates.map(t => [t.id, t.name, t.description, t.currency, t.validite_jours, t.tax_rate_bp, t.global_coefficient,
      t.sale_coefficient_fo, t.sale_coefficient_mo, t.margin_mode, t.margin_bp, t.margin_multiplier, t.discount_mode,
      t.discount_bp, price(t.discount_amount_cents), t.rounding_mode, price(t.rounding_step_cents),
      Array.isArray(t.discount_steps) ? t.discount_steps.filter(step => typeof step === "number").join(", ") : null]),
  }, lines, {
    title: "Bons de commande", headers: ["ID modèle", "Titre", "Présentation", "Encre", "Accent", "Message", "Par défaut"],
    rows: bank.models.map(m => [m.id, m.title, m.layout, m.ink, m.accent, m.message, m.id === bank.preferred]),
  }];
  if (has("texts")) sheets.push(await messages(tenantId, userId));
  return sheets;
}

async function outlines({ supabase, tenantId, userId, has }: Context) {
  const personal = await rows(() => supabase.from("takeoff_personal_item_templates")
    .select("id, revision, definition", { count: "exact" }).eq("tenant_id", tenantId).eq("owner_id", userId));
  const definitions = personal.map(t => ({
    id: t.id, scope: "Personnel", revision: t.revision, definition: itemTemplateDefinitionSchema.parse(t.definition),
  }));
  if (has("published")) {
    const t = await readPublishedItemTemplate(supabase, tenantId, "plomberie");
    if (t.publicationId) definitions.push({ id: t.publicationId, scope: "Entreprise", revision: t.version, definition: t.definition });
  }
  return definitions;
}

async function outlineSheets(ctx: Context, definitions: Awaited<ReturnType<typeof outlines>>): Promise<Sheet[]> {
  const [kits, products] = await Promise.all([
    rows(() => ctx.supabase.from("estimate_assemblies").select("id, reference_code", { count: "exact" }).eq("tenant_id", ctx.tenantId)),
    rows(() => ctx.supabase.from("products").select("id, reference", { count: "exact" }).eq("tenant_id", ctx.tenantId)),
  ]);
  const refs = new Map<string, string[]>();
  function add(code: string | null, kind: string) {
    if (code) refs.set(code, [...(refs.get(code) ?? []), kind]);
  }
  for (const k of kits) add(k.reference_code, "Ouvrage " + k.id);
  for (const p of products) add(p.reference, "Article " + p.id);
  return [{
    title: "Gabarits", headers: ["Gabarit", "Portée", "Version", "ID gabarit"],
    rows: definitions.map(d => [d.definition.title, d.scope, d.revision, d.id]),
  }, {
    title: "Postes", headers: ["Gabarit", "Famille", "Poste", "Unité", "Base de mesure", "Référence", "Correspondances exactes", "ID gabarit", "ID famille", "ID poste"],
    rows: definitions.flatMap(d => d.definition.families.flatMap(f => f.lines.map(l => [
      d.definition.title, f.title, l.label, l.expectedUnit, l.measurementBasis, l.reference,
      l.reference ? refs.get(l.reference)?.join(", ") ?? "Introuvable" : null, d.id, f.id, l.id,
    ]))),
  }];
}

export async function personalFiles(ctx: Context, items: Section[], notes: string[]) {
  const files: Output[] = [];
  if (items.includes("company") || items.includes("models")) {
    const { data, error } = await ctx.supabase.rpc("read_order_template_bank", { p_tenant_id: ctx.tenantId });
    if (error) throw new Error("Entreprise indisponible.");
    const { bank, tenantId } = readBank(data);
    if (tenantId !== ctx.tenantId) throw new Error("Entreprise modifiée.");
    if (items.includes("company")) files.push(...await companyFiles(ctx, bank.company, notes));
    if (items.includes("models")) {
      let sheets: Promise<Sheet[]> | undefined;
      const load = () => sheets ??= models(ctx, bank);
      files.push(excel("Modeles/Modeles", "Chiffrages et documents", load));
      if (ctx.has("modelsJson")) files.push(textFile("Modeles/Modeles.json", "Structure des modèles",
        async () => JSON.stringify(await load(), null, 2)));
    }
  }
  if (items.includes("outlines")) {
    const definitions = await outlines(ctx);
    if (!definitions.length) notes.push("Aucun gabarit personnalisé dans la sélection.");
    else {
      files.push(excel("Modeles/Gabarits", "Postes et références", () => outlineSheets(ctx, definitions)));
      if (ctx.has("outlinesJson")) files.push(textFile("Modeles/Gabarits.json", "Structure des gabarits",
        async () => JSON.stringify(definitions, null, 2)));
    }
  }
  return files;
}
