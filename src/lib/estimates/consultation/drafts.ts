import { z } from "zod";
import { isValidDateOnly } from "@/lib/date-only";
import { SUPPORTED_ESTIMATE_CURRENCIES, type SupportedEstimateCurrency } from "@/lib/money";
import { buildConsultationMessage, competitionNeedsType, type ConsultationLine } from "@/lib/material-requests/consultation-message";
import { formatDecimalInput, parseAmountCents, parseQuantity } from "@/lib/numeric-input/parsers";
import { consultationDn, consultationMaterial } from "../price-proposal-consultation";
import { type Need } from "./needs";

const manualSchema = z.object({ key: z.string(), title: z.string(), unit: z.string(), lot: z.string(), quantity: z.number().positive() });
const lineSchema = z.object({
  key: z.string(), basis: z.string(), title: z.string(), unit: z.string(), details: z.string(),
  quantity: z.number().positive(), measured: z.number().nullable(), estimate: z.number().nullable(),
  sources: z.array(z.string()), lines: z.array(z.string()), indices: z.array(z.string()),
});
const recipientSchema = z.object({
  supplier: z.string(), deadline: z.string(), date: z.string(), reference: z.string(),
  articles: z.array(z.object({ title: z.string(), details: z.string(), price: z.string() })),
});
const batchSchema = z.object({ lines: z.array(lineSchema), recipients: z.array(recipientSchema), created: z.string(),
  currency: z.enum(SUPPORTED_ESTIMATE_CURRENCIES), knownPostes: z.array(z.string()) });
export const workspaceSchema = z.object({
  whole: z.array(z.string()), manual: z.array(manualSchema),
  choices: z.record(z.string(), z.object({ selected: z.boolean(), amount: z.string(), basis: z.string() })),
  batches: z.array(batchSchema),
});
export type Workspace = z.infer<typeof workspaceSchema>;
export type Batch = z.infer<typeof batchSchema>;
export type Recipient = z.infer<typeof recipientSchema>;
type DraftLine = Batch["lines"][number];

export function manualNeed(entry: Workspace["manual"][number]): Need {
  return { ...entry, kind: "Hors catalogue", measured: null, estimate: null, proposed: entry.quantity,
    lines: [], measures: [], issue: "", state: "missing", details: "" };
}

export function quantityOf(text: string) {
  const quantity = parseQuantity(text);
  return quantity != null && quantity > 0 && quantity < 1e9 ? quantity : null;
}

// Scope a manual decision to exactly the contributing lines and retained readings.
// Changes of price alone do not invalidate a quantity or rewrite a consultation.
export function basisOf(need: Need) {
  return JSON.stringify([need.key, need.lot, need.unit, need.title, need.proposed, need.issue,
    need.lines.map(l => [l.id, l.title, l.path, l.unit, l.quantity, l.kit, l.provisional]),
    need.measures.map(m => [m.id, m.title, m.path, m.unit, m.quantity, m.revision, m.provisional, m.plans, m.vertical])]);
}

export function decision(need: Need, choices: Workspace["choices"]) {
  const basis = basisOf(need);
  const old = choices[need.key];
  if (old?.basis === basis) return old;
  return { basis, selected: old?.selected ?? (!need.issue && !!need.unit && need.state !== "current"),
    amount: formatDecimalInput(need.proposed) };
}

function planIndices(need: Need) {
  return [...new Set(need.measures.flatMap(m => m.plans.map(p => p.name + " · indice " + (p.index || "inconnu"))))];
}

export function toDraftLine(need: Need, amount: string): DraftLine | null {
  const quantity = quantityOf(amount);
  if (!quantity || !need.unit.trim() || !need.title.trim()) return null;
  return { key: need.key, basis: basisOf(need), title: need.title, details: need.details, unit: need.unit, quantity,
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
  needs: Need[], previous?: Batch): Batch {
  const knownPostes = [...new Set(needs.flatMap(n => n.measures.map(m => m.id)))];
  const old = new Map(previous?.lines.map((l, i) => [l.key, { line: l, i }]));
  const recipients = suppliers.map(supplier => {
    const last = previous?.recipients.find(r => r.supplier === supplier);
    const articles = lines.map(l => {
      const source = old.get(l.key);
      // Reuse a supplier's technical edits only for the same article. Never transfer an offer.
      const edit = source && source.line.title === l.title && source.line.unit === l.unit &&
        source.line.details === l.details ? last?.articles[source.i] : null;
      return { title: edit?.title ?? l.title, details: edit?.details ?? l.details, price: "" };
    });
    return { supplier, deadline, reference: "", date: "", articles };
  });
  return { created: new Date().toISOString(), currency, lines, knownPostes, recipients };
}

// Only technical fields cross this boundary. In particular neither paths nor pricing, notes,
// quote references or any competing recipient participate in the supplier message.
const privateText = /€|\$|£|\b(?:eur|usd|gbp|marges?|prix|remises?|co[uû]ts?|offres?|concurrents?|tarifs?|p\.?\s*u\.?|ht|ttc|k[_ ]?(?:fo|mo))\b|\bp\.?\s*[av]\.?\s*[:=]?\s*\d|\d\s*%/iu;
export function previewMessage(batch: Batch, recipient: Recipient) {
  if (!isValidDateOnly(recipient.deadline) || batch.lines.length !== recipient.articles.length) return null;
  const competitors = batch.recipients.filter(r => r.supplier !== recipient.supplier)
    .map(r => r.supplier.toLocaleLowerCase("fr").trim()).filter(name => name.length >= 3);
  const lines: ConsultationLine[] = batch.lines.map((l, index) => {
    const article = recipient.articles[index];
    return { position: index + 1, productId: l.key, designation: article.title, precision: article.details,
      unit: l.unit, quantity: l.quantity, dimension: consultationDn(article.title), material: consultationMaterial(article.title),
      reference: null, originalText: null, supplierSku: null };
  });
  if (!lines.length || lines.some(l => competitionNeedsType(l) ||
    [l.designation, l.precision, l.unit].some(field => field && (privateText.test(field) ||
      competitors.some(name => field.toLocaleLowerCase("fr").includes(name)))))) return null;
  const message = buildConsultationMessage({ affaireName: "", withReferences: false, deliveryPlace: null, lines });
  return message.replace(/Merci !$/u, "Réponse souhaitée le " + recipient.deadline.split("-").reverse().join("/") + ". Merci !");
}

export function offerCents(price: string) {
  const cents = parseAmountCents(price);
  return cents != null && cents > 0 && cents <= 2147483647 ? cents : null;
}
