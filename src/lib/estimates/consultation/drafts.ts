import Decimal from "decimal.js";
import { z } from "zod";
import { isValidDateOnly } from "@/lib/date-only";
import { SUPPORTED_ESTIMATE_CURRENCIES, type SupportedEstimateCurrency } from "@/lib/money";
import { consultationLineParts, competitionNeedsType, type ConsultationLine } from "@/lib/material-requests/consultation-message";
import { consultationMessageProblem, consultationTemplateRefusals, renderPreparedConsultation, type ConsultationTemplate } from "@/lib/material-requests/consultation-template";
import { MATERIAL_REQUEST_QUOTE_MESSAGE_MAX } from "@/lib/material-requests/quote-contracts";
import { formatDecimalInput, parseAmountCents, parseQuantity } from "@/lib/numeric-input/parsers";

import { type Need } from "./needs";

const manualSchema = z.object({
  key: z.string(), title: z.string(), unit: z.string(), lot: z.string(), quantity: z.number().positive(),
  catalogue: z.object({ id: z.uuid(), reference: z.string().trim().min(1).max(255) }).optional(),
});
const lineSchema = z.object({
  marker: z.string().regex(/^A\d+$/).optional(), provisional: z.boolean().optional(),
  key: z.string(), basis: z.string(), title: z.string(), unit: z.string(), details: z.string(),
  quantity: z.number().positive(), measured: z.number().nullable(), estimate: z.number().nullable(),
  sources: z.array(z.string()), lines: z.array(z.string()), indices: z.array(z.string()),
});
export const requestTypes = {
  supply: "Merci de me transmettre vos prix unitaires HT et vos délais.",
  sizing: "Merci de dimensionner les articles suivants et de préciser vos choix, prix HT et délais.",
  service: "Merci de détailler les prix HT de la fourniture et de la prestation, avec vos délais.",
};
export const INTERNAL_NOTE_LIMIT = 4000;
const quoteFileSchema = z.object({
  name: z.string().min(1).max(255),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  format: z.enum(["pdf", "xlsx"]),
});
export type QuoteFile = z.infer<typeof quoteFileSchema>;
const recipientSchema = z.object({
  address: z.string().max(254).optional(), subject: z.string().max(240).optional(),
  greeting: z.string().max(160).optional(), closing: z.string().max(2000).optional(),
  requested: z.boolean().optional(), message: z.string().max(MATERIAL_REQUEST_QUOTE_MESSAGE_MAX).optional()
    .describe("Texte envoyé quand le modèle personnel a remplacé celui du brouillon."),
  validUntil: z.string().optional(),
  supplierId: z.uuid().optional(), transport: z.enum(["included","excluded"]).optional(),
  token: z.uuid().optional(), supplier: z.string(), deadline: z.string(), date: z.string(), reference: z.string(),
  kind: z.enum(["supply", "sizing", "service"]).optional(), intro: z.string().optional(),
  logo: z.string().max(140000).regex(/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/).optional(),
  signature: z.string().optional(), project: z.string().optional(), conditions: z.string().optional(),
  internalNote: z.string().max(INTERNAL_NOTE_LIMIT).optional(),
  quoteFiles: z.array(quoteFileSchema).max(20).optional(),
  articles: z.array(z.object({ family: z.string().optional(), ref: z.string().optional(), excluded: z.boolean().optional(),
    retained: z.boolean().optional(), reusable: z.boolean().optional(), pack: z.number().positive().optional(),
    publicPrice: z.string().max(30).optional(), discount: z.string().max(30).optional(),
    proof: z.string().max(200).optional(), articleName: z.string().max(240).optional(),
    quoteRef: z.string().max(120).optional(), sourceId: z.string().max(120).optional(),
    unitOnly: z.boolean().optional(), delay: z.string().optional(), title: z.string(), details: z.string(), price: z.string() })),
});
const batchSchema = z.object({ lines: z.array(lineSchema), recipients: z.array(recipientSchema), created: z.string(),
  whole: z.array(z.string()).optional(), group: z.uuid().optional(), title: z.string().max(120).optional(),
  currency: z.enum(SUPPORTED_ESTIMATE_CURRENCIES), knownPostes: z.array(z.string()) });
