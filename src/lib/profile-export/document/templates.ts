import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { resolveClientMailTexts, type ClientMailTemplates } from "@/lib/client-mail/contracts";
import { readClientMailTemplates } from "@/lib/client-mail/server";
import { CLIENT_MAIL_DOCUMENT_TYPES, renderClientMail, SAMPLE_CLIENT_MAIL_FACTS, STANDARD_CLIENT_MAIL_SIGNATURE } from "@/lib/client-mail/template";
import { DEFAULT_CONSULTATION_TEMPLATE, renderConsultationMessage, type ConsultationTemplate } from "@/lib/material-requests/consultation-template";
import { templateOfRecord, type ConsultationTemplates } from "@/lib/material-requests/consultation-template-contracts";
import { readConsultationTemplates } from "@/lib/material-requests/consultation-templates-server";
import { readBank, type OrderBank } from "@/lib/purchase-orders/templates";
import type { Entry } from "./contents";

const labels = { personal: "personnel", company: "entreprise", standard: "standard" };
const layouts = { classic: "Classique", visa: "Chantier avec visa", compact: "Achats détaillés" };
const fields = "Remplacez les champs entre accolades. Les passages entre crochets sont facultatifs.";

function clients(mails: ClientMailTemplates): Entry[] {
  return CLIENT_MAIL_DOCUMENT_TYPES.flatMap(type => {
    const current = resolveClientMailTexts(type, mails);
    const company = resolveClientMailTexts(type, mails, { level: "company" });
    const extra = (current.body.source === "personal" || current.subject.source === "personal") &&
      (company.body.source === "company" || company.subject.source === "company");
    return (extra ? [current, company] : [current]).map(({ subject, body }, i): Entry => {
      // The example must not pull the member's signature into a selection without it.
      const sample = renderClientMail({ subject: subject.text, body: body.text, signature: STANDARD_CLIENT_MAIL_SIGNATURE },
        { ...SAMPLE_CLIENT_MAIL_FACTS, documentType: type });
      const name = type === "quote" ? "Envoi du devis" : "Envoi du préchiffrage";
      return {
        chapter: "clients", title: name + (extra ? i ? " · Entreprise" : " · Personnel" : ""),
        detail: "Objet " + labels[subject.source] + " · Message " + labels[body.source],
        blocks: [
          { label: "Objet", text: subject.text }, { label: "Message", text: body.text },
          { label: "Exemple fictif", text: sample.subject + "\n\n" + sample.body },
          { label: "", text: fields },
        ],
      };
    });
  });
}

function example(template: ConsultationTemplate, withReferences: boolean) {
  return renderConsultationMessage({
    template, withReferences, affaireName: "Résidence des Tilleuls", supplierName: "Valmont", deliveryPlace: "site",
    lines: [{ position: 1, quantity: 10, unit: "u", designation: "Coude 90°", dimension: "DN 50",
      material: "Inox", precision: null, originalText: null, reference: null, supplierSku: "CD-50" }],
  });
}

function suppliers(templates: ConsultationTemplates): Entry[] {
  const personal = templateOfRecord(templates.personal);
  const company = templateOfRecord(templates.company);
  const active = personal ?? company ?? DEFAULT_CONSULTATION_TEMPLATE;
  const source = personal ? "personnel" : company ? "de l’entreprise" : "standard";
  const entries: Entry[] = [{
    chapter: "identity", title: "Présentation des messages", detail: "Consultations fournisseurs · Modèle " + source,
    blocks: [
      { label: "Format d’une ligne", text: active.line },
      { label: "Exemple fictif avec références", text: example({ message: "{lignes}", line: active.line }, true) },
      { label: "Exemple fictif sans références", text: example({ message: "{lignes}", line: active.line }, false) },
      { label: "", text: fields },
    ],
  }];
  function add(title: string, model: ConsultationTemplate) {
    entries.push({
      chapter: "suppliers", title, detail: "Demande de prix auprès d’un fournisseur",
      blocks: [{ label: "Modèle du message", text: model.message }, { label: "Modèle de ligne", text: model.line },
        { label: "Exemple fictif", text: example(model, true) }, { label: "", text: fields }],
    });
  }
  if (personal) add("Modèle personnel", personal);
  if (company) add("Modèle de l’entreprise", company);
  if (!company && !personal) add("Modèle standard", active);
  return entries;
}

