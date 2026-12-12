import { z } from "zod";

export const documentLabels = { quote: "Devis", order: "Bon de commande", amendment: "Avenant" };
export type DocumentKind = keyof typeof documentLabels;
export const groups = { project: "Affaires", customer: "Clients", supplier: "Fournisseurs" };
export type Entity = { id: string; name: string; kind: keyof typeof groups; reference?: string | null; estimate_reference?: string | null };
export const codePattern = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const fields = z.object({ recipient: z.boolean(), subject: z.boolean(), version: z.boolean() });
const options = z.object({ quote: fields, order: fields, amendment: fields });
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

export function suggestCode(name: string, limit = 10) {
  const words = name.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().match(/[A-Z0-9]+/g) ?? [];
  if (words.join("-").length <= limit) return words.join("-");
  const core = words.filter(word => !["DE", "DES", "LA", "LE", "ET", "DU", "SAS", "SARL", "SA"].includes(word));
  const short = core.length > 1 ? core.map(word => /^\d/.test(word) ? word : word[0]).join("") : core[0];
  return (short || words.join("")).slice(0, limit);
}

// Mirrors the yearly limit in private.document_counters.
export const annualCapacity = 99_999;

export function preview(kind: DocumentKind, config: Settings, month: string, counters: Naming["counters"]) {
  const nature = kind === "order" ? "COM" : "DEV";
  const used = counters[nature] ?? 0;
  const remaining = Math.max(0, annualCapacity - used);
  const parts = [config.issuer || "…", nature, month, remaining ? String(used + 1) : "—"];
  const maxLength = [config.issuer || "XXXXX", nature, month, annualCapacity].join("-").length;
  const fields = config.options[kind];
  const filename = [parts.join("-"), "ORION", fields.recipient && (kind === "order" ? "TUBEX" : "BATI"),
    kind === "amendment" && "AVT_1", fields.subject && (kind === "order" ? "TUBES-CUIVRE" : "PLOMBERIE"),
    fields.version && kind !== "order" && "V2"].filter(Boolean).join("_") + ".pdf";
  return { parts, filename: remaining ? filename : "", remaining, maxLength };
}