export const workspaceSchema = z.object({
  preparation: z.object({ index: z.number().int().min(-1), title: z.string().max(120) }).optional(),
  names: z.string().optional(), deadline: z.string().optional(), early: z.boolean().optional(),
  whole: z.array(z.string()), manual: z.array(manualSchema),
  choices: z.record(z.string(), z.object({ selected: z.boolean(), amount: z.string(), basis: z.string() })),
  batches: z.array(batchSchema.refine(b => b.recipients.length > 0 &&
    b.recipients.every(r => r.articles.length === b.lines.length))),
});
export const workspaceInput = z.object({
  scope: z.string(), revision: z.uuid().nullable(), work: workspaceSchema,
  supportsArticleLinks: z.literal(true).optional(), supportsPrivateFields: z.literal(true).optional(), supportsNetPrices: z.literal(true).optional(),
  supportsSentMessages: z.literal(true).optional(),
}).strict();
export type Workspace = z.infer<typeof workspaceSchema>;
function hasArticleLinks(work: Workspace) {
  return work.manual.some(entry => !!entry.catalogue);
}
function hasPrivateFields(work: Workspace) {
  return work.batches.some(b => b.recipients.some(r => r.internalNote || r.quoteFiles?.length));
}
function hasNetPrices(work: Workspace) {
  return work.batches.some(b => b.recipients.some(r => r.supplierId || r.transport ||
    r.articles.some(a => a.retained !== undefined || a.reusable !== undefined || a.pack !== undefined ||
      a.publicPrice !== undefined || a.discount !== undefined)));
}
function hasSentMessages(work: Workspace) {
  return work.batches.some(b => b.recipients.some(r => r.message));
}
// A client that predates a field strips it on save. Each flag states that the client keeps that content.
const contentKeptBy = {
  supportsArticleLinks: hasArticleLinks, supportsPrivateFields: hasPrivateFields, supportsNetPrices: hasNetPrices,
  supportsSentMessages: hasSentMessages,
};
type SupportFlag = keyof typeof contentKeptBy;
export type ClientSupport = Partial<Record<SupportFlag, boolean>>;
export const supportFlags = Object.keys(contentKeptBy) as SupportFlag[];
export const currentSupport = {
  supportsArticleLinks: true, supportsPrivateFields: true, supportsNetPrices: true, supportsSentMessages: true,
} as const satisfies Record<SupportFlag, true>;

/** The content of `work` that a client with this support would erase on save. */
export function lostContent(support: ClientSupport, work: Workspace | null) {
  return work ? supportFlags.filter(flag => !support[flag] && contentKeptBy[flag](work)) : [];
}
export type Batch = z.infer<typeof batchSchema>;
export type Recipient = z.infer<typeof recipientSchema>;
type DraftLine = Batch["lines"][number];

export function hasSupplierReply(recipient: Recipient) {
  return !!recipient.quoteFiles?.length || recipient.articles.some(a => a.price.trim() || a.delay?.trim()) ||
    !!(recipient.date || recipient.reference || recipient.conditions || recipient.validUntil);
}

const offerTerms = ["reference", "date", "validUntil", "transport"] as const;

/** New terms void the choices already made on this offer. On an estimate, its prices also stop being proposed to the catalogue. */
export function withRecipientFields(r: Recipient, fields: Partial<Recipient>, onEstimate: boolean): Recipient {
  const voided = offerTerms.some(term => term in fields && (fields[term] ?? "") !== (r[term] ?? ""));
  return { ...r, ...fields, ...(voided ? {
    articles: r.articles.map(a => ({ ...a, retained: false, reusable: onEstimate ? false : a.reusable })),
  } : {}) };
}

export function manualNeed(entry: Workspace["manual"][number]): Need {
  return { ...entry, kind: "Hors catalogue", measured: null, estimate: null, proposed: entry.quantity,
    lines: [], measures: [], issue: "", state: "missing", details: "" };
}

export function packMatches(quantity: number, pack?: number) {
  return pack == null || (pack > 0 && new Decimal(quantity).mod(pack).isZero());
}

/** Whether the supplier priced the requested article as it stands. Anything else has to be reconciled by hand. */
export function pricedAsRequested(line: DraftLine, article: Recipient["articles"][number], kind: Recipient["kind"] = "supply") {
  return kind === "supply" && !line.provisional && !article.unitOnly && !article.ref &&
    article.title === line.title && article.details === line.details && packMatches(line.quantity, article.pack);
}

export function quantityOf(text: string) {
  const quantity = parseQuantity(text);
  return quantity != null && quantity > 0 && quantity < 1e9 ? quantity : null;
}

export type SupplySelection = "missing" | "review" | "all";

