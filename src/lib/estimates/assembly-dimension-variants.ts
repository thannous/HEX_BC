import { workbookReferenceKey } from "@/lib/catalogue/costing-workbook";
import {
  hasArticleReferencePrice,
  isArticleToChooseLine,
  LINE_HOURS_PER_UNIT_KEY,
  laborHoursForQuantity,
  readArticleLayingValues,
  roundedLaborHoursNote,
  withLineHoursPerUnit,
} from "@/lib/estimates/assembly-article-link";
import { foldText, foldWords } from "@/lib/text/fold";
import { areSupplierUnitsCompatible } from "@/lib/estimates/supplier-offer-units";

/**
 * « Décliner sur d'autres dimensions »: a kit of the library (the model) is the recipe of one size; its family is the
 * same recipe in the other sizes, each article replaced by the same article in that size. This module decides, without
 * reading the database, which sizes are proposed, which article stands for each line in each size, and the lines of
 * each kit created. The kits created are independent ouvrages: they only carry a family label in source_metadata.
 *
 * What the catalogue says of a size (costing-workbook.ts, readRow): `products.dimensions` is « size — precision »
 * (« DN15 — 1/2" »), empty for an article without size (a support, a consumable); the designation repeats the size
 * unless the wording already says it; `workbook_source_reference` is the workbook code, « radical.size »
 * (« Tub.I4se.15 ») for sized articles, but also « Col.CONS.1 » for an unsized one: the size of an article is
 * therefore always read in `dimensions`, the code only groups the articles of one radical.
 *
 * A false sibling (an article of another range taken for « the same in another size », with its price) is worse than a
 * cell left to choose: whenever in doubt, the cell is never guessed.
 */

/** The catalogue columns this module reads (products). */
export const VARIANT_ARTICLE_COLUMNS =
  "id, reference, workbook_source_reference, designation, material, dimensions, unit, unit_price_cents, reference_price_validation_id, reference_transport_mode, labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo";

export type VariantArticle = {
  id: string;
  reference: string | null;
  workbook_source_reference: string | null;
  designation: string;
  material: string | null;
  dimensions: string | null;
  unit: string | null;
  unit_price_cents: number;
  reference_price_validation_id: string | null;
  reference_transport_mode?: string | null;
  labor_hours_per_unit: number | null;
  labor_role_id: string | null;
  default_k_fo: number | null;
  default_k_mo: number | null;
};

const textOrNull = (value: unknown) => (typeof value === "string" ? value : null);

/** An article row read with `VARIANT_ARTICLE_COLUMNS`, or a catalogue search result, as the grid reads it. */
export function toVariantArticle(row: Record<string, unknown> & { id: string }): VariantArticle {
  const laying = readArticleLayingValues(row);
  return {
    id: row.id,
    reference: textOrNull(row.reference),
    workbook_source_reference: textOrNull(row.workbook_source_reference),
    designation: textOrNull(row.designation) ?? "",
    material: textOrNull(row.material),
    dimensions: textOrNull(row.dimensions),
    unit: textOrNull(row.unit),
    unit_price_cents: typeof row.unit_price_cents === "number" ? row.unit_price_cents : 0,
    reference_price_validation_id: textOrNull(row.reference_price_validation_id),
    reference_transport_mode: textOrNull(row.reference_transport_mode),
    labor_hours_per_unit: laying.labor_hours_per_unit,
    labor_role_id: laying.labor_role_id,
    default_k_fo: laying.default_k_fo,
    default_k_mo: laying.default_k_mo,
  };
}

/** An article as the grid shows it. */
export type VariantArticleSummary = VariantArticle & { has_reference_price: boolean; dimension: string | null };

export type VariantCostType = "material" | "labor" | "equipment" | "subcontract";

/** A line of the model kit (estimate_assembly_items). */
export type VariantModelLine = {
  id: string;
  position: number;
  title: string;
  unit: string | null;
  cost_type: VariantCostType;
  default_quantity: number | null;
  h_mo: number;
  k_fo: number;
  k_mo: number;
  labor_role_id: string | null;
  supply_type_id: string | null;
  unit_cost_ht_cents: number;
  loss_coeff_bp: number;
  yield_value: number | null;
  yield_unit: string | null;
  source_metadata: Record<string, unknown>;
  product_id: string | null;
};

