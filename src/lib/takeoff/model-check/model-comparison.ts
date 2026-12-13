import { cadCsvCell } from "@/lib/cad/quantities";
import { normalizeTakeoffLevel, takeoffLevelRank } from "@/lib/takeoff/page-triage";

import type { ModelRow } from "./model-csv";
import { indexModelNetworks, modelMatcher, modelKeyOf, posteIdentityOf, type MatchVerdict, type ModelKey, type ModelNetwork, type PosteMeasure } from "./model-identity";

/**
 * The comparison of the takeoff with a BIM model, after measuring (« Comparer à la maquette »): per level and per network
 * and diameter of the model, what the estimator retained in MergeOne beside what the model counts, and their gap. The model
 * is the reference compared to, never a quantity: nothing here is retained, sent or written. Pure: the screen holds the
 * file, the settings and the estimator's corrections for the session only.
 */

/** Where a plan of the affaire stands (its building and level), as the table of postes reads it. */
export type TakeoffLocation = { key: string; building: string | null; level: string | null; label: string };

/** What a poste retains on the plans of one location (null: a plan not located, or a quantity entered for the whole affaire). */
export type RetainedQuantity = { itemId: string; label: string; unit: string; quantity: number; partial: boolean;
  location: TakeoffLocation | null; /** The poste's sections, root first: a network its designation does not name. */
  sections?: readonly string[] };

export type ModelCheckSettings = {
  /** Gap, in percent of the model, above which a row is highlighted. */
  threshold: number;
  /** Network keys left out of the comparison. */
  excludedNetworks: ReadonlySet<string>;
  /** Rows of the model whose `perimetre` is « non » are compared too. */
  includeOutOfScope: boolean;
  /** Per level (true), or every level together. */
  byLevel: boolean;
  /** The estimator's choice of a model level for a location of the takeoff (null: none), over the automatic one. */
  levelLinks: Readonly<Record<string, string | null>>;
  /** The estimator's choice of a model key for a poste (null: not compared), over the automatic one. */
  posteLinks: Readonly<Record<string, string | null>>;
  /** Axes can give a measured zero after clipping. */
  modelZeroIsMeasurement?: boolean;
};

export const DEFAULT_MODEL_CHECK_THRESHOLD = 10;
/** Networks the estimator does not price by default: the sprinkler. */
export const DEFAULT_EXCLUDED_NETWORKS: readonly string[] = ["SPK"];

export type ModelLevel = { key: string; level: string; tranche: string | null; label: string; code: string };

export type ModelCheckStatus = "ok" | "gap" | "model_partial" | "absent_takeoff" | "absent_model" | "unmatched" | "unit_mismatch";

export const MODEL_CHECK_STATUS_LABELS: Record<ModelCheckStatus, string> = {
  ok: "Dans le seuil",
  gap: "Écart au-delà du seuil",
  model_partial: "Total partiel de la maquette",
  absent_takeoff: "Absent du métré",
  absent_model: "Absent de la maquette",
  unmatched: "Non rapproché",
  unit_mismatch: "Unités différentes",
};

export type ModelCheckRow = {
  id: string;
  levelKey: string;
  levelLabel: string;
  label: string;
  measure: "length" | "count" | null;
  unit: string;
  takeoff: number | null;
  model: number | null;
  gap: number | null;
  gapPercent: number | null;
  status: ModelCheckStatus;
  postes: string[];
  partial: boolean;
  /**
   * The model's rows of this line that give no value for the measure compared (a tube without its length): its total is
   * partial, never an agreement nor an absence.
   */
  modelMissing: number;
};

export type PosteMatchView = {
  itemId: string;
  label: string;
  unit: string;
  total: number;
  verdict: MatchVerdict;
  /** The key the designation matched, before any correction. */
  auto: string | null;
  /** The key compared to, after the estimator's correction. */
  chosen: string | null;
  corrected: boolean;
  excluded: boolean;
};

export type LocationLinkView = { location: TakeoffLocation; auto: string | null; chosen: string | null; corrected: boolean };

export type NetworkView = { key: string; label: string; modelRows: number; postes: number; excluded: boolean };

export type ModelCheck = {
  keys: ModelKey[];
  levels: ModelLevel[];
  locations: LocationLinkView[];
  networks: NetworkView[];
  postes: PosteMatchView[];
  rows: ModelCheckRow[];
  outOfScopeRows: number;
};

const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9+-]+/g, " ").trim();
/**
 * The identity of a free level or tranche label: case, accents and spaces aside, every sign kept. Two free labels that
 * differ by a sign (« L01.A », « L01/A ») are two levels, as two pages share a free level only on the same label
 * (freeTakeoffLevelLabel): never merged, neither in the model's levels nor in the automatic link.
 */