// Use the purchase-price assessment at the proposed volume, including kit components.
// In particular, a documented free or included supply is not a missing price.
export function matchesSupplySelection(mode: SupplySelection, state: Need["state"]) {
  if (mode === "missing") return state === "missing";
  if (mode === "review") return state !== "current";
  return mode === "all";
}

// Scope a manual decision to exactly the contributing lines and retained readings.
// Changes of price alone do not invalidate a quantity or rewrite a consultation.
export function basisOf(need: Need) {
  return JSON.stringify([need.key, need.lot, need.unit, need.title, need.proposed, need.issue,
    need.lines.map(l => [l.id, l.title, l.path, l.unit, l.quantity, l.kit, l.provisional, ...(l.dpgf ? ["dpgf"] : [])]),
    need.measures.map(m => [m.id, m.title, m.path, m.unit, m.quantity, m.revision, m.provisional, m.plans, m.vertical]),
    ...(need.catalogue ? [need.catalogue.id] : [])]);
}

export function decision(need: Need, choices: Workspace["choices"]) {
  const basis = basisOf(need);
  const old = choices[need.key];
  if (old?.basis === basis) return old;
  return { basis, selected: old?.selected ?? (!need.issue && !!need.unit && matchesSupplySelection("review", need.state)),
    amount: formatDecimalInput(need.proposed) };
}

function planIndices(need: Need) {
  return [...new Set(need.measures.flatMap(m => m.plans.map(p => p.name + " · indice " + (p.index || "inconnu"))))];
}

export function provisionalDpgf(need: Need) {
  return need.lines.some(l => l.dpgf) && (need.measured == null || !!need.issue);
}

export function toDraftLine(need: Need, amount: string): DraftLine | null {
  const quantity = quantityOf(amount);
  if (!quantity || !need.unit.trim() || !need.title.trim()) return null;
  return { provisional: provisionalDpgf(need), key: need.key, basis: basisOf(need), title: need.title, details: need.details, unit: need.unit, quantity,
    estimate: need.estimate, measured: need.measured, lines: need.lines.map(l => l.id), indices: planIndices(need),
    sources: [...need.lines.map(l => [...l.path, l.title, formatDecimalInput(l.quantity) + " " + l.unit].join(" · ")),
      ...need.measures.flatMap(m => [m.title, ...m.plans.map(p =>
        [p.name, p.index && "ind. " + p.index, formatDecimalInput(p.quantity) + " " + p.unit].filter(Boolean).join(" · "))])] };
}

export function changesSince(batch: Batch, needs: Need[]) {
  const current = new Map(needs.map(need => [need.key, need]));
  const changes = batch.lines.flatMap(line => {
    const next = current.get(line.key);
    if (next && basisOf(next) === line.basis && line.title === next.title && line.unit === next.unit &&
        line.details === next.details && JSON.stringify(line.lines) === JSON.stringify(next.lines.map(l => l.id))) return [];
    const before = line.measured ?? line.estimate;
    const after = next?.proposed ?? null;
    const indices = next ? planIndices(next) : [];
    const removed = line.indices.filter(label => !indices.includes(label));
    const added = indices.filter(label => !line.indices.includes(label));
    const revision = removed.length || added.length ? " " + (removed.join(", ") || "—") + " → " + (added.join(", ") || "—") + "." : "";
    const delta = after != null && before != null && next?.unit === line.unit ? new Intl.NumberFormat("fr-FR", {
      maximumFractionDigits: 6, signDisplay: "always",
    }).format(after - before) : null;
    return [`${line.title} · ${before == null ? "à confirmer" : formatDecimalInput(before) + " " + line.unit} → ${!next
      ? "hors sélection actuelle" : after == null ? "à confirmer" : formatDecimalInput(after) + " " + next.unit}${delta ? " (" + delta + " " + line.unit + ")" : ""}.${revision} Ancienne demande de ${formatDecimalInput(line.quantity)} ${line.unit}.`];
  });
  const known = new Set(batch.knownPostes);
  for (const need of needs) for (const m of need.measures) {
    if (known.has(m.id)) continue;
    known.add(m.id);
    changes.push("Nouveau poste · " + m.title + " · " + formatDecimalInput(m.quantity) + " " + m.unit);
  }
  return changes;
}

