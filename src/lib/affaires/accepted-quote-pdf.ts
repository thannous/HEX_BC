import { dpgfColumnRole, isDpgfHeading, type DpgfColumnRole } from "@/lib/imports/dpgf-column-role";
import { readHeadedRows, type CellBounds, type HeadedLine } from "@/lib/imports/tabular-pdf-headed-table";
import { parseQuoteLine, quoteAmount, quoteCents, type QuoteInput, type QuoteMention } from "./accepted-quote";
import { isQuoteSectionTitle, quoteNoteCode, quoteSourceStart, quoteTextNote, type QuoteNoteCode, type QuoteScopeNote, type QuoteSection } from "./accepted-quote-notes";

type PdfLine = { cells: string[]; bounds: CellBounds[] | null };
type Heading = {
  labels: string[];
  positions: CellBounds[];
  columns: Record<Exclude<DpgfColumnRole, "other">, number>;
  comment: number;
};
type Section = { start: number; end: number; heading: Heading | null };
type ReadRow = { row: QuoteInput; balanced: boolean; note?: QuoteNoteCode; attachedNote?: QuoteNoteCode };
const roles = ["description", "unit", "quantity", "unit-price", "total"] as const;
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const money = (text: string) => text.replace(/\s*(?:€|EUR)\s*$/iu, "").trim();
const numericQuantity = /^\d+(?:[.,]\d+)?$/u;
const zeroQuantity = /^0+(?:[.,]0+)?$/u;
const nonQuantity = /^(?:[-–—]|pm|p\.?m\.?|pour memoire)$/u;
const closing = /^(?:sous[- ]?tot(?:al|aux)|tot(?:al|aux)|montant ht|remise globale|t\.?v\.?a|net a payer|acompte|recapitulatif|conditions de (?:vente|reglement))(?:[^a-z]|$)/u;
const optional = /\b(?:options?|optionnel(?:le)?s?|variantes?|tranches?|alternatives?)\b/u;
const commitment = /\b(?:hors|sans(?! engagement\b)|sauf|exclu(?:s|e|es)?|exclusions?|non compris|compris|inclu(?:s|se|ses)|raccords?|isolation|gaines?|fourniture|pose)\b/u;
export const UNQUANTIFIED_QUOTE_NOTE = "Quantité absente ou nulle sur le PDF. Vérifiez si ce poste fait partie de la vente.";

export function unquantifiedPdfItem(quantity: string, title: string) {
  return zeroQuantity.test(quantity) || nonQuantity.test(fold(quantity)) || (!quantity && optional.test(fold(title)));
}

function readHeading({ cells, bounds }: PdfLine): Heading | null {
  if (!bounds || bounds.length !== cells.length ||
    bounds.some(([left, right], i) => right <= left || i > 0 && left < bounds[i - 1][1])) return null;
  const identified = cells.map(dpgfColumnRole);
  const [description, unit, quantity, price, total] = roles.map(role =>
    identified.indexOf(role) === identified.lastIndexOf(role) ? identified.indexOf(role) : -1);
  if (description < 0 || unit < description || quantity < description || price < description || total < price ||
    /ttc|achat|cout|debours/u.test(fold(cells[price]).replace(/[^a-z]/g, "")) ||
    /ttc/u.test(fold(cells[total]).replace(/[^a-z]/g, ""))) return null;
  return { labels: cells, positions: bounds, columns: { description, unit, quantity, "unit-price": price, total },
    comment: cells.findIndex(label => /^commentaires?$/u.test(fold(label))) };
}