const labelIdentity = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim().replace(/\s+/g, " ");
const byName = new Intl.Collator("fr", { numeric: true }).compare;
const levelCode = (text: string) => normalizeTakeoffLevel(text) ?? labelIdentity(text);

export function modelLevelOf(row: Pick<ModelRow, "level" | "tranche">): ModelLevel {
  const tranche = row.tranche?.trim() || null;
  return { key: `${labelIdentity(tranche ?? "")}|${labelIdentity(row.level)}`, level: row.level.trim(), tranche,
    label: tranche ? `${tranche} · ${row.level.trim()}` : row.level.trim(), code: levelCode(row.level) };
}

/**
 * The model level a location of the takeoff is compared to: the one level of the same code (« SS4 », « Sous-sol 4 »), its
 * tranche the location's building when the model has several of that code. None when no level, or several, fit.
 */
export function autoLevelLink(location: TakeoffLocation, levels: readonly ModelLevel[]): string | null {
  if (!location.level) return null;
  const code = levelCode(location.level);
  const same = levels.filter((level) => level.code === code);
  if (same.length === 1) return same[0].key;
  const building = location.building ? fold(location.building) : null;
  const tranche = building ? same.filter((level) => level.tranche && fold(level.tranche) === building) : [];
  return tranche.length === 1 ? tranche[0].key : null;
}

function levelOrder(code: string) {
  return takeoffLevelRank(code) ?? 5_000;
}

const sum = (values: readonly number[]) => Math.round(values.reduce((total, value) => total + value * 1_000_000, 0)) / 1_000_000;
const round = (value: number, digits: number) => Math.round(value * 10 ** digits) / 10 ** digits;

type Accumulator = {
  levelKey: string; levelLabel: string; order: number; compare: string;
  modelCount: number[]; modelLength: number[];
  /** The model's rows without a count, without a length: followed so that a partial total never passes for a match. */
  modelCountMissing: number; modelLengthMissing: number;
  takeoff: Map<string, { label: string; measure: PosteMeasure; value: number; partial: boolean }>;
};

/** Many rows name the same fitting or pipe across levels. Key only the original
 * fields used by modelKeyOf, before any normalization or aliases. */
function keysByRow(scoped: readonly ModelRow[]) {
  const lookup = new Map<string, ModelKey>();
  const keyOfRow = new Map<ModelRow, ModelKey>();
  for (const row of scoped) {
    const size = row.diameter === null ? null : Object.is(row.diameter, -0) ? "-0" : String(row.diameter);
    const raw = JSON.stringify([row.label, row.category, row.network, size]);
    let key = lookup.get(raw);
    if (!key) {
      key = modelKeyOf(row);
      if (lookup.size < 4096) lookup.set(raw, key);
    }
    keyOfRow.set(row, key);
  }
  return keyOfRow;
}

function indexLevels(scoped: readonly ModelRow[]) {
  const levelsBySource = new Map<string | null, Map<string, ModelLevel>>();
  const levelOf = (row: ModelRow) => {
    let levels = levelsBySource.get(row.tranche);
    if (!levels) {
      levels = new Map();
      levelsBySource.set(row.tranche, levels);
    }
    let level = levels.get(row.level);
    if (!level) {
      level = modelLevelOf(row);
      levels.set(row.level, level);
    }
    return level;
  };
  const ranks = new Map<string, number>();
  const rank = (code: string) => {
    const result = ranks.get(code) ?? levelOrder(code);
    ranks.set(code, result);
    return result;
  };
  const uniqueLevels = new Map<string, ModelLevel>();
  const rowLevels = scoped.map((row) => {
    const level = levelOf(row);
    uniqueLevels.set(level.key, level);
    return level.key;
  });
  const levels = [...uniqueLevels.values()].sort((left, right) => rank(left.code) - rank(right.code)
    || byName(left.label, right.label));
  return { levels, levelByKey: uniqueLevels, rowLevels, rank };
}

function exactGapPercent(gap: number | null, model: number | null) {
  return gap !== null && model !== null && model > 0 ? gap / model * 100 : null;
}

function gapStatus(percent: number | null, threshold: number): "gap" | "ok" {
  return percent === null || Math.abs(percent) > threshold ? "gap" : "ok";
}

/** Only a complete, comparable row responds to the threshold. Compare the
 * exact gap again, never the displayed percentage rounded to one decimal. */
