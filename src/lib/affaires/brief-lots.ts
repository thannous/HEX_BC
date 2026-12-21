import type { AffaireIntakeBriefSource } from "./intake";

type LotEntry = { text: string; sourceDocumentIds: string[] };

function cleanLabel(value: string) {
  return value.trim().slice(0, 160).replace(/\s+/g, " ").replace(/[.,;:…\s]+$/u, "");
}

// Only explicit abbreviations have a meaning without their long form. An
// arbitrary prefix may instead identify a subdivision (« CVC – Bâtiment A »).
const disciplines = new Map([["plb", "plomberie"]]);

function lotParts(value: string) {
  const text = cleanLabel(value).normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/^lot\s+(?:n[°º]\s*)?/i, "").replace(/[–—]/g, "-").replace(/’/g, "'");
  const suffix = /^(.+?)\s*\(\s*([A-Z0-9]{2,6})\s*\)$/.exec(text);
  const prefix = /^([A-Za-z0-9]{2,6})\s*(?:-|·|:)\s+(.+)$/.exec(text) ?? /^(\d{1,4})\s+(.+)$/.exec(text);
  const code = (suffix?.[2] ?? prefix?.[1])?.toLowerCase();
  const name = (suffix?.[1] ?? prefix?.[2])?.trim().toLowerCase();
  if (!code || !name) return { key: text.toLowerCase() };
  if (disciplines.get(code) === name) return { key: name };
  const key = name + " (" + code + ")";
  // A location in parentheses qualifies the work. It never names the trade.
  if (/^(?:rdc|toi|ss\d+|[rnz]\d+)$/.test(code)) return { key };
  return suffix || /^\d+$/.test(code) ? { key, code, name } : { key };
}

export function briefLotKeyFor(labels: readonly string[]) {
  const aliases = new Map<string, string | null>();
  function bind(label: string, key: string) {
    aliases.set(label, aliases.has(label) && aliases.get(label) !== key ? null : key);
  }
  for (const label of labels) {
    const { key, code, name } = lotParts(label);
    if (!code || !name) continue;
    bind(code, key);
    if (/^\d+$/.test(code)) bind(name, key);
  }
  // An unnumbered discipline can identify one numbered lot, never two.
  for (const [code, name] of disciplines) bind(code, aliases.get(name) ?? name);
  return (label: string) => {
    const { key } = lotParts(label);
    return aliases.get(key) ?? key;
  };
}

export function mergeBriefLots(entries: readonly LotEntry[]) {
  const keyFor = briefLotKeyFor(entries.map(entry => entry.text));
  const groups = new Map<string, { text: string; ids: Set<string> }>();
  for (const entry of entries) {
    const text = cleanLabel(entry.text);
    if (!text) continue;
    const key = keyFor(text);
    const group = groups.get(key) ?? { text, ids: new Set<string>() };
    if (lotParts(group.text).key !== key && lotParts(text).key === key) group.text = text;
    for (const id of entry.sourceDocumentIds) group.ids.add(id);
    groups.set(key, group);
  }
  return Array.from(groups.values()).slice(0, 20).map(({ text, ids }) => ({ text, sourceDocumentIds: [...ids] }));
}

export function briefLotLabels(labels: readonly string[]) {
  return mergeBriefLots(labels.map(text => ({ text, sourceDocumentIds: [] }))).map(entry => entry.text);
}

// Remap before dropping old positions. Different documents can share a name,
// and a single document can be evidence for more than one lot.
export function remapLotSources(previous: readonly string[], next: readonly string[], sources: readonly AffaireIntakeBriefSource[]) {
  const keyFor = briefLotKeyFor([...previous, ...next]);
  const indexes = new Map(next.map((text, index) => [keyFor(text), index]));
  const links = new Map<string, AffaireIntakeBriefSource>();
  for (const source of sources) {
    if (source.blockKey !== "lots") continue;
    const label = previous[source.entryIndex];
    const entryIndex = label && indexes.get(keyFor(label));
    if (typeof entryIndex !== "number") continue;
    const key = entryIndex + ":" + source.sourceDocumentId;
    if (!links.has(key) || (!links.get(key)?.rationale && source.rationale)) {
      links.set(key, { ...source, entryIndex });
    }
  }
  return [...links.values()];
}