function readRow(line: PdfLine, heading: Heading, source: string, joinedTitle?: string): ReadRow | null {
  const { cells, bounds } = line;
  if (!bounds || bounds.length !== cells.length || cells.length < 2) return null;
  const { positions, columns, comment } = heading;
  const slots = positions.map((): string[] => []);
  const midpoints = positions.slice(1).map(([left], i) => (left + positions[i][1]) / 2);
  const column = (x: number) => {
    const index = midpoints.findIndex(midpoint => x < midpoint);
    return index < 0 ? positions.length - 1 : index;
  };
  cells.forEach((value, i) => {
    const [left, right] = bounds[i];
    // Text starts at the left of the designation. Amounts may grow to the left of their right-aligned heading.
    const index = column((left + right) / 2);
    slots[index].push(value);
  });
  const value = (index: number) => slots[index]?.length === 1 ? slots[index][0] : "";
  const printedTitle = value(columns.description);
  const title = joinedTitle && (!printedTitle || joinedTitle.includes(printedTitle)) ? joinedTitle : printedTitle;
  const unitText = value(columns.unit);
  const quantityText = value(columns.quantity);
  const priceText = money(value(columns["unit-price"]));
  const totalText = money(value(columns.total));
  const unit = /[\p{L}%]/u.test(unitText) && !/€|\bEUR\b/iu.test(unitText) && unitText.length <= 24 ? unitText : "";
  const quantity = numericQuantity.test(quantityText.replace(/\s/g, "")) ? quantityText : "";
  const printedTotal = quoteCents(totalText);
  const printedPrice = quoteCents(priceText);
  if ((!unit || !quantity) && closing.test(fold(title))) return null;
  const unitNote = quoteNoteCode(unitText);
  const note = unitNote ?? quoteNoteCode(quantityText) ?? quoteNoteCode(priceText) ?? quoteTextNote(printedTitle);
  const hasLineAmount = (printedTotal ?? 0) > 0 || (Boolean(quantity) && !zeroQuantity.test(quantity) && (printedPrice ?? 0) > 0);
  if (note && printedTitle && !hasLineAmount) return {
    row: { title, unit, quantity, price: priceText, source }, balanced: false, note,
  };
  if (printedTotal === null && printedPrice === null && !(quantity && unit)) return null;
  if (!unit && !quantity && printedPrice === null) return null;
  if (!title || !/\p{L}/u.test(title)) return printedTotal && (unit || quantity) ? {
    row: { title: "", unit, quantity, price: "", source, reviewNote: "Libellé absent ou décalé. Rapprochez la ligne du PDF." },
    balanced: false,
  } : null;
  const offered = /^offert(?:e|s|es)?$/u.test(fold(value(comment) || priceText)) && printedTotal === 0;
  const price = offered && printedPrice === null ? "0" : printedPrice === null ? "" : priceText;
  const row: QuoteInput = { title, unit, quantity, price, source };
  // Arithmetic can identify a continuing table independently of whether it prints a unit.
  const parsed = parseQuoteLine({ ...row, unit: unit || "u" });
  if (note && hasLineAmount) return { attachedNote: note, balanced: Boolean(parsed && quoteAmount(parsed) === printedTotal),
    row: { ...row, unit: unitNote ? "" : unit, price: "", reviewNote: "Une mention de périmètre accompagne ce poste chiffré. Vérifiez son prix et sa portée sur le PDF." },
  };
  if (parsed && quoteAmount(parsed) === printedTotal) return {
    row: unit ? row : { ...row, reviewNote: "Unité absente ou illisible. Renseignez-la d’après le PDF." },
    balanced: true,
  };
  if (unquantifiedPdfItem(quantityText, title) || (printedTotal === 0 && !quantityText)) {
    const reviewNote = printedTotal === 0 ? UNQUANTIFIED_QUOTE_NOTE
      : UNQUANTIFIED_QUOTE_NOTE + " Montant absent ou incohérent, vérifiez le prix sur le PDF.";
    return { row: { ...row, price: printedTotal === 0 ? price : "", unquantified: true, reviewNote }, balanced: false };
  }
  return { row: { ...row, price: "", reviewNote: printedTotal === null
    ? "Montant de ligne illisible ou absent. Vérifiez le prix sur le PDF."
    : "Quantité et prix non rapprochés du total imprimé. Vérifiez la ligne sur le PDF." }, balanced: false };
}

function headingsOf(lines: PdfLine[]) {
  const headings: Section[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isDpgfHeading(line.cells)) {
      headings.push({ start: i, end: i + 1, heading: readHeading(line) });
      continue;
    }
    const next = lines[i + 1];
    if (!line.bounds || !next?.bounds || isDpgfHeading(next.cells)) continue;
    const labels = [...line.cells, ...next.cells];
    if (!isDpgfHeading(labels) || !labels.every(label =>
      dpgfColumnRole(label) !== "other" || /^commentaires?$/u.test(fold(label)))) continue;
    const cells = [...line.bounds, ...next.bounds].map((bounds, index) => ({ bounds, label: labels[index] }))
      .sort((a, b) => a.bounds[0] - b.bounds[0]);
    const heading = readHeading({ cells: cells.map(cell => cell.label), bounds: cells.map(cell => cell.bounds) });
    if (heading) {
      headings.push({ start: i, end: i + 2, heading });
      i++;
    }
  }
  return headings;
}