export function reviseModelThreshold(check: ModelCheck, threshold: number): ModelCheck {
  const rows = check.rows.map((row) => {
    if (row.status !== "ok" && row.status !== "gap") return row;
    const status = gapStatus(exactGapPercent(row.gap, row.model), threshold);
    return status === row.status ? row : { ...row, status };
  });
  return { ...check, rows };
}

/** The comparison as the settings ask for it. */
export function buildModelCheck(model: readonly ModelRow[], quantities: readonly RetainedQuantity[],
  settings: ModelCheckSettings): ModelCheck {
  const scoped = model.filter((row) => settings.includeOutOfScope || row.inScope !== false);
  const keyOfRow = keysByRow(scoped);
  const allKeys = new Map<string, ModelKey>();
  for (const key of keyOfRow.values()) allKeys.set(key.key, key);
  const networks = new Map<string, NetworkView>();
  const noteNetwork = (network: ModelNetwork, field: "modelRows" | "postes") => {
    const view = networks.get(network.key) ?? { key: network.key, label: network.label, modelRows: 0, postes: 0,
      excluded: settings.excludedNetworks.has(network.key) };
    view[field] += 1;
    networks.set(network.key, view);
  };
  for (const key of keyOfRow.values()) if (key.network) noteNetwork(key.network, "modelRows");
  const keys = [...allKeys.values()].filter((key) => !key.network || !settings.excludedNetworks.has(key.network.key))
    .sort((left, right) => byName(left.label, right.label));
  const kept = new Set(keys.map(({ key }) => key));
  const byCode = new Map<string, ModelNetwork>();
  for (const { network } of allKeys.values()) if (network) byCode.set(network.key, network);
  const modelNetworks = indexModelNetworks([...byCode.values()]);
  const match = modelMatcher(allKeys);

  // Match each poste once, including excluded networks. A correction can name only a key still compared.
  const postes = new Map<string, PosteMatchView & { measure: PosteMeasure; metres: number | null }>();
  for (const quantity of quantities) {
    const known = postes.get(quantity.itemId);
    if (known) {
      known.total = sum([known.total, quantity.quantity]);
      continue;
    }
    const identity = posteIdentityOf(quantity.label, quantity.unit, modelNetworks, quantity.sections);
    for (const network of identity.networks) noteNetwork(network, "postes");
    const verdict = match(identity);
    const auto = verdict.status === "matched" ? verdict.key : null;
    const corrected = Object.hasOwn(settings.posteLinks, quantity.itemId);
    const wanted = corrected ? settings.posteLinks[quantity.itemId] : auto;
    const chosen = wanted && kept.has(wanted) ? wanted : null;
    const ownNetwork = identity.networks.length === 1 ? identity.networks[0].key : null;
    const excluded = !chosen && ((auto !== null && !kept.has(auto))
      || (ownNetwork !== null && settings.excludedNetworks.has(ownNetwork)));
    postes.set(quantity.itemId, { itemId: quantity.itemId, label: quantity.label, unit: quantity.unit, total: quantity.quantity,
      verdict, auto, chosen, corrected, excluded, measure: identity.measure, metres: identity.metres });
  }

  const { levels, levelByKey, rowLevels, rank } = indexLevels(scoped);
  const locations = [...new Map(quantities.flatMap(({ location }) => location ? [[location.key, location]] : [])).values()]
    .sort((left, right) => byName(left.label, right.label))
    .map((location): LocationLinkView => {
      const auto = autoLevelLink(location, levels);
      const corrected = Object.hasOwn(settings.levelLinks, location.key);
      const wanted = corrected ? settings.levelLinks[location.key] : auto;
      return { location, auto, chosen: wanted && levelByKey.has(wanted) ? wanted : null, corrected };
    });
  const linkOf = new Map(locations.map((view) => [view.location.key, view.chosen]));

  const groups = new Map<string, Accumulator>();
  const group = (levelKey: string, levelLabel: string, order: number, compare: string) => {
    const id = `${levelKey}\u0000${compare}`;
    let found = groups.get(id);
    if (!found) {
      found = { levelKey, levelLabel, order, compare, modelCount: [], modelLength: [], modelCountMissing: 0, modelLengthMissing: 0,
        takeoff: new Map() };
      groups.set(id, found);
    }
    return found;
  };
  const ALL = { key: "all", label: "Tous niveaux", order: 0 };
  for (const [at, row] of scoped.entries()) {
    const key = keyOfRow.get(row)!;
    if (!kept.has(key.key)) continue;
    const level = levelByKey.get(rowLevels[at])!;
    const target = settings.byLevel ? group(`model:${level.key}`, level.label, rank(level.code), key.key)
      : group(ALL.key, ALL.label, ALL.order, key.key);
    if (row.count !== null) target.modelCount.push(row.count);
    else target.modelCountMissing += 1;
    if (row.length !== null) target.modelLength.push(row.length);
    else target.modelLengthMissing += 1;
  }
  for (const quantity of quantities) {
    const poste = postes.get(quantity.itemId)!;
    if (poste.excluded || (!poste.chosen && poste.verdict.status === "unread")) continue;
    const compare = poste.chosen ?? `poste:${poste.itemId}`;
    const linked = quantity.location ? linkOf.get(quantity.location.key) : null;
    const level = linked ? levelByKey.get(linked)! : null;
    const target = !settings.byLevel ? group(ALL.key, ALL.label, ALL.order, compare)
      : level ? group(`model:${level.key}`, level.label, rank(level.code), compare)
        : quantity.location ? group(`takeoff:${quantity.location.key}`, quantity.location.label,
          levelOrder(levelCode(quantity.location.level ?? "")), compare)
          : group("unlocated", "Non localisé", 20_000, compare);
    const value = poste.measure === "length" && poste.metres !== null ? quantity.quantity * poste.metres : quantity.quantity;
    const known = target.takeoff.get(poste.itemId);
    target.takeoff.set(poste.itemId, { label: poste.label, measure: poste.measure, partial: quantity.partial || Boolean(known?.partial),
      value: sum([known?.value ?? 0, value]) });
  }

  // A key's measure: its postes' when they agree, else its kind's (a tube is a length, any other element a count).
  const keyMeasure = new Map<string, "length" | "count" | "mixed">();
  for (const { chosen, measure } of postes.values()) {
    if (!chosen) continue;
    const known = keyMeasure.get(chosen);
    keyMeasure.set(chosen, measure === "other" || (known && known !== measure) ? "mixed" : measure);
  }

  const rows: ModelCheckRow[] = [];
  for (const [id, entry] of groups) {
    const key = allKeys.get(entry.compare);
    const contributions = [...entry.takeoff.values()];
    const partial = contributions.some((contribution) => contribution.partial);
    const names = contributions.map(({ label }) => label).sort((left, right) => left.localeCompare(right, "fr"));
    const takeoffTotal = contributions.length ? sum(contributions.map(({ value }) => value)) : null;
    if (!key) {
      const poste = postes.get(entry.compare.slice("poste:".length))!;
      const measure = poste.measure === "other" ? null : poste.measure;
      rows.push({ id, levelKey: entry.levelKey, levelLabel: entry.levelLabel, label: poste.label, measure,
        unit: measure === "length" ? "m" : poste.unit, takeoff: takeoffTotal, model: null, gap: null, gapPercent: null,
        // A poste the estimator unlinked, or whose designation fits several keys, is not compared: never « absent ».
        status: poste.corrected || poste.verdict.status === "ambiguous" || measure === null ? "unmatched" : "absent_model",
        postes: names, partial, modelMissing: 0 });
      continue;
    }
    const measure = keyMeasure.get(key.key) ?? (key.kind === "other" ? "count" : "length");
    if (measure === "mixed") {
      rows.push({ id, levelKey: entry.levelKey, levelLabel: entry.levelLabel, label: key.label, measure: null, unit: "",
        takeoff: null, model: null, gap: null, gapPercent: null, status: "unit_mismatch", postes: names, partial, modelMissing: 0 });
      continue;
    }
    const modelValues = measure === "length" ? entry.modelLength : entry.modelCount;
    const modelMissing = measure === "length" ? entry.modelLengthMissing : entry.modelCountMissing;
    const modelTotal = modelValues.length ? sum(modelValues) : null;
    const hasModel = modelTotal !== null && (modelTotal > 0 || (settings.modelZeroIsMeasurement && measure === "length"));
    const hasTakeoff = takeoffTotal !== null && takeoffTotal > 0;
    if (!(modelTotal !== null && modelTotal > 0) && !hasTakeoff && !modelMissing) continue;
    const gap = hasModel && hasTakeoff ? sum([takeoffTotal, -modelTotal]) : null;
    // The threshold reads the exact share; the rounded one is only shown: 10,04 % is beyond 10 %, though shown « 10 ».
    const exactPercent = exactGapPercent(gap, modelTotal);
    const gapPercent = exactPercent !== null ? round(exactPercent, 1) : null;
    // A model whose rows lack the value compared has a partial total: its gap is shown, never as within the threshold, and
    // the takeoff is never said absent from it.
    const status: ModelCheckStatus = !hasTakeoff ? "absent_takeoff" : modelMissing ? "model_partial" : !hasModel ? "absent_model"
      : gapStatus(exactPercent, settings.threshold);
    rows.push({ id, levelKey: entry.levelKey, levelLabel: entry.levelLabel, label: key.label, measure,
      unit: measure === "length" ? "m" : "u", takeoff: takeoffTotal, model: modelTotal, gap, gapPercent, status, postes: names,
      partial, modelMissing });
  }
  const orderOf = new Map([...groups.values()].map((entry) => [entry.levelKey, entry.order]));
  rows.sort((left, right) => (orderOf.get(left.levelKey)! - orderOf.get(right.levelKey)!)
    || byName(left.levelLabel, right.levelLabel)
    || Number(left.id.includes("\u0000poste:")) - Number(right.id.includes("\u0000poste:"))
    || byName(left.label, right.label));

  const posteViews = [...postes.values()].map((poste): PosteMatchView => ({ itemId: poste.itemId, label: poste.label,
    unit: poste.unit, total: poste.total, verdict: poste.verdict, auto: poste.auto, chosen: poste.chosen, corrected: poste.corrected,
    excluded: poste.excluded }))
    .sort((left, right) => byName(left.label, right.label));
  return { keys, levels, locations, networks: [...networks.values()].sort((left, right) => left.label.localeCompare(right.label, "fr")),
    postes: posteViews, rows, outOfScopeRows: model.length - scoped.length };
}

