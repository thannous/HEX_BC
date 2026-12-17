import { z } from "zod";

export const documentLabels = { quote: "Devis", order: "Bon de commande", amendment: "Avenant" };
export type DocumentKind = keyof typeof documentLabels;
export const groups = { project: "Affaires", customer: "Clients", supplier: "Fournisseurs" };
export type Entity = { id: string; name: string; kind: keyof typeof groups; reference?: string | null; estimate_reference?: string | null };
export const codePattern = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const fields = z.object({ recipient: z.boolean(), subject: z.boolean(), version: z.boolean() });
const lengthRule = z.number().int().min(3).max(10);
const codeRules = z.object({
  automatic: z.boolean(), target: lengthRule, maximum: lengthRule,
  preferFull: z.boolean().optional(), ignoreLegal: z.boolean().optional(),
})
  .refine(rule => rule.target <= rule.maximum);
export type CodeRules = z.infer<typeof codeRules>;
export const defaultRules: CodeRules = { automatic: true, target: 6, maximum: 10, preferFull: true, ignoreLegal: true };
const options = z.object({ quote: fields, order: fields, amendment: fields, codeRules: codeRules.optional() });
export const defaults = {
  quote: { recipient: true, subject: true, version: true },
  order: { recipient: true, subject: false, version: false },
  amendment: { recipient: true, subject: true, version: true },
};

export const storedNaming = z.object({
  issuer: z.string().nullable(), options: options.nullable(), revision: z.number().int(),
  amendments: z.record(z.string(), z.number().int()),
  month: z.string(), counters: z.record(z.string(), z.number()), codes: z.record(z.string(), z.string()),
});
const idSchema = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
export const namingInput = z.object({
  tenantId: idSchema, revision: z.number().int().nonnegative(), issuer: z.string().regex(/^[A-Z0-9]{1,5}$/),
  amendments: z.record(idSchema, z.number().int().min(0).max(9999)),
  options, codes: z.record(z.string().regex(/^(project|customer|supplier):[a-f0-9-]{36}$/),
    z.union([z.literal(""), z.string().max(10).regex(codePattern).refine(code => code !== "FG")])),
});
export type Naming = z.infer<typeof storedNaming>;
export type Settings = z.infer<typeof namingInput>;

const legalForms = new Set(["SA", "SAS", "SASU", "SARL", "EURL", "SCI", "SNC", "GIE", "SCOP"]);
const articles = new Set(["DE", "DES", "LA", "LE", "ET", "DU"]);

// Keep aligned with private.assign_document_code. A reference is an identifier, not a company name.
export function suggestCode(name: string, rules = defaultRules, reference?: string | null) {
  const ref = reference?.trim();
  const tokens = (ref || name).normalize("NFD").replace(/[\u0300-\u036f]/gu, "").toUpperCase().match(/[A-Z0-9]+/g) ?? [];
  const words = ref || rules.ignoreLegal === false ? tokens : tokens.filter(word => !legalForms.has(word));
  const compact = words.join(ref ? "-" : "") || tokens.join("") || "CODE";
  if (rules.preferFull !== false && compact.length <= rules.maximum) return compact;
  if (ref) return compact.replaceAll("-", "").slice(0, rules.target);
  const core = words.filter(word => !articles.has(word));
  const short = core.length > 1 ? core.map(word => /^\d/.test(word) ? word : word[0]).join("") : core[0];
  return (short || compact).slice(0, rules.target);
}

// Reserve proposed codes in display order, including rows hidden by search or pagination.
export function codeSuggestions(entities: Entity[], group: Entity["kind"], codes: Settings["codes"], rules: typeof defaultRules, saved: Settings["codes"] = {}) {
  const counts = new Map<string, number>();
  for (const [key, code] of Object.entries(codes)) {
    if (key.startsWith(group + ":") && code) counts.set(code, (counts.get(code) ?? 0) + 1);
  }
  const reserved = new Set<string>(["FG"]);
  const suggestions = new Map<string, string>();
  const next = new Map<string, number>();
  for (const entity of entities) {
    if (entity.kind !== group) continue;
    const key = group + ":" + entity.id;
    const assigned = entity.reference === entity.estimate_reference && entity.estimate_reference?.includes("-DEV-");
    const stem = suggestCode(entity.name, rules, assigned ? null : entity.reference);
    if (codes[key] === stem && saved[key] === stem) {
      suggestions.set(key, stem);
      continue;
    }
    let value = stem;
    let attempt = next.get(stem) ?? 1;
    while (reserved.has(value) || (counts.get(value) ?? 0) > Number(codes[key] === value)) {
      const suffix = String(++attempt);
      if (suffix.length > rules.maximum) { value = ""; break; }
      value = stem.slice(0, rules.maximum - suffix.length) + suffix;
    }
    if (!codes[key] || (counts.get(codes[key]) ?? 0) > 1) {
      next.set(stem, attempt);
      reserved.add(value);
    }
    suggestions.set(key, value);
  }
  return { counts, suggestions };
}

// Mirrors the yearly limit in private.document_counters.
export const annualCapacity = 99_999;

export function numberPreview(nature: "COM"|"DEV"|import("@/lib/finance/numbering").FinanceSeries, config: Settings, month: string, counters: Naming["counters"]) {
  const used = counters[nature] ?? 0;
  const remaining = Math.max(0, annualCapacity - used);
  const parts = [config.issuer || "…", nature, month, remaining ? String(used + 1) : "—"];
  const maxLength = [config.issuer || "XXXXX", nature, month, annualCapacity].join("-").length;
  return { parts, remaining, maxLength };
}

export function preview(kind: DocumentKind, config: Settings, month: string, counters: Naming["counters"]) {
  const { parts, remaining, maxLength } = numberPreview(kind === "order" ? "COM" : "DEV", config, month, counters);
  const fields = config.options[kind];
  const filename = [parts.join("-"), "ORION", fields.recipient && (kind === "order" ? "TUBEX" : "BATI"),
    kind === "amendment" && "AVT_1", fields.subject && (kind === "order" ? "TUBES-CUIVRE" : "PLOMBERIE"),
    fields.version && kind !== "order" && "V2"].filter(Boolean).join("_") + ".pdf";
  return { parts, filename: remaining ? filename : "", remaining, maxLength };
}