function joinedTitles(lines: PdfLine[], heading: Heading) {
  const titles = new Map<number, { title: string; from: number; to: number }>();
  const positioned: HeadedLine[] = [];
  for (const { cells, bounds } of lines) {
    if (cells.length && (!bounds || cells.length !== bounds.length)) return titles;
    positioned.push(bounds && cells.length ? { cells, bounds } : null);
  }
  readHeadedRows(heading.labels, heading.positions, positioned, (from, to, cells) => {
    const title = cells[heading.columns.description];
    if (title) for (let index = from; index <= to; index++) titles.set(index, { title, from, to });
  });
  return titles;
}

function collectMentions(body: PdfLine[], found: (ReadRow & { index: number; span?: { from: number; to: number } })[],
  heading: Heading, top: number, page: string, mentions: QuoteMention[], notes: QuoteScopeNote[], section?: QuoteSection) {
  const positions = new Map(found.map(item => [item.index, item]));
  const joined = new Map<number, QuoteInput>();
  for (const { span, row } of found) {
    if (span) for (let i = span.from; i <= span.to; i++) joined.set(i, row);
  }
  const left = heading.positions[heading.columns.description][0];
  const right = heading.positions[heading.columns.description + 1][0];
  const owners = new Map<QuoteMention, QuoteInput>();
  const noteOwners = new Map<QuoteScopeNote, QuoteInput>();
  let last: { row: QuoteInput; start: number } | undefined;
  for (const [i, line] of body.entries()) {
    const source = `${page} · ligne ${top + i + 1}`;
    const current = positions.get(i);
    if (current) {
      const [from, to] = heading.positions[heading.comment] ?? [NaN, NaN];
      const comment = line.cells.filter((_, n) => {
        const bounds = line.bounds?.[n];
        return bounds && Math.abs(bounds[0] - from) <= Math.max(4, (to - from) / 2);
      }).join(" ").trim();
      if (current.note) {
        const text = comment && quoteNoteCode(comment) !== current.note
          ? `${current.row.title} · ${comment}` : current.row.title;
        notes.push({ code: current.note, source: current.row.source, text, section });
        last = undefined;
        continue;
      }
      last = { row: current.row, start: i };
      if (current.attachedNote) {
        const note = { code: current.attachedNote, source, text: current.row.title, section };
        notes.push(note);
        noteOwners.set(note, current.row);
      }
      if (current.row.unquantified) mentions.push({ source, text: current.row.title, attachedTo: current.row.source, option: true });
      if (comment && /\p{L}/u.test(comment) && !/^offert(?:e|s|es)?$/u.test(fold(comment))) {
        const commentSource = source + " · commentaire";
        const code = quoteNoteCode(comment) ?? quoteTextNote(comment);
        if (code) {
          const note = { source: commentSource, text: comment, code, section };
          notes.push(note);
          noteOwners.set(note, current.row);
        }
        else mentions.push({ source: commentSource, text: comment });
      }
      continue;
    }
    const text = line.cells.join(" ").trim();
    if (closing.test(fold(text))) { last = undefined; section = undefined; continue; }
    if (!text || !/\p{L}/u.test(text)) { last = undefined; continue; }
    const qualifiers = line.cells.slice(1);
    if (line.bounds?.[0] && line.bounds[0][0] < right && isQuoteSectionTitle(line.cells[0]) &&
      qualifiers.every(value => /^(?:[-–—]|(?:ent|ss\d+|r[+−-]\d+)(?:\/(?:ent|ss\d+|r[+−-]\d+))*)$/iu.test(value))) {
      section = { title: text, source };
      last = undefined;
      continue;
    }
    const code = quoteTextNote(text);
    if (code) {
      notes.push({ source, text, code, section });
      last = undefined;
      continue;
    }
    const existing = joined.get(i);
    const mention: QuoteMention = { source, text };
    if (optional.test(fold(text))) {
      // The generic reader may have appended an option. It is not part of the sale until resolved.
      if (existing?.title.includes(text)) existing.title = existing.title.replace(text, "").replace(/\s+/gu, " ").trim();
      last = undefined;
    } else if (existing?.title.includes(text)) {
      owners.set(mention, existing);
    } else if (last && last.row.title && !last.row.unquantified && line.cells.length === 1 && line.bounds?.length === 1 &&
      Math.abs(line.bounds[0][0] - left) <= 5 && line.bounds[0][1] < right &&
      /^(?:avec|hors|sans|en|y compris|dont|comprenant|sauf|non compris|incluant)\s+\p{Ll}/u.test(text) &&
      last.row.title.length + 1 + text.length <= 400) {
      last.row.title += " " + text;
      last.row.source = `${page} · lignes ${top + last.start + 1} à ${top + i + 1}`;
      owners.set(mention, last.row);
    } else {
      last = undefined;
    }
    mentions.push(mention);
  }
  for (const [mention, row] of owners) mention.attachedTo = row.source;
  for (const [note, row] of noteOwners) note.attachedTo = row.source;
  return section;
}