/** The networks excluded when a model is loaded: those the estimator does not price by default, if the model has them. */
export function defaultExcludedNetworks(model: readonly ModelRow[]) {
  const excluded = new Set<string>();
  const codes = new Set<string>(), labels = new Set<string>();
  for (const row of model) {
    // When the CSV provides a category or a network, it is the explicit
    // network column alone that names it. Otherwise the label is parsed.
    const explicit = row.network !== null || row.category !== null;
    const source = explicit ? row.network ?? "" : row.label;
    const seen = explicit ? codes : labels;
    if (seen.has(source)) continue;
    seen.add(source);
    const key = modelKeyOf(row).network?.key;
    if (key && DEFAULT_EXCLUDED_NETWORKS.includes(key)) excluded.add(key);
  }
  return excluded;
}

const sheetValues = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 2, useGrouping: false });
const sheetPercent = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1, useGrouping: false });
const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);

const decimal = (value: number | null, digits: 1 | 2 = 2) => value === null ? ""
  : (digits === 1 ? sheetPercent : sheetValues).format(value);

const HEADINGS = ["Niveau", "Réseau et diamètre", "Unité", "Métré MergeOne", "Maquette", "Écart", "Écart (%)", "Statut",
  "Postes MergeOne", "Note du niveau"];

function tableOf(rows: readonly ModelCheckRow[], notes: Readonly<Record<string, string>>) {
  return [HEADINGS, ...rows.map((row) => [row.levelLabel, row.label, row.unit, decimal(row.takeoff), decimal(row.model),
    decimal(row.gap), decimal(row.gapPercent, 1), `${MODEL_CHECK_STATUS_LABELS[row.status]}${row.partial ? " (métré partiel)" : ""}`,
    row.postes.join(" + "), notes[row.levelKey]?.trim() ?? ""])];
}

