import type { AffaireIntakeBriefSource } from "./intake";

type LotEntry = { text: string; sourceDocumentIds: string[] };

function cleanLabel(value: string) {
  return value.trim().slice(0, 160).replace(/\s+/g, " ").replace(/[.,;:…\s]+$/u, "");
}

// A code alone may identify a lot only when it has a single expansion. Keep
// subdivisions, numbers, qualifiers and conflicting expansions distinct.
function lotParts(value: string) {
  const text = cleanLabel(value).normalize("NFD").replace(/\p{M}/gu, "")
    .replace(/^lot\s+(?:n[°º]\s*)?/i, "").replace(/[–—]/g, "-").replace(/’/g, "'");
  const suffix = /^(.+?)\s*\(\s*([A-Z0-9]{2,6})\s*\)$/.exec(text);
  const prefix = /^([A-Za-z0-9]{2,6})\s+(?:-|·|:)\s+(.+)$/.exec(text);
  const code = suffix?.[2] ?? prefix?.[1];
  const name = suffix?.[1] ?? prefix?.[2];
  return code && name
    ? { key: (name + " (" + code + ")").toLowerCase(),
        // Only a parenthesized code or an explicit number is a reliable
        // abbreviation. A prefix can also name a trade split by building.
        code: suffix || /^\d+$/.test(code) ? code.toLowerCase() : undefined }
    : { key: text.toLowerCase() };
}

export function briefLotKeyFor(labels: readonly string[]) {
  const aliases = new Map<string, string | null>();
  for (const label of labels) {
    const { key, code } = lotParts(label);
    if (code) aliases.set(code, aliases.has(code) && aliases.get(code) !== key ? null : key);
  }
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
