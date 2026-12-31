import { z } from "zod";

import { MAX_CENTS, type SupportedEstimateCurrency } from "@/lib/money";
import type { Database } from "@/types/database";
import { decimalFromInteger, decimalFromLiteral, multiply, roundHalfUp } from "./engine-v3/decimal";

type Item = Pick<
  Database["public"]["Tables"]["estimate_items"]["Row"],
  | "id"
  | "position"
  | "parent_id"
  | "item_type"
  | "pricing_status"
  | "title"
  | "quantity"
  | "unit_code"
  | "pu_ht_cents"
  | "line_total_ht_cents"
>;

export type StudyEstimate = {
  id: string;
  revision: number;
  name: string;
  total: number;
  currency: SupportedEstimateCurrency;
  items: Item[];
};

const label = z.string().trim().min(1).max(160);
const amount = z.number().int().positive().max(MAX_CENTS);
const quantity = z.number().min(1e-8).max(1e9);
const context = {
  level: label,
  network: label,
  source: z.string().trim().min(1).max(500),
  note: z.string().max(1200).optional(),
  references: z.array(label).max(500).optional(),
};
const record = z.strictObject({
  ...context,
  key: label,
  kind: z.enum(["add", "check", "sold", "excluded"]),
  reviewed: z.literal(true).optional(),
  title: z.string().trim().min(1).max(500),
  // Only an incremental quantity. A linked item stays in the base exactly once.
  lineId: label.optional(),
  quantity: quantity.optional(),
  unit: label.optional(),
  price: amount.optional(),
});
const fileSchema = z.strictObject({
  versionId: label,
  revision: z.number().int().nonnegative(),
  currency: z.enum(["EUR", "USD", "GBP"]),
  title: label,
  soldReference: label.optional(),
  plans: z
    .array(
      z.strictObject({
        name: label,
        aspect: z.number().min(0.2).max(5).optional(),
        image: z
          .string()
          .max(2000000)
          .regex(/^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+=*$/),
        traces: z
          .array(
            z.strictObject({
              key: label,
              points: z
                .array(z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]))
                .min(2)
                .max(500),
              length: quantity,
            }),
          )
          .max(3000),
      }),
    )
    .max(40)
    .optional(),
  lines: z
    .array(
      z.strictObject({ ...context, id: label, price: amount.optional(), approved: z.literal(true).optional() }),
    )
    .max(50000),
  records: z.array(record).max(20000),
});
export type StudyFile = z.infer<typeof fileSchema>;
export type StudyRow = {
  id: string;
  level: string;
  network: string;
  section: string;
  title: string;
  unit: string;
  quantity: number | null;
  price: number | null;
  base: number;
  approved?: true;
  kind: "priced" | "missing" | "memo" | "empty" | StudyFile["records"][number]["kind"];
  source: string;
  note?: string;
  references?: string[];
};

export type StudyKind = StudyRow["kind"];
export const statuses: Record<StudyKind, string> = {
  priced: "Chiffré",
  missing: "Sans prix",
  memo: "Hors calcul",
  empty: "Rubrique vide",
  add: "Complément",
  check: "À vérifier",
  sold: "Déjà vendu",
  excluded: "Écarté",
};

const nonBillable = {
  included: "Compris dans un autre poste",
  for_memory: "Pour mémoire",
  not_applicable: "Sans objet",
  out_of_scope: "Hors lot",
};

function lineKind(item: Item): StudyKind {
  if (item.pricing_status === "not_priced") return "missing";
  if (item.pricing_status !== "priced") return "memo";
  // The saved total is net. A discount can consume the whole amount without removing the gross PU.
  if (item.line_total_ht_cents || (item.line_total_ht_cents === 0 && item.pu_ht_cents && (item.quantity ?? 0) > 0))
    return "priced";
  return item.pu_ht_cents ? "check" : "missing";
}

