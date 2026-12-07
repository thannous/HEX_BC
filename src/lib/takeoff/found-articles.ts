import type { PosteQualifiers } from "./poste-list";
import { parsePipeLabel } from "./vectors/vocabulary";

type ArticleText = { label: string; unit: string };

function nominalDiameters(label: string) {
  return [...label.matchAll(/\bDN\s*(\d{1,4}(?:[.,]\d+)?)(?![\p{L}\d]|[.,]\d)/giu)];
}

const LIST_SEPARATOR = /^\s*(?:[,;+&](?:\s*(?:et|ou))?|et|ou)\s*$/iu;
const LENGTH_WORD = /(?<!\p{L})(?:[eé]vacuations?|tubes?|tuyaux?|conduites?|canalisations?|r[eé]seaux?|chutes?|descentes?)(?!\p{L})/iu;
const EQUIPMENT_WORD = /\b(?:vannes?|robinets?|clapets?|coudes?|tés?|siphons?|raccords?|manchons?|réductions?|culottes?|bouchons?)\b/iu;

/** Split only an explicit list of sizes sharing the same designation. A range or a transition keeps its source label. */
export function proposeFoundArticles(label: string): ArticleText[] {
  const diameters = nominalDiameters(label);
  const unit = diameters.length > 0 && LENGTH_WORD.test(label) && !EQUIPMENT_WORD.test(label) ? "m" : "";
  const first = diameters[0];
  const last = diameters.at(-1);
  if (!first || !last || diameters.length < 2 || diameters.slice(1).some((diameter, index) => {
    const previous = diameters[index];
    return !LIST_SEPARATOR.test(label.slice(previous.index + previous[0].length, diameter.index));
  })) return [{ label, unit }];

  const sizes = [...new Set(diameters.map((match) => match[1].replace(".", ",")))];
  if (sizes.length < 2) return [{ label, unit }];
  const before = label.slice(0, first.index).trimEnd();
  const after = label.slice(last.index + last[0].length).trimStart();
  const parenthesized = before.endsWith("(") && after.startsWith(")");
  const prefix = (parenthesized ? before.slice(0, -1) : before).replace(/[\s:–—-]+$/u, "");
  const suffix = (parenthesized ? after.slice(1) : after).trim();
  return sizes.map((size) => ({ label: [prefix && `${prefix} –`, `DN ${size}`, suffix].filter(Boolean).join(" "), unit }));
}

/** Read qualifiers from the edited designation so a changed diameter never submits its old suggestion. */
export function foundArticleQualifiers(label: string): PosteQualifiers | undefined {
  const diameters = nominalDiameters(label);
  if (diameters.length !== 1) return undefined;
  const [diameter] = diameters;
  if (/^\s*(?:[–—/x×-]|à|et|ou)\s*\d/iu.test(label.slice(diameter.index + diameter[0].length))) return undefined;
  const { network, materialLabel } = parsePipeLabel(label);
  const material = /\bPVC[\s-]+Me\b/iu.test(label) ? "PVC Me" : materialLabel;
  return {
    ...(network ? { network } : {}),
    ...(material ? { material } : {}),
    diameter: `DN ${diameter[1].replace(",", ".")}`,
  };
}