/** A size: `key` compares (case, accents and spaces aside), `label` is shown and written. */
export type VariantDimension = { key: string; label: string };

export type VariantCell = {
  dimension: string;
  /**
   * same: the model line as it is; found: one sibling; to_choose: none or several, never guessed; other_dimension: the
   * model line's article has a size, not the model's (a DN15 valve in a DN20 kit, a reduction, a collar for two sizes):
   * never replaced automatically, the model's article is kept by default and the cell is to check.
   */
  status: "same" | "found" | "to_choose" | "other_dimension";
  product_id: string | null;
  candidate_ids: string[];
};

export type VariantLineProposal = {
  model_item_id: string;
  position: number;
  title: string;
  quantity: number | null;
  product_id: string | null;
  /**
   * copied: a line without article, or whose article has no size, repeated in each kit; declined: a sized article,
   * or a free line a previous variant left « à choisir », whose article the estimator may choose in each kit.
   */
  treatment: "copied" | "declined";
  cells: VariantCell[];
};

/** A sub-ouvrage of the model: repeated as it is in each kit, never declined. */
export type VariantMember = { child_assembly_id: string; name: string; quantity: number };

export type DimensionVariantProposal = {
  model: { id: string; name: string; dimension: VariantDimension | null };
  /** Why no size is proposed, in French; null when some are. */
  unavailable_reason: string | null;
  dimensions: Array<VariantDimension & { name: string; name_taken: boolean }>;
  lines: VariantLineProposal[];
  model_lines: VariantModelLine[];
  articles: VariantArticleSummary[];
  /** The model's sub-ouvrages, repeated as they are in each kit; the grid's cost leaves them out. */
  members: VariantMember[];
};

/** What the estimator keeps for one line in one kit. */
export type VariantCellChoice = { model_item_id: string; product_id: string | null; quantity: number | null };

/** A line of a kit created, as createEstimateAssembly takes it. */
export type VariantItem = Omit<VariantModelLine, "id">;

/** A line of a kit whose hours were rounded to the thousandth (laborHoursForQuantity inexact), and what it says. */
export type VariantRoundedHours = { model_item_id: string; position: number; title: string; message: string };

export const VARIANT_LINE_KIND = "assembly_dimension_variant_line";
export const DIMENSION_FAMILY_KEY = "dimension_family";
const MAX_CANDIDATES = 20;
const MAX_ASSEMBLY_NAME_LENGTH = 160;

/** The comparison form of a size: case, accents and spaces aside. */
export function dimensionKey(label: string) {
  return foldText(label).replace(/\s+/g, "");
}

/** The size of an article: the part of `dimensions` before its precision; null without one. */
export function articleDimension(article: Pick<VariantArticle, "dimensions">): VariantDimension | null {
  const label = (article.dimensions ?? "").split(" — ")[0].trim();
  if (!/[\p{L}\p{N}]/u.test(label)) return null;
  return { key: dimensionKey(label), label };
}

/**
 * The nominal size, before its precision: « DN50 » for « DN50 · 54,0x1,5 ». A costing workbook gives the tube of a kit
 * « DN50 · 54,0x1,5 », its elbow « DN50 », its collar « DN50 · 54 »: the same size, said more or less precisely.
 */
export function nominalSize(dimension: VariantDimension): VariantDimension {
  const label = dimension.label.split("·")[0].trim();
  return label ? { key: dimensionKey(label), label } : dimension;
}

function sameNominal(left: VariantDimension | null | undefined, right: VariantDimension | null | undefined) {
  return Boolean(left && right && nominalSize(left).key === nominalSize(right).key);
}

/** The radical of a workbook code shaped « radical.size » (the import's comparison form), or null. */
export function referenceRadical(reference: string | null): string | null {
  if (!reference) return null;
  const key = workbookReferenceKey(reference);
  const cut = key.lastIndexOf(".");
  if (cut <= 0 || !/^\d/.test(key.slice(cut + 1))) return null;
  return key.slice(0, cut);
}