export function createBatch(lines: DraftLine[], suppliers: string[], deadline: string, currency: SupportedEstimateCurrency,
  needs: Need[], previous?: Batch, history: Batch[] = previous ? [previous] : []): Batch {
  const markers = new Map<string, string>();
  let next = 1;
  for (const batch of history) for (const line of batch.lines) {
    if (line.marker) {
      markers.set(line.key, line.marker);
      next = Math.max(next, Number(line.marker.slice(1)) + 1);
    }
  }
  lines = lines.map(l => ({ ...l, marker: markers.get(l.key) ?? "A" + String(next++).padStart(3, "0") }));
  const knownPostes = [...new Set(needs.flatMap(n => n.measures.map(m => m.id)))];
  const old = new Map(previous?.lines.map((l, i) => [l.key, { line: l, i }]));
  const recipients = suppliers.map(supplier => {
    const last = previous?.recipients.find(r => r.supplier === supplier);
    const articles = lines.map(l => {
      const source = old.get(l.key);
      // Reuse a supplier's technical edits only for the same article. Never transfer an offer.
      const edit = source && source.line.title === l.title && source.line.unit === l.unit &&
        source.line.details === l.details ? last?.articles[source.i] : null;
      return { family: edit?.family, ref: edit?.ref, excluded: edit?.excluded, unitOnly: edit?.unitOnly,
        title: edit?.title ?? l.title, details: edit?.details ?? l.details, price: "" };
    });
    return { token: crypto.randomUUID(), supplier, deadline, kind: last?.kind, logo: last?.logo, project: last?.project,
      address: last?.address, subject: last?.subject, greeting: last?.greeting, closing: last?.closing,
      intro: last?.intro, signature: last?.signature, internalNote: last?.internalNote, reference: "", date: "", articles };
  });
  return { created: new Date().toISOString(), currency, lines, knownPostes, recipients };
}

// Only technical fields cross this boundary. In particular neither paths nor pricing, notes,
// quote references or any competing recipient participate in the supplier message.
const privateText = /€|\$|£|\b(?:eur|usd|gbp|marges?|prix|remises?|co[uû]ts?|offres?|concurrents?|tarifs?|p\.?\s*u\.?|ht|ttc|k[_ ]?(?:fo|mo))\b|\bp\.?\s*[av]\.?\s*[:=]?\s*\d|\d\s*%/iu;
const clean = (s = "") => s.replace(/[–—]/gu, "-").replace(/\s+/gu, " ").trim();

function commercialLabel(title: string, precision: string, unit: string) {
  const line: ConsultationLine = { position: 1, designation: title, precision, unit, quantity: null,
    dimension: null, material: null, originalText: null, supplierSku: null, reference: null };
  if (competitionNeedsType(line)) return "";
  const text = consultationLineParts(line, false).designation;
  // Never infer a valve or meter size from the pipe's outside diameter.
  return clean(text.replace(/\bDN\s*(\d+)\b/giu, "DN$1")
    .replace(/\b(DN\d+)(?:[\s,;/·-]+\1\b)+/giu, "$1"));
}