/** Reuse a previous heading on a continuation only when the printed columns and multiple line totals agree. */
export function readPositionedQuotePages(pages: PdfLine[][], mentions: QuoteMention[] = [], notes: QuoteScopeNote[] = []) {
  const result = new Map<number, QuoteInput[]>();
  let prior: Heading | null = null;
  let sectionTitle: QuoteSection | undefined;
  for (const [pageIndex, lines] of pages.entries()) {
    const headings = headingsOf(lines);
    if (headings.some(entry => !entry.heading)) {
      prior = null;
      sectionTitle = undefined;
      continue; // Let the generic reader handle a different price table or layout.
    }
    const sections: Section[] = [{ start: -1, end: 0, heading: prior }, ...headings];
    const rows: QuoteInput[] = [];
    for (const [sectionIndex, section] of sections.entries()) {
      const { heading, end: top } = section;
      if (!heading) continue;
      const bottom = sections[sectionIndex + 1]?.start ?? lines.length;
      const page = `P. ${pageIndex + 1}`;
      const body = lines.slice(top, bottom);
      const titles = joinedTitles(body, heading);
      const found = body.flatMap((line, index) => {
        const joined = titles.get(index);
        const read = readRow(line, heading, `${page} · ligne ${top + index + 1}`, joined?.title);
        if (!read) return [];
        if (joined && read.row.title === joined.title) {
          read.row.source = `${page} · lignes ${top + joined.from + 1} à ${top + joined.to + 1}`;
        }
        return [{ ...read, index, span: joined && read.row.title === joined.title ? joined : undefined }];
      });
      // A printed total only checks numbers. Reconcile text independently of the layout reader's whitespace votes.
      if (found.length) sectionTitle = collectMentions(body, found, heading, top, page, mentions, notes, sectionTitle);
      const priced = found.filter(line => !line.note);
      if (section.start < 0 && found.filter(line => line.balanced).length < 2) {
        const balanced = found.some(line => line.balanced);
        if (balanced) rows.push(...priced.map(({ row }) => ({
          ...row, price: "", unquantified: undefined,
          reviewNote: "Suite du tableau à confirmer. Vérifiez le prix sur cette page sans en-tête.",
        })));
        prior = null;
        continue;
      }
      if (section.start >= 0) prior = heading;
      rows.push(...priced.map(line => line.row));
    }
    if (rows.length) result.set(pageIndex + 1, rows);
  }
  // Conditions can also be printed after totals, on a separate page or in a table without a total column.
  const covered = new Set([...mentions, ...notes].map(item => quoteSourceStart(item.source)));
  for (const [pageIndex, lines] of pages.entries()) {
    for (const [i, line] of lines.entries()) {
      if (line.cells.length !== 1) continue;
      const text = line.cells[0].trim();
      const source = `P. ${pageIndex + 1} · ligne ${i + 1}`;
      if (covered.has(source)) continue;
      const code = quoteTextNote(text);
      if (code) notes.push({ source, text, code });
      else if (!isQuoteSectionTitle(text) && (commitment.test(fold(text)) || optional.test(fold(text)))) mentions.push({ source, text });
    }
  }
  return result;
}