export function parseStudyFile(input: unknown, estimate: StudyEstimate): StudyFile {
  const result = fileSchema.safeParse(input);
  if (!result.success) throw new Error("Format de relevé invalide. Utilisez le modèle de cette version.");
  const file = result.data;
  if (file.versionId !== estimate.id || file.revision !== estimate.revision || file.currency !== estimate.currency)
    throw new Error("Ce relevé appartient à une autre version, révision ou devise.");
  const lines = new Map(estimate.items.filter((i) => i.item_type === "line").map((i) => [i.id, i]));
  const parents = new Set(estimate.items.map((i) => i.parent_id));
  const sections = new Set(
    estimate.items.filter((i) => i.item_type === "section" && !parents.has(i.id)).map((i) => i.id),
  );
  const known = new Set<string>(),
    refs = new Set<string>();
  const canonical = (key: string) => key.normalize("NFC").toUpperCase();
  function register(references: string[] | undefined) {
    for (const ref of references ?? []) {
      if (refs.has(canonical(ref))) throw new Error("Un même repère figure dans deux postes du devis ou du métré.");
      refs.add(canonical(ref));
    }
  }
  for (const match of file.lines) {
    const item = lines.get(match.id);
    if (
      (!item && !sections.has(match.id)) ||
      known.has(match.id) ||
      (match.approved && !match.price) ||
      (match.price && (!item || lineKind(item) !== "missing"))
    )
      throw new Error("Rapprochement impossible. Vérifiez les lignes, les doublons et les prix déjà saisis.");
    known.add(match.id);
    register(match.references);
  }
  const keys = new Set<string>();
  for (const r of file.records) {
    const linked = r.lineId ? lines.get(r.lineId) : null;
    if (keys.has(canonical(r.key)) || refs.has(canonical(r.key)) || (r.lineId && !linked))
      throw new Error("Repère en double ou ligne liée absente du devis.");
    keys.add(canonical(r.key));
    if (!!r.quantity !== !!r.unit || (r.lineId && (r.kind !== "add" || r.reviewed)))
      throw new Error("Vérifiez la quantité, l’unité et la ligne liée.");
    register(r.references);
    if (r.kind === "add") {
      if (!r.quantity || !r.unit || (linked && (linked.unit_code !== r.unit || lineKind(linked) !== "priced")))
        throw new Error("Vérifiez la quantité, l’unité et la ligne de chaque complément.");
    } else if (r.price) throw new Error("Un poste non retenu ne peut pas porter de prix simulé.");
  }
  for (const key of keys) if (refs.has(key)) throw new Error("Repère en double.");
  const exactRefs = new Set([...file.lines, ...file.records].flatMap((r) => r.references ?? []));
  const traces = new Set<string>();
  for (const plan of file.plans ?? [])
    for (const trace of plan.traces) {
      if (traces.has(canonical(trace.key)) || !exactRefs.has(trace.key))
        throw new Error("Un tracé est en double ou sans repère associé.");
      traces.add(canonical(trace.key));
    }
  return file;
}

function levelOf(path: string[]) {
  // A range spanning multiple floors must not inflate each of their totals.
  for (const title of path) {
    const matches = [
      ...new Set(
        title
          .toUpperCase()
          .match(/\b(?:SS\s*\d+|R\s*\+\s*\d+|RDC|REZ[- ]DE[- ]CHAUSS[ÉE]E|TOITURE)\b/g)
          ?.map((v) => (v.startsWith("REZ") ? "RDC" : v.replace(/\s+/g, ""))),
      ),
    ];
    if (/sous (?:le )?R\s*\+/i.test(title)) return "Multi-niveaux";
    if (matches.length === 2 && matches.includes("TOITURE")) return matches.find((m) => m !== "TOITURE")!;
    if (matches.length > 1) return "Multi-niveaux";
    if (matches.length === 1) return matches[0];
  }
  return "Sans niveau";
}

// A two-letter code only counts in capitals, and never where the title gives it another
// meaning: "ep 19 mm" is a thickness, EV and VP also name an electrovalve and a butterfly valve.
const networks: { name: string; words: RegExp; code?: RegExp; not?: RegExp }[] = [
  { name: "Eaux hydrocarburées", words: /\b(EUH|hydrocarbures?)\b/i },
  { name: "Eaux grasses", words: /\b(EUG|eaux grasses)\b/i },
  { name: "Eaux pluviales", words: /\beaux pluviales\b/i, code: /\bEP\b(?![\s.:=]*\d+(?:[.,]\d+)?\s*[mM]{2}\b)/ },
  { name: "Eaux usées", words: /\beaux usées\b/i, code: /\bEU\b/ },
  { name: "Eaux vannes", words: /\beaux vannes\b/i, code: /\bEV\b/, not: /[ée]lectrovanne/i },
  { name: "Ventilation primaire", words: /\bventilations? primaires?\b/i, code: /\bVP\b/, not: /papillon/i },
  { name: "Retour ECS", words: /bouclage|retour ECS|\bREC\b/i },
  { name: "Eau chaude", words: /\b(ECS|eau chaude)\b/i },
  { name: "Eau potable", words: /\b(AEP|eau potable)\b/i },
  { name: "Eau froide", words: /\b(EFS|eau froide)\b/i, code: /\bEF\b/ },
  { name: "Sprinklage", words: /sprinklage/i },
  { name: "Colonnes sèches", words: /colonnes? sèches?/i },
];

function networkOf(path: string[]) {
  for (const title of [...path].reverse()) {
    const matches = networks.filter(
      ({ words, code, not }) => words.test(title) || (code?.test(title) && !not?.test(title)),
    );
    if (matches.some(({ name }) => name === "Retour ECS")) return "Retour ECS";
    if (matches.length > 1) return "Réseaux mixtes";
    if (matches.length) return matches[0].name;
  }
  return path.at(-2)?.trim().slice(0, 160) || "Non classé";
}