/** The digits of a text, in order: « DN15 » and « .15 » both give « 15 », « 25x20 » gives « 2520 ». */
function digitsOf(value: string) {
  return value.replace(/\D/g, "");
}

/**
 * The radical of an article's workbook code (else of its reference), only when the code's suffix is the article's size
 * (its digits are the size's or one of its parts': « .15 » for « DN15 »); otherwise the code does not say the
 * article's size and groups nothing.
 */
function sizedRadical(article: VariantArticle): string | null {
  const dimension = articleDimension(article);
  const code = article.workbook_source_reference ?? article.reference;
  const radical = referenceRadical(code);
  if (!dimension || !radical) return null;
  const suffix = workbookReferenceKey(code!).slice(radical.length + 1);
  const digits = digitsOf(suffix);
  // « .50 » for « DN50 », « .54 » for a collar « DN50 · 54 », « .54x30 » for « DN50 · 54x30 ».
  const sizes = [dimension.label, ...dimension.label.split("·")].map(digitsOf);
  return digits !== "" && sizes.includes(digits) ? radical : null;
}

/** Two articles sold in the same unit; an article without unit is never the sibling of another. */
function sameUnit(left: VariantArticle, right: VariantArticle) {
  const key = (unit: string | null) => foldText(unit ?? "").replace(/\s+/g, "");
  return key(left.unit) !== "" && key(left.unit) === key(right.unit);
}