// A supplier email never needs the internal row keys used to reconcile the workbook.
export function sellerDocument(batch: Batch, recipient: Recipient, format?: "mail" | ConsultationTemplate) {
  if (!isValidDateOnly(recipient.deadline) || batch.lines.length !== recipient.articles.length) return null;
  const competitors = batch.recipients.filter(r => r.supplier !== recipient.supplier)
    .map(r => r.supplier.toLocaleLowerCase("fr").trim()).filter(name => name.length >= 3);
  const unsafe = (s: string) => privateText.test(s) || competitors.some(name => s.toLocaleLowerCase("fr").includes(name));
  const project = clean(recipient.project);
  const intro = recipient.intro?.trim() || requestTypes[recipient.kind ?? "supply"];
  const signature = recipient.signature?.trim() || "Merci.";
  const unsafeNote = (s: string) => unsafe(s
    .replace(/\bindiquer\s+les prix(?=\s+pour cela\b)/giu, "")
    .replace(/\b(?:un prix|vos prix(?: unitaires?)?(?: HT)?)\b(?!\s*(?:[:=]|\d|interne))/giu, ""));
  if (unsafe(project) || unsafeNote(recipient.intro ?? "") || unsafeNote(signature)) return null;
  const rows: { marker: string; family: string; label: string; ref: string; unit: string; quantity: number | null }[] = [];
  for (const [i, line] of batch.lines.entries()) {
    const a = recipient.articles[i];
    if (a.excluded) continue;
    const label = commercialLabel(a.title, a.details, line.unit);
    const family = clean(a.family) || "Articles";
    const ref = clean(a.ref);
    if (!label || [a.title, a.details, line.unit, family, ref].some(unsafe)) return null;
    rows.push({ marker: line.marker ?? "A" + (i + 1), family, label, ref, unit: clean(line.unit),
      quantity: a.unitOnly ? null : line.quantity });
  }
  if (!rows.length) return null;
  const byFamily = Map.groupBy(rows, r => r.family);
  const groups = [...byFamily.keys()];
  const address = recipient.address?.trim();
  if (address && (!z.email().safeParse(address).success || /[\r\n]/.test(address))) return null;
  const custom = clean(recipient.subject);
  if (unsafe(custom.replace(/^demande de prix\b/iu, "")) || unsafe(recipient.greeting ?? "") ||
    unsafeNote(recipient.closing ?? "")) return null;
  const subject = custom || ["Demande de prix", project, groups.length === 1 ? groups[0] : ""].filter(Boolean).join(" - ");
  const parts = [clean(recipient.greeting) || "Bonjour,", "", intro];
  const headings: number[] = [];
  const mail = format === "mail";
  const showFamilies = groups.length <= 6 && (groups.length > 1 || groups[0] !== "Articles");
  if (mail && !showFamilies) parts.push("");
  for (const [family, members] of byFamily) {
    if (!mail || showFamilies) {
      parts.push("");
      headings.push(parts.length);
      parts.push(family);
    }
    for (const r of members) {
      const amount = r.quantity == null ? "PU/" + r.unit : formatDecimalInput(r.quantity) + " " + r.unit;
      if (!mail) parts.push([amount, r.label, r.ref].filter(Boolean).join(" × ") + " [" + r.marker + "]");
      else {
        const label = !showFamilies && family !== "Articles" ? family + " - " + r.label : r.label;
        parts.push(amount + "  " + label + (r.ref ? " - " + r.ref : ""));
      }
    }
  }
  if (recipient.closing?.trim()) parts.push("", recipient.closing.trim());
  parts.push("", "Réponse souhaitée le " + recipient.deadline.split("-").reverse().join("/") + ".", "", signature);
  const document = { address, logo: recipient.logo, token: recipient.token, currency: batch.currency, subject, parts, headings,
    omittedQuantity: false, rows: [...byFamily.values()].flat() };
  if (!format || format === "mail" || recipient.requested) return document;
  const template = format;

  // Only public, recipient-specific rows enter the template. Keep the saved text and workbook intact.
  if (unsafeNote(template.message) || unsafeNote(template.line) || unsafe(recipient.supplier) ||
      consultationTemplateRefusals(template).length) return null;
  const grouped = showFamilies && template.message.split("\n").some(s => s.trim() === "{lignes}");
  const titles = new Set<string>();
  const rendered = renderPreparedConsultation({
    template, affaireName: project, supplierName: recipient.supplier, deliveryPlace: null, withReferences: true,
    lines: document.rows.map((row, i) => ({
      position: i + 1, quantity: row.quantity,
      designation: grouped || row.family === "Articles" ? row.label : row.family + " - " + row.label,
      unit: row.quantity === null ? "PU/" + row.unit : row.unit,
      supplierSku: row.ref, dimension: null, material: null, precision: null,
      originalText: null, reference: null,
    })),
  }, items => {
    if (!grouped) return items.join("\n");
    const lines: string[] = [];
    for (const [i, item] of items.entries()) {
      const family = document.rows[i].family;
      if (!titles.has(family)) {
        if (lines.length) lines.push("");
        lines.push(family);
        titles.add(family);
      }
      lines.push(item);
    }
    return lines.join("\n");
  });
  let message = rendered.message;
  const saved = recipient.signature?.trim();
  if (saved && !message.trimEnd().endsWith("\n" + saved)) {
    const signatureLines = saved.split("\n");
    const sameClosing = message.trimEnd().split("\n").at(-1)?.trim() === signatureLines[0].trim();
    if (sameClosing) signatureLines.shift();
    if (signatureLines.length) message += (sameClosing ? "\n" : "\n\n") + signatureLines.join("\n");
  }
  if (consultationMessageProblem(message)) return null;
  const mailParts = message.split("\n");
  return { ...document, omittedQuantity: rendered.omittedQuantity, parts: mailParts,
    headings: mailParts.flatMap((s, i) => titles.has(s) ? [i] : []) };
}

export function previewMessage(batch: Batch, recipient: Recipient) {
  return sellerDocument(batch, recipient)?.parts.join("\n") ?? null;
}

export function offerCents(price: string) {
  const cents = parseAmountCents(price);
  return cents != null && cents > 0 && cents <= 2147483647 ? cents : null;
}
