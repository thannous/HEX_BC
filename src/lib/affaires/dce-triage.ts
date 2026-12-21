import type { DocumentStudy } from "./document-study";
import type { DocumentHeading } from "./dce-heading";
import { usable, type DceFile } from "./dce";
import { matchRevisions, type RevisionMatch } from "./dce-revisions";

const trades: [string, RegExp][] = [
  ["Plomberie", /\b(plomberie|plumbing|water services|sanitaires?|public health|eau froide|eau chaude|ph)\b/],
  ["Tuyauterie", /\b(piping|pipework|tuyauterie|chilled water|hydraulique|hydraulic)\b/],
  ["Ventilation", /\b(ventilation|ductwork|aeraulique|ahu|gaines)\b/],
  ["Climatisation", /\b(dx|detente directe|climatisation|air conditioning|vrv|vrf)\b/],
  ["Désenfumage", /\b(smoke|desenfumage)\b/],
  ["Sécurité incendie", /\b(incendie|fire safety|fire protection|sprinklers?)\b/],
  ["Électricité", /\b(electricite|electrical|cfo|cfa)\b/],
  ["Gros œuvre", /\b(gros oeuvre|gros œuvre|structure beton)\b/],
  ["Chauffage", /\b(chauffage|heating)\b/],
  ["CVC", /\b(cvc|hvac|mechanical)\b/],
];
const clean = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[-_./]/g, " ");
export const numberPattern = /\blot\s*(?:n[°ºo]?\s*)?(\d{1,4}[a-z]?(?:\.\d+)?)\b/i;
const commonDocument =
  /\b(interface[s]?|planning|combined|additif|addendum|reglement|ccap|modificatif|changes|deviations|limites? de prestations?)\b/;
function tradeNames(text: string) {
  if (!text) return [];
  const normalized = clean(text);
  const values = trades.filter(([, pattern]) => pattern.test(normalized)).map(([name]) => name);
  return values.length > 1 ? values.filter((name) => name !== "CVC") : values;
}
export function identify(path: string, text?: string) {
  const segments = path.split("/").reverse();
  const title = segments
    .map((s, i) => (i === 0 ? s.replace(/\.[a-z][a-z0-9]{1,4}$/i, "") : s).replaceAll("_", " "))
    .find((s) => numberPattern.test(s));
  const number = title?.match(numberPattern)?.[1] ?? text?.match(numberPattern)?.[1];
  let found = tradeNames(title ?? "");
  for (const segment of segments) {
    if (found.length) break;
    found = tradeNames(segment);
  }
  if (!found.length) found = tradeNames(text ?? "");
  const label = title
    ?.split(numberPattern)
    .at(-1)
    ?.replace(/^[ .–-]+/, "")
    .trim()
    .slice(0, 60);
  const context = clean(segments.slice(0, 2).join(" "));
  const common = commonDocument.test(context) || /\btce\b/.test(context);
  const passage = text
    ?.split(/[\n\r]+/)
    .find((line) => /à la charge|hors lot|limite[s]? de prestation|by others|interface|lot\s*\d/i.test(line))
    ?.trim()
    .slice(0, 200);
  return {
    number: number?.toUpperCase(),
    label,
    found,
    common,
    passage,
    reading: text === undefined ? "path" : text.trim() ? "excerpt" : "empty",
  } as const;
}
export type Signal = ReturnType<typeof identify> & { study?: DocumentStudy; heading?: DocumentHeading };
export type Decision = "keep" | "review" | "skip" | "reference";
export const labels = { keep: "Retenir", review: "À vérifier", skip: "Écarter", reference: "Pour information" };

function workbookLots(s: Signal) {
  return !s.number && s.study?.kind === "excel" ? s.study.lots : [];
}

export function isPriceSchedule(title: string) {
  const name = clean(title).replace(/[^a-z0-9]+/g, " ");
  return /\b(dpgf|d p g f|dqe|d q e|bpu|b p u|boq|b o q|decomposition du prix|bordereau des prix unitaires|detail quantitatif estimatif|bill of quantities)\b/.test(name);
}