function orders(bank: OrderBank): Entry[] {
  return bank.models.map(model => ({
    chapter: "orders", title: model.title,
    detail: "Bon de commande" + (model.id === bank.preferred ? " · Modèle par défaut" : ""),
    blocks: [
      { label: "Message de commande", text: model.message },
      { rows: [["Présentation", layouts[model.layout]], ["Encre", model.ink], ["Accent", model.accent]] },
      { label: "Exemple fictif de commande", text: "BC-027 · Valmont · Résidence des Tilleuls" },
      { header: true, rows: model.layout === "compact" ? [
        ["Désignation", "Quantité", "PU HT", "Total HT"],
        ["Vanne DN 20", "12 u", "24,80 €", "297,60 €"], ["Tube cuivre Ø 18", "48 m", "8,40 €", "403,20 €"],
        ["Total HT", "", "", "700,80 €"],
      ] : [["Désignation", "Référence", "Quantité"], ["Coude 90° DN 50", "CD-50", "10 u"], ["Tube cuivre Ø 18", "T18", "48 m"]] },
      ...(model.layout === "visa" ? [{ label: "Visa du fournisseur", text: "Date et signature" }] : []),
    ],
  }));
}

// Decode only a saved, bounded raster. Never resolve a user-provided URL or path.
export async function picture(value: string): Promise<Entry["logo"]> {
  const builtin = value === "hydro-v1";
  const match = /^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!builtin && !match) return;
  const bytes = builtin ? await readFile(path.join(process.cwd(), "public", "order-hydro-v1.jpg"))
    : Buffer.from(match![1], "base64");
  if (bytes.readUInt16BE(0) !== 0xffd8 && bytes.readUInt32BE(0) !== 0x89504e47) throw new Error("Logo illisible.");
  const { data, info } = await sharp(bytes, { limitInputPixels: 25000000 }).rotate()
    .resize(800, 360, { fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
  return { src: "data:image/png;base64," + data.toString("base64"), width: info.width, height: info.height };
}

export async function modelEntries(ctx: AuthenticatedTenantContext): Promise<Entry[]> {
  const [result, mails, consult, profile] = await Promise.all([
    ctx.supabase.rpc("read_order_template_bank", { p_tenant_id: ctx.tenantId }),
    readClientMailTemplates(), readConsultationTemplates(ctx.tenantId + "/" + ctx.userId),
    ctx.supabase.from("profiles").select("full_name, phone, job_title, work_email").eq("id", ctx.userId).single(),
  ]);
  if (result.error || profile.error || !profile.data) throw new Error("Profil indisponible.");
  const { bank, tenantId } = readBank(result.data);
  if ([tenantId, mails.tenant_id, consult.tenant_id].some(id => id !== ctx.tenantId)) throw new Error("Entreprise modifiée.");
  const c = bank.company;
  const p = profile.data;
  const rows = [
    ["Entreprise", c.name], ["Forme", c.form], ["Adresse", c.address], ["Téléphone", c.phone],
    ["Siège", c.seat], ["Capital", c.capital], ["SIREN", c.siren], ["RCS", c.registry],
    ["SIRET", c.siret], ["TVA", c.vat], ["Complément", c.additional],
  ].filter(row => row[1]);
  const signature = resolveClientMailTexts("quote", mails).signature;
  const contact = [p.full_name, p.job_title, p.phone, p.work_email].filter(Boolean).join("\n");
  const [format, ...supplierEntries] = suppliers(consult);
  return [
    { chapter: "identity", title: "Identité et logo", detail: "Coordonnées de l’entreprise",
      logo: await picture(c.logo), blocks: [{ rows }] },
    { chapter: "identity", title: "Signature professionnelle", detail: "Courriels clients · Modèle " + labels[signature.source],
      blocks: [{ label: "Signature", text: signature.text },
        ...(contact ? [{ label: "Coordonnées professionnelles enregistrées", text: contact }] : [])] },
    format, ...clients(mails), ...supplierEntries, ...orders(bank),
  ];
}
