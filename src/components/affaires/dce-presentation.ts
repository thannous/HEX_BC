import type { ReadingAdvice } from "./dce-study-advice";
import { isContactLine } from "@/lib/affaires/dce-plan-stamp";
import { type buildTriage, propose, type Decision } from "@/lib/affaires/dce-triage";

export type Row = ReturnType<typeof buildTriage>["rows"][number];

export const decisions = ["review", "keep", "reference", "skip"] as const;
export const formats = {
  keep: "Retenues",
  review: "À vérifier",
  reference: "Pour information",
  skip: "Écartées",
};

export function counts(values: Decision[]) {
  const result = { keep: 0, review: 0, reference: 0, skip: 0 };
  for (const value of values) result[value]++;
  return result;
}

export function preserveLevelSign(value: string) {
  return value.replace(/(^|[\s_-])((?:rdc|r)?)-(?=\d)/gi, "$1$2−");
}

// Strip a drawing code only if a descriptive title follows it. Never change the download name.
export function fileTitle(path: string) {
  const split = path.lastIndexOf("/");
  const name = path.slice(split + 1);
  const folder = path.slice(0, split < 0 ? 0 : split);
  const suffix =
    name.match(/(?:[_ -](?:rev(?:ision)?|ind(?:ice)?|[pc])[-_ ]?[a-z0-9]{1,4})?\.[a-z0-9]{1,8}$/i)?.[0] ?? "";
  const stem = name.slice(0, name.length - suffix.length) || name;
  const stripCode = (prefix: string) => /(?:^|[-_])(?:niveau|level|zone|ss)[-_]/i.test(prefix) ? prefix : "";
  const description = stem
    .replace(/^(?:[a-z0-9]{1,10}[-_]){3,}\d{3,7}[-_ ]+(?:[pc]\d{1,3}[-_ ])?/i, stripCode)
    .replace(/^(?:[a-z]{2,6}[-_]){1,3}\d{2,6}[-_ ]+/i, stripCode);
  const text = preserveLevelSign(description)
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const readable = /\p{L}{3}/u.test(text) ? text : stem;
  const title = readable
    .replace(/\bfire safety layout\b/gi, "Plan de sécurité incendie")
    .replace(/\bfire strategy\b/gi, "Stratégie incendie")
    .replace(/\bdesign changes\b/gi, "Modifications de conception")
    .replace(/\bdeviations\b/gi, "Dérogations")
    .replace(/\b(?:ventilation )?ductwork calculation reports?\b/gi, "Notes de calcul des gaines")
    .replace(/\blevel\s*(\d+)\b/gi, "Niveau $1")
    .replace(/\bsheet (\d+) of (\d+)\b/gi, "Feuille $1 sur $2");
  return { name, folder, title, stem, suffix: stem === name ? "" : suffix };
}

export function searchText(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function headingLabel(row: Row) {
  const h = row.heading;
  if (!h) return "";
  return [h.source, h.page && "p. " + h.page, h.sheet, h.number && "N° " + h.number,
    h.revision && "Indice " + h.revision, h.issueDate?.split("-").reverse().join("/"), h.phase,
    h.discipline, h.building && "Bâtiment " + h.building,
    h.level && "Niveau " + h.level, h.conflict && "Lot à confirmer"].filter(Boolean).join(" · ");
}

export function presentRow(row: Row, lots: string[]) {
  const [decision, reason, group] = propose(row, lots);
  const file = fileTitle(row.file.path);
  const sheets = row.study?.kind === "excel" ? row.study.tables.map(t => t.name).join(" ") : "";
  const selectedSheets = decision === "keep" ? row.priceSheets.filter(t => lots.includes(t.lot)) : [];
  const heading = row.heading?.title && isContactLine(row.heading.title)
    ? { ...row.heading, title: undefined } : row.heading;
  const title = heading?.title ?? file.title;
  return { ...row, ...file, heading, title, decision, reason, group, selectedSheets,
    search: searchText([title, file.title, row.file.path, headingLabel(row), sheets,
      ...row.priceSheets.map(t => t.name)].join(" ")) };
}
export type PresentedRow = ReturnType<typeof presentRow> & { advice?: ReadingAdvice; retainedBy?: number };

// Match the original base name, including any revision, across the full deposit.
export function matchingPdf<T extends { name: string }>(drawing: string, inventory: T[]) {
  if (!/\.dwg$/i.test(drawing)) return;
  const expected = drawing.normalize("NFC").toLowerCase().slice(0, -4) + ".pdf";
  const matches = inventory.filter((item) => item.name.normalize("NFC").toLowerCase() === expected);
  return matches.length === 1 ? matches[0] : undefined;
}