export function dedicatedLot(name: string) {
  const title = name.replaceAll("_", " ").trim();
  const match = numberPattern.exec(title);
  if (!match) return;
  const prefix = title.slice(0, match.index).replace(/[\s._–-]/g, "");
  if (prefix && !/^(?:dpgf|boq|dqe|bpu)$/i.test(prefix)) return;
  const rest = title.slice(match.index + match[0].length);
  if (numberPattern.test(rest) || /^[^a-z0-9]*(?:(?:et|a|and|to)\b[^a-z0-9]*)?\d/.test(clean(rest))) return;
  return match[1].toUpperCase();
}

// A cell can cite another lot. Only the name of a visible sheet can
// establish that a shared price schedule actually covers the chosen lot.
function priceSheets(signal: Signal, path: string, lots: string[]) {
  const study = signal.study;
  if (lots.length < 2 || study?.kind !== "excel" || signal.number || study.excessLots) return [];
  const parts = path.split("/");
  if (!isPriceSchedule(parts.at(-1)!) && !isPriceSchedule(signal.heading?.title ?? "")) return [];
  // TCE describes the scope of the workbook. Real interfaces and amendments still need review.
  const context = clean(parts.slice(-2).join(" "));
  if (signal.common && (!/\btce\b/.test(context) || commonDocument.test(context))) return [];
  return study.lots.flatMap(({ number, source, sheet, tabs }, i) => {
    if (tabs) return tabs.map(tab => ({ ...tab, lot: lots[i] }));
    // Older deposits store the tab name, optionally followed by a cell address.
    const name = source.replace(/ · [A-Z]{1,3}\d+$/, "");
    if (study.empty && name === source && !study.tables.some(t => t.sheet === sheet)) return [];
    return dedicatedLot(name) === number ? [{ name, sheet, lot: lots[i] }] : [];
  }).sort((a, b) => a.sheet - b.sheet);
}