export function studyRows(estimate: StudyEstimate, file?: StudyFile): StudyRow[] {
  const children = new Map<string | null, Item[]>();
  for (const item of estimate.items) {
    const group = children.get(item.parent_id) ?? [];
    group.push(item);
    children.set(item.parent_id, group);
  }
  const overrides = new Map(file?.lines.map((l) => [l.id, l]));
  const rows: StudyRow[] = [];
  let visited = 0;
  function walk(parent: string | null, path: string[], index: string) {
    const siblings = children.get(parent) ?? [];
    siblings.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
    siblings.forEach((item, i) => {
      visited++;
      const section = index ? `${index}.${i + 1}` : String(i + 1).padStart(2, "0");
      if (item.item_type === "section" && children.has(item.id)) {
        walk(item.id, [...path, item.title], section);
        return;
      }
      const empty = item.item_type === "section",
        match = overrides.get(item.id);
      const kind = empty ? "empty" : lineKind(item);
      const parts = [...path, item.title];
      const status = item.pricing_status;
      rows.push({
        id: item.id,
        section,
        title: item.title,
        kind,
        level: match?.level ?? levelOf(parts),
        network: match?.network ?? networkOf(parts),
        source: match?.source ?? (path.join(" › ") || "Devis"),
        references: match?.references,
        approved: match?.approved,
        note: match?.note ?? (status === "priced" || status === "not_priced" ? undefined : nonBillable[status]),
        price: kind === "missing" ? (match?.price ?? null) : item.pu_ht_cents,
        quantity: empty ? null : item.quantity,
        unit: item.unit_code ?? "",
        base: kind === "priced" ? (item.line_total_ht_cents ?? 0) : 0,
      });
    });
  }
  walk(null, [], "");
  if (visited !== estimate.items.length) throw new Error("Hiérarchie du devis incomplète.");
  for (const r of file?.records ?? []) {
    rows.push({
      ...r,
      id: "record:" + r.key,
      section: r.key,
      price: r.price ?? null,
      quantity: r.quantity ?? null,
      unit: r.unit ?? "",
      base: 0,
    });
  }
  return rows;
}

// The scenario is a separate, additive HT comparison, never a quote recalculation.
export function unitPrice(row: Pick<StudyRow, "price">, value?: string): number | null {
  const raw = value?.trim().replace(",", ".");
  if (raw !== undefined && !/^\d{1,8}(?:\.\d{1,2})?$/.test(raw)) return null;
  const cents =
    raw === undefined
      ? row.price
      : Number(raw.split(".")[0]) * 100 + Number((raw.split(".")[1] ?? "").padEnd(2, "0"));
  return cents && cents <= MAX_CENTS ? cents : null;
}

export function simulate(row: StudyRow, value?: string): number | null {
  if ((row.kind !== "add" && row.kind !== "missing") || !row.quantity || row.quantity < 1e-8 || row.quantity > 1e9)
    return null;
  const cents = unitPrice(row, value);
  if (!cents) return null;
  const qty = decimalFromLiteral(String(row.quantity), "quantity", 32);
  const amount = roundHalfUp(multiply(qty, decimalFromInteger(BigInt(cents))));
  return amount > 0 && amount <= MAX_CENTS ? Number(amount) : null;
}

export type Scenario = ReadonlyMap<string, string>;

export function summarize(rows: StudyRow[], edits: Scenario) {
  let base = 0,
    delta = 0,
    priced = 0,
    missing = 0,
    adds = 0,
    open = 0,
    pending = 0,
    empty = 0,
    approved = 0,
    sold = 0;
  const quantities = new Map<string, number>();
  const unpriced = new Map<string, number>();
  let pendingMissing = 0;
  for (const row of rows) {
    base += row.base;
    if (row.kind === "priced") priced++;
    if (row.kind === "empty") empty++;
    if (row.kind === "sold") sold++;
    if (row.kind === "check") open++;
    if (row.kind === "missing") missing++;
    if (row.kind === "add") {
      adds++;
      quantities.set(row.unit, (quantities.get(row.unit) ?? 0) + (row.quantity ?? 0));
    }
    if (row.kind === "add" || row.kind === "missing") {
      const value = simulate(row, edits.get(row.id));
      if (value === null) {
        pending++;
        if (row.kind === "missing") pendingMissing++;
        else unpriced.set(row.unit, (unpriced.get(row.unit) ?? 0) + (row.quantity ?? 0));
      } else {
        delta += value;
        if (row.approved && !edits.has(row.id)) approved += value;
      }
    }
  }
  return {
    base,
    delta,
    priced,
    missing,
    adds,
    open,
    pending,
    empty,
    quantities,
    unpriced,
    pendingMissing,
    approved,
    sold,
  };
}

export function groupRows(rows: StudyRow[], key: "level" | "network", edits: Scenario) {
  const groups = new Map<string, StudyRow[]>();
  for (const r of rows) {
    const current = groups.get(r[key]) ?? [];
    current.push(r);
    groups.set(r[key], current);
  }
  const rank = (name: string) => {
    const floor = name.match(/^(SS|R\+)(\d+)\b/);
    if (floor) return Number(floor[2]) * (floor[1] === "SS" ? -1 : 1);
    return name === "RDC" ? 0 : 10000;
  };
  return [...groups]
    .sort(([a], [b]) => (key === "level" ? rank(a) - rank(b) : 0) || a.localeCompare(b, "fr", { numeric: true }))
    .map(([label, items]) => ({ label, items, ...summarize(items, edits) }));
}