/** The table as a CSV file a spreadsheet opens as is: semicolons, decimal commas, UTF-8 with its mark. */
export function modelCheckCsv(rows: readonly ModelCheckRow[], notes: Readonly<Record<string, string>>) {
  // A number is written as is (a negative gap is no formula); any text is escaped against formulas and delimiters.
  const cell = (value: string) => /^-?\d+(?:,\d+)?$/.test(value) ? value : cadCsvCell(value);
  return `${BYTE_ORDER_MARK}${tableOf(rows, notes).map((cells) => cells.map(cell).join(";")).join("\r\n")}\r\n`;
}

/**
 * The table as text to paste into a spreadsheet: tabs between cells, one line per row. A number is pasted as is (a negative
 * gap is no formula); a text that a spreadsheet would run (« =1+1 », « @… ») is kept as text.
 */
export function modelCheckTsv(rows: readonly ModelCheckRow[], notes: Readonly<Record<string, string>>) {
  const cell = (value: string) => {
    const flat = value.replace(/[\t\r\n]+/g, " ");
    return /^-?\d+(?:,\d+)?$/.test(flat) || !/^[=+\-@]/.test(flat) ? flat : `'${flat}`;
  };
  return tableOf(rows, notes).map((cells) => cells.map(cell).join("\t")).join("\n");
}