export function buildTriage(files: DceFile[], signals: Signal[], priorNames: string[] = [], mode: "active" | "receipt" = "active") {
  const numbered = new Map<string, { name: string; trades: string[] }>();
  const direct = new Set<string>();
  function remember(number: string, found: string[], label?: string) {
    const prev = numbered.get(number);
    if (!prev || (!prev.trades.length && found.length))
      numbered.set(number, {
        name: ["Lot " + number, found.join(" / ") || label].filter(Boolean).join(" · "),
        trades: found,
      });
  }
  for (const signal of signals) {
    if (signal.number) remember(signal.number, signal.found, signal.label);
    const linked = workbookLots(signal);
    if (linked.length === 1) remember(linked[0].number, linked[0].found);
  }
  // Cite secondary numbers only after resolving all direct sources. Even an
  // unlabelled direct lot must never acquire a trade from a shared schedule.
  for (const key of numbered.keys()) direct.add(key);
  for (const signal of signals) {
    for (const lot of workbookLots(signal)) if (!direct.has(lot.number)) remember(lot.number, lot.found);
  }
  // A more descriptive label cannot uncheck a saved or in-progress lot.
  const preferred = new Map<string, string | null>();
  for (const name of priorNames) {
    const number = name.match(numberPattern)?.[1].toUpperCase();
    if (number) preferred.set(number, preferred.has(number) ? null : name);
  }
  // A trade can keep its identity only when it maps to one direct, single-trade lot.
  // Never apply an unnumbered choice to multiple numbers or a shared register.
  const byTrade = new Map<string, string | null>();
  const previous = new Set(priorNames);
  for (const [number, item] of numbered) {
    item.name = preferred.get(number) ?? item.name;
    for (const trade of item.trades) {
      if (previous.has(trade)) byTrade.set(trade, byTrade.has(trade) ? null : number);
    }
  }
  const discovered = new Map<string, string>();
  for (const [trade, number] of byTrade) {
    if (!number || !direct.has(number) || preferred.has(number)) continue;
    const item = numbered.get(number)!;
    if (item.trades.length !== 1) continue;
    item.name = trade;
    discovered.set(trade, number);
  }
  // Numbered lots can be refined by a later file. Only index their final
  // descriptions, in first-appearance order, before linking unnamed pieces.
  const lotsByTrade = new Map<string, string[]>();
  for (const [number, { name, trades }] of numbered) {
    // Multi-lot registers mention other trades without assigning them to this scope.
    if (!direct.has(number)) continue;
    for (const trade of trades) {
      const names = lotsByTrade.get(trade);
      if (names) names.push(name);
      else lotsByTrade.set(trade, [name]);
    }
  }
  const copies = new Map<string, number>();
  // Only historical receipts need the old suffix heuristic to infer clicks.
  // Live triage uses one matcher for every supported format.
  const revisions = new Map<string, Set<number>>();
  const keys = mode === "receipt" ? files.map((file) =>
    file.path
      .replace(/[-_ ](?:ind(?:ice)?|rev(?:ision)?|[pc])[-_ ]?[a-z0-9]{1,4}(?=\.[^.]+$)/i, "")
      .toLowerCase(),
  ) : undefined;
  const rows = signals.map((s, i) => {
    const linked = workbookLots(s);
    const lots = linked.length ? linked.map(lot => numbered.get(lot.number)!.name) : s.number
      ? [numbered.get(s.number)!.name]
      : s.found.flatMap((name) => lotsByTrade.get(name) ?? [name]);
    // The full ordered sequence of verified SHA-256 fragments and byte length
    // identify non-empty originals, independently of their names and folders.
    const key = files[i].size && files[i].parts.length ? files[i].size + ":" + files[i].parts.join(",") : "";
    const copy = key ? copies.get(key) : undefined;
    if (key && copy === undefined) copies.set(key, i);
    if (keys) {
      const contents = revisions.get(keys[i]) ?? new Set<number>();
      contents.add(copy ?? i);
      revisions.set(keys[i], contents);
    }
    return {
      ...s,
      lots: [...new Set(lots)],
      priceSheets: mode === "active" ? priceSheets(s, files[i].path, lots) : [],
      copy,
      revision: false,
      match: undefined as RevisionMatch | undefined,
      file: files[i],
      index: i,
    };
  });
  // Visit each association once. Keep the first source at each priority
  // instead of scanning the entire dossier again for every lot.
  const groups = new Map<string, { first: string; count: number; explicit?: string; written?: string; cited?: string }>();
  const matches = mode === "active" ? matchRevisions(rows) : undefined;
  for (const row of rows) {
    // Two indices with identical bytes do not need a revision comparison.
    row.match = matches?.get(row.index);
    row.revision = keys ? revisions.get(keys[row.index])!.size > 1 : row.match?.kind === "check";
    let written: boolean | undefined;
    for (const name of row.lots) {
      let group = groups.get(name);
      if (!group) groups.set(name, group = { first: row.file.path, count: 0 });
      group.count++;
      const tab = workbookLots(row).find(lot => numbered.get(lot.number)?.name === name);
      if (tab && workbookLots(row).length > 1) {
        group.cited ??= row.file.path + " · " + tab.source;
      } else if (row.number || tab) {
        group.explicit ??= row.file.path + (tab ? " · " + tab.source : "");
      } else if (!group.explicit && !group.written) {
        written ??= /\b(cctp|dpgf|bpu|dqe|specifications?|quantitatif)\b/.test(clean(row.file.path));
        if (written) group.written = row.file.path;
      }
    }
  }
  const order = new Intl.Collator("fr", { numeric: true });
  const lots = Array.from(groups.keys()).sort(order.compare).map((name) => {
    const { count, first, explicit, written, cited } = groups.get(name)!;
    return {
      name,
      count,
      source: explicit ?? written ?? cited ?? first,
      reason: discovered.has(name) ? "Lot " + discovered.get(name) : explicit ? "Lot numéroté" : written ? "Pièce écrite" : cited ? "Lot cité dans un classeur" : "Discipline repérée",
      suggested: Boolean(explicit || (!direct.size && written)),
    };
  });
  return { rows, lots };
}