/** Folded words, « dn 20 » written as « dn20 ». */
function sizeWords(value: string) {
  return foldWords(value).replace(/\bdn (?=\d)/g, "dn");
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The designation without its size nor its precision, folded: equal for the same article in two sizes. */
export function designationStem(article: Pick<VariantArticle, "designation" | "dimensions">): string {
  let words = sizeWords(article.designation);
  for (const part of (article.dimensions ?? "").split(" — ")) {
    const folded = sizeWords(part);
    if (!folded) continue;
    words = words.replace(new RegExp(`(?<=^| )${escapeRegExp(folded)}(?= |$)`, "g"), " ");
  }
  return words.replace(/\s+/g, " ").trim();
}

type SiblingIndex = { byRadical: Map<string, VariantArticle[]>; byStem: Map<string, VariantArticle[]> };

/** Same material and same designation once the size is removed; only when the article names its material. */
function stemKey(article: VariantArticle) {
  const material = sizeWords(article.material ?? "");
  const stem = designationStem(article);
  return material && stem ? `${material}|${stem}` : null;
}

function push<Value>(map: Map<string, Value[]>, key: string, value: Value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function indexSiblingPool(pool: readonly VariantArticle[]): SiblingIndex {
  const index: SiblingIndex = { byRadical: new Map(), byStem: new Map() };
  for (const article of pool) {
    if (!articleDimension(article)) continue;
    const radical = sizedRadical(article);
    if (radical) push(index.byRadical, radical, article);
    const stem = stemKey(article);
    if (stem) push(index.byStem, stem, article);
  }
  return index;
}

/**
 * The sized articles that are the same article as this one: by the radical of its workbook code when other articles
 * share it (each code's suffix being its article's size), else by the same material, both named, and the same
 * designation once the size is removed. Either way, a sibling is sold in the same unit.
 */
function familyOf(article: VariantArticle, index: SiblingIndex): VariantArticle[] {
  const radical = sizedRadical(article);
  const byRadical = radical ? index.byRadical.get(radical) ?? [] : [];
  const stem = stemKey(article);
  const family = byRadical.some((other) => other.id !== article.id) ? byRadical : stem ? index.byStem.get(stem) ?? [] : [];
  return family.filter((other) => other.id === article.id || sameUnit(other, article));
}

function compareLabels(left: string, right: string) {
  return left.localeCompare(right, "fr", { numeric: true, sensitivity: "base" });
}

/**
 * The model's size: the most frequent among its linked articles, a tie settled by the one size the kit's name says;
 * otherwise why it is not deduced.
 */
export function modelDimensionOf(
  lines: readonly Pick<VariantModelLine, "product_id">[],
  articlesById: ReadonlyMap<string, VariantArticle>,
  modelName = ""
): { dimension: VariantDimension; reason: null } | { dimension: null; reason: string } {
  // By nominal size, named after its most frequent wording (« DN50 · 54,0x1,5 » for a tube, two fittings « DN50 »).
  const counts = new Map<string, { dimension: VariantDimension; count: number; labels: Map<string, { dimension: VariantDimension; count: number }> }>();
  for (const line of lines) {
    const article = line.product_id ? articlesById.get(line.product_id) : undefined;
    const dimension = article ? articleDimension(article) : null;
    if (!dimension) continue;
    const nominal = nominalSize(dimension).key;
    const entry = counts.get(nominal) ?? { dimension, count: 0, labels: new Map() };
    entry.count += 1;
    const label = entry.labels.get(dimension.key) ?? { dimension, count: 0 };
    label.count += 1;
    entry.labels.set(dimension.key, label);
    counts.set(nominal, entry);
  }
  for (const entry of counts.values()) {
    entry.dimension = [...entry.labels.values()].reduce((best, label) => (label.count > best.count ? label : best)).dimension;
  }
  if (counts.size === 0) {
    return {
      dimension: null,
      reason: "La dimension du kit ne se déduit pas : aucune ligne n’est liée à un article qui porte une dimension.",
    };
  }
  const best = Math.max(...[...counts.values()].map((entry) => entry.count));
  const tied = [...counts.values()].filter((entry) => entry.count === best).map((entry) => entry.dimension);
  if (tied.length === 1) return { dimension: tied[0], reason: null };
  const named = tied.filter((dimension) => dimensionPattern(dimension.label).test(modelName) || dimensionPattern(nominalSize(dimension).label).test(modelName));
  if (named.length === 1) return { dimension: named[0], reason: null };
  const top = tied.map((dimension) => dimension.label).sort(compareLabels);
  return {
    dimension: null,
    reason: `La dimension du kit ne se déduit pas : ses articles sont autant en ${top.slice(0, -1).join(", ")} qu’en ${top[top.length - 1]}, et son nom ne la précise pas.`,
  };
}

/** « DN20 » also matches « dn 20 », never « DN200 ». */
function dimensionPattern(label: string) {
  let source = "";
  const characters = [...label.trim()];
  characters.forEach((character, index) => {
    const previous = characters[index - 1];
    if (/\s/.test(character)) {
      if (!source.endsWith("\\s*")) source += "\\s*";
      return;
    }
    if (previous && ((/\p{L}/u.test(previous) && /\p{N}/u.test(character)) || (/\p{N}/u.test(previous) && /\p{L}/u.test(character)))) {
      source += "\\s*";
    }
    source += escapeRegExp(character);
  });
  return new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`, "giu");
}

/** The model's name with its size replaced by the new one; « name – size » when the name does not say its size. */
export function declinedName(name: string, modelLabel: string, label: string) {
  // The whole size, else the part of it the name says: « … - 54,0x1,5 » becomes « … - 18,0x1,0 ».
  const parts = (value: string) => value.split("·").map((part) => part.trim());
  const [modelParts, newParts] = [parts(modelLabel), parts(label)];
  const pairs: [string, string][] = [[modelLabel, label]];
  if (modelParts.length === newParts.length && modelParts.length > 1) {
    modelParts.slice(1).forEach((part, index) => pairs.push([part, newParts[index + 1]]));
  }
  pairs.push([modelParts[0], newParts[0]]);
  for (const [from, to] of pairs) {
    if (!from || !to) continue;
    const replaced = name.replace(dimensionPattern(from), () => to);
    if (replaced !== name) return replaced.slice(0, MAX_ASSEMBLY_NAME_LENGTH);
  }
  const room = Math.max(MAX_ASSEMBLY_NAME_LENGTH - label.length - 3, 1);
  return `${name.slice(0, room).trimEnd()} – ${label}`.slice(0, MAX_ASSEMBLY_NAME_LENGTH);
}

function summarize(article: VariantArticle): VariantArticleSummary {
  return { ...article, has_reference_price: hasArticleReferencePrice(article), dimension: articleDimension(article)?.label ?? null };
}

/**
 * The grid before creation: the sizes proposed (those in which a line linked to an article of the model's size has a
 * sibling), each kit's default name, and for each line and size the article found, the candidates, the model's article
 * of another size kept to check, or the model line kept as it is. `pool` holds the company's active, validated
 * articles with a size.
 */
export function proposeDimensionVariants(input: {
  model: { id: string; name: string; unit?: string | null };
  lines: readonly VariantModelLine[];
  modelArticles: ReadonlyMap<string, VariantArticle>;
  pool: readonly VariantArticle[];
  takenNames: ReadonlySet<string>;
  members?: readonly VariantMember[];
}): DimensionVariantProposal {
  const lines = [...input.lines].sort((left, right) => left.position - right.position);
  const model = modelDimensionOf(lines, input.modelArticles, input.model.name);
  const articles = new Map<string, VariantArticle>(input.modelArticles);
  const index = indexSiblingPool(input.pool);
  const declinable = lines.map((line) => {
    const linked = line.product_id ? input.modelArticles.get(line.product_id) ?? null : null;
    const article = linked && articleDimension(linked) ? linked : null;
    return { line, article, ofModelSize: Boolean(article && sameNominal(articleDimension(article), model.dimension)), toChoose: !line.product_id && isArticleToChooseLine(line) };
  });

  const modelUnit = input.model.unit?.trim();
  const mainSeries = modelUnit ? declinable.filter(({ article, ofModelSize }) =>
    ofModelSize && article?.unit?.trim() && areSupplierUnitsCompatible(modelUnit, article.unit)) : [];

  // The main series supplies the sizes. Without a matching unit, fall back to the model's exact wording.
  const dimensions = new Map<string, { exact: VariantDimension | null; nominal: VariantDimension }>();
  if (model.dimension) {
    for (const { article, ofModelSize } of mainSeries.length > 0 ? mainSeries : declinable) {
      if (!article || !ofModelSize) continue;
      const exact = articleDimension(article)!.key === model.dimension.key;
      for (const sibling of familyOf(article, index)) {
        const dimension = articleDimension(sibling)!;
        if (sameNominal(dimension, model.dimension)) continue;
        const nominal = nominalSize(dimension);
        const entry = dimensions.get(nominal.key) ?? { exact: null, nominal };
        if (exact && !entry.exact) entry.exact = dimension;
        dimensions.set(nominal.key, entry);
      }
    }
  }
  const entries = [...dimensions.values()];
  const sorted = (mainSeries.length === 0 && entries.some((entry) => entry.exact) ? entries.filter((entry) => entry.exact) : entries)
    .map((entry) => entry.exact ?? entry.nominal)
    .sort((left, right) => compareLabels(left.label, right.label));
  const unavailableReason = model.reason ?? (sorted.length === 0
    ? "Aucun article du kit n’a d’équivalent dans une autre dimension parmi les articles actifs et validés du catalogue."
    : null);

  return {
    model: { id: input.model.id, name: input.model.name, dimension: model.dimension },
    unavailable_reason: unavailableReason,
    dimensions: sorted.map((dimension) => {
      const name = declinedName(input.model.name, model.dimension!.label, dimension.label);
      return { ...dimension, name, name_taken: input.takenNames.has(name) };
    }),
    lines: declinable.map(({ line, article, ofModelSize, toChoose }) => ({
      model_item_id: line.id,
      position: line.position,
      title: line.title,
      quantity: line.default_quantity,
      product_id: line.product_id,
      treatment: article || toChoose ? "declined" : "copied",
      cells: sorted.map((dimension): VariantCell => {
        if (toChoose) return { dimension: dimension.key, status: "to_choose", product_id: null, candidate_ids: [] };
        if (!article) return { dimension: dimension.key, status: "same", product_id: line.product_id, candidate_ids: [] };
        if (!ofModelSize) {
          // Its siblings in every size are only offered: which one the new kit needs is the estimator's call.
          const others = familyOf(article, index)
            .filter((other) => other.id !== article.id)
            .sort((left, right) => compareLabels(articleDimension(left)!.label, articleDimension(right)!.label))
            .slice(0, MAX_CANDIDATES);
          others.forEach((other) => articles.set(other.id, other));
          return { dimension: dimension.key, status: "other_dimension", product_id: article.id, candidate_ids: others.map((other) => other.id) };
        }
        // Its siblings at this nominal size; among several, the one worded exactly as the size when there is one.
        const sized = familyOf(article, index).filter((other) => sameNominal(articleDimension(other), dimension));
        const exact = sized.filter((other) => articleDimension(other)!.key === dimension.key);
        const candidates = (sized.length > 1 && exact.length === 1 ? exact : sized).slice(0, MAX_CANDIDATES);
        candidates.forEach((candidate) => articles.set(candidate.id, candidate));
        return {
          dimension: dimension.key,
          status: candidates.length === 1 ? "found" : "to_choose",
          product_id: candidates.length === 1 ? candidates[0].id : null,
          candidate_ids: candidates.map((candidate) => candidate.id),
        };
      }),
    })),
    model_lines: lines,
    articles: [...articles.values()].map(summarize),
    members: [...(input.members ?? [])],
  };
}

/** The line's total hours, their recorded rate and the note shown for a zero quantity. */
type HoursFor = { hours: number; perUnit: number | null; note: string | null };

/** Hours per unit × quantity (an empty quantity reads 1), with what the line says when they were rounded. */
function hoursFor(hoursPerUnit: number, quantity: number | null): HoursFor {
  const wanted = quantity ?? 1;
  return {
    hours: laborHoursForQuantity(hoursPerUnit, wanted).hours,
    perUnit: hoursPerUnit,
    note: roundedLaborHoursNote(hoursPerUnit, wanted),
  };
}

/** The hours per unit a model line keeps (withLineHoursPerUnit) while they still give its hours, else null. */
function keptHoursPerUnit(line: VariantModelLine): number | null {
  const kept = line.source_metadata[LINE_HOURS_PER_UNIT_KEY];
  if (typeof kept !== "number" || !Number.isFinite(kept) || kept < 0 || Math.round(kept * 10000) / 10000 !== kept) return null;
  const { hours } = laborHoursForQuantity(kept, line.default_quantity ?? 1);
  return hours === line.h_mo ? kept : null;
}

/**
 * The hours the model line gives for another quantity: the hours per unit it keeps, else its hours divided by its
 * quantity, × the quantity (an empty quantity reads 1).
 */
function modelHoursFor(line: VariantModelLine, quantity: number | null): HoursFor {
  const kept = keptHoursPerUnit(line);
  if (kept !== null) return hoursFor(kept, quantity);
  const base = line.default_quantity ?? 1;
  const wanted = quantity ?? 1;
  if (wanted === base || base <= 0 || line.h_mo <= 0) return { hours: line.h_mo, perUnit: null, note: null };
  return hoursFor(line.h_mo / base, wanted);
}

/** The model line's title without the size a previous variant appended to a line left « à choisir ». */
function titleBeforeSize(line: VariantModelLine) {
  const size = line.source_metadata.dimension;
  const suffix = typeof size === "string" && isArticleToChooseLine(line) ? ` – ${size}` : null;
  return suffix && line.title.endsWith(suffix) ? line.title.slice(0, -suffix.length) : line.title;
}

/**
 * The lines of one kit created: a line whose article is the model line's (or without article) is the model line at
 * the chosen quantity; a line given another article takes its designation, unit and reference price, and its laying
 * values where it carries them (hours = hours per unit × quantity, as the editor computes them; a role only if it is
 * one of the user's), the model line's otherwise; a line left to choose (or a model line a previous variant left to
 * choose) is a free line at 0, named after the model line and the size, flagged `article_to_choose` so that the
 * ouvrage counts it « sans prix de référence ». `roundedHours` lists the lines whose hours were rounded.
 */
export function buildVariantItems(input: {
  lines: readonly VariantModelLine[];
  choices: ReadonlyMap<string, VariantCellChoice>;
  articlesById: ReadonlyMap<string, VariantArticle>;
  laborRoleIds: ReadonlySet<string>;
  dimensionLabel: string;
  modelAssemblyId: string;
}): { items: VariantItem[]; roundedHours: VariantRoundedHours[] } {
  const roundedHours: VariantRoundedHours[] = [];
  const withHours = (item: VariantItem, modelItemId: string, hours: HoursFor): VariantItem => {
    if (hours.note) roundedHours.push({ model_item_id: modelItemId, position: item.position, title: item.title, message: hours.note });
    const sourceMetadata = hours.perUnit === null ? item.source_metadata : withLineHoursPerUnit(item.source_metadata, hours.perUnit);
    return { ...item, h_mo: hours.hours, source_metadata: sourceMetadata };
  };
  const items = input.lines.map((line) => {
    const { id: modelItemId, ...model } = line;
    const choice = input.choices.get(line.id) ?? { model_item_id: line.id, product_id: line.product_id, quantity: line.default_quantity };
    const quantity = choice.quantity;
    const manualKfo = line.source_metadata.k_fo_manual;
    const provenance = {
      kind: VARIANT_LINE_KIND,
      model_assembly_id: input.modelAssemblyId,
      model_item_id: modelItemId,
      dimension: input.dimensionLabel,
      ...(typeof manualKfo === "boolean" ? { k_fo_manual: manualKfo } : {}),
    };
    const leftToChoose = line.product_id === null && isArticleToChooseLine(line);
    if (choice.product_id === line.product_id && !leftToChoose) {
      return withHours({ ...model, default_quantity: quantity }, modelItemId, modelHoursFor(line, quantity));
    }
    if (choice.product_id === null) {
      return withHours({
        ...model,
        title: `${titleBeforeSize(line)} – ${input.dimensionLabel}`,
        product_id: null,
        unit_cost_ht_cents: 0,
        default_quantity: quantity,
        source_metadata: { ...provenance, article_to_choose: true },
      }, modelItemId, modelHoursFor(line, quantity));
    }
    const article = input.articlesById.get(choice.product_id);
    if (!article) throw new Error(`Article ${choice.product_id} absent de la déclinaison.`);
    const role = article.labor_role_id && input.laborRoleIds.has(article.labor_role_id) ? article.labor_role_id : line.labor_role_id;
    return withHours({
      ...model,
      title: article.designation,
      unit: article.unit?.trim() || line.unit,
      product_id: article.id,
      unit_cost_ht_cents: article.unit_price_cents,
      default_quantity: quantity,
      labor_role_id: role,
      k_fo: article.default_k_fo ?? line.k_fo,
      k_mo: article.default_k_mo ?? line.k_mo,
      source_metadata: article.default_k_fo === null ? provenance : { ...provenance, k_fo_manual: true },
    }, modelItemId, article.labor_hours_per_unit !== null
      ? hoursFor(article.labor_hours_per_unit, quantity)
      : modelHoursFor(line, quantity));
  });
  return { items, roundedHours };
}

/** The family label a kit created carries: the model's family key when it has one, else the model's id. */
export function dimensionFamilyTag(model: { id: string; source_metadata: unknown }, dimension: string) {
  return { key: readDimensionFamily(model.source_metadata)?.key ?? model.id, dimension };
}

export function readDimensionFamily(sourceMetadata: unknown): { key: string; dimension: string } | null {
  if (!sourceMetadata || typeof sourceMetadata !== "object" || Array.isArray(sourceMetadata)) return null;
  const family = (sourceMetadata as Record<string, unknown>)[DIMENSION_FAMILY_KEY];
  if (!family || typeof family !== "object" || Array.isArray(family)) return null;
  const { key, dimension } = family as Record<string, unknown>;
  return typeof key === "string" && key && typeof dimension === "string" ? { key, dimension } : null;
}