type TriageRow = ReturnType<typeof buildTriage>["rows"][number];

// Keep manifest indices stable. Only redirect the links within each exact
// content group, even when its best representative occurs later in the ZIP.
export function prioritizeCopies(
  rows: TriageRow[], lots: string[], choices?: readonly (Decision | undefined)[], confirmed?: ReadonlySet<number>,
) {
  const leaders = new Map<number, number>();
  function rank(row: TriageRow) {
    const decision = choices?.[row.index];
    const inScope = row.lots.some(lot => lots.includes(lot));
    if (decision === "keep") return confirmed?.has(row.index) ? 6 : 5;
    if (decision === "skip") return -1;
    if (!usable(row.file)) return inScope ? 1 : 0;
    if (!inScope) return 2;
    return row.lots.length === 1 && !row.common && row.reading !== "empty" ? 4 : 3;
  }
  for (const row of rows) {
    if (row.copy === undefined) continue;
    const current = leaders.get(row.copy) ?? row.copy;
    leaders.set(row.copy, rank(row) > rank(rows[current]) ? row.index : current);
  }
  if (![...leaders].some(([first, best]) => first !== best)) return rows;
  const ranked = rows.map(row => {
    const first = row.copy ?? row.index;
    const best = leaders.get(first);
    if (best === undefined || best === first) return row;
    return { ...row, copy: best === row.index ? undefined : best };
  });
  // Redirect every link once when a different copy has become the source.
  const redirects = new Map<number[], number[]>();
  return ranked.map(row => {
    const original = rows[rows[row.index].copy ?? row.index];
    const match = original.match;
    if (!match) return row;
    let members = redirects.get(match.members);
    if (!members) {
      members = match.members.map(i => leaders.get(i) ?? i);
      redirects.set(match.members, members);
    }
    const latest = match.latest === undefined ? undefined : leaders.get(match.latest) ?? match.latest;
    return { ...row, revision: original.revision, match: { ...match, members, latest } };
  });
}

export function propose(
  row: TriageRow,
  selected: string[],
): [Decision, string, string] {
  if (row.copy !== undefined)
    return [
      "skip",
      "Doublon exact de la pièce " + (row.copy + 1) + " · " + (row.lots.join(", ") || "lot à vérifier"),
      "Doublons exacts",
    ];
  if (!usable(row.file))
    return [
      "reference",
      "Original seul · pièce vide, format non pris en charge ou plus de 50 Mo",
      "Originaux seuls",
    ];
  if (row.match?.kind === "previous")
    return ["reference", row.match.reason, "Anciennes révisions"];
  if (row.revision && !(row.match && row.lots.length === 1 && !selected.includes(row.lots[0]) && !row.common))
    return ["review", row.match?.reason ?? "Indices à comparer", "Indices à comparer"];
  if (row.heading?.conflict) return ["review", "Le titre et le chemin indiquent des lots différents", "Lot à confirmer"];
  const tabs = row.priceSheets.filter(t => selected.includes(t.lot));
  if (tabs.length && row.reading !== "empty") {
    const names = tabs.slice(0, 3).map(t => "« " + t.name + " »").join(", ");
    const more = tabs.length > 3 ? " (+" + (tabs.length - 3) + ")" : "";
    return ["keep", "Cadre de prix · " + (tabs.length > 1 ? "Onglets " : "Onglet ") + names + more, "Pièces des lots sélectionnés"];
  }
  if (row.common || (row.passage && !row.lots.some((name) => selected.includes(name))))
    return ["review", "Interface ou pièce commune", "Pièces communes"];
  if (row.reading === "empty") return ["review", "Texte non lisible", "Lecture impossible"];
  if (row.lots.length > 1) return ["review", "Plusieurs lots possibles", "Plusieurs lots possibles"];
  if (!row.lots.length) return ["review", "Affectation incertaine", "Lot à déterminer"];
  return selected.includes(row.lots[0])
    ? ["keep", row.lots[0], "Pièces des lots sélectionnés"]
    : ["reference", "Autre lot · " + row.lots[0], "Autres lots"];
}
