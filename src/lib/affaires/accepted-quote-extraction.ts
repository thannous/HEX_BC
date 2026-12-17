import { dpgfColumnRole, isDpgfHeading } from "@/lib/imports/dpgf-column-role";
import { parseWorkbookMatrixWithTimeout } from "@/lib/imports/parser";
import { detectTabularPdfTablesFromLayout, extractTabularPdfSource, positionedTabularPdfPages } from "@/lib/imports/tabular-pdf-extraction";
import { MAX_QUOTE_LINES, parseQuoteLine, quoteAmount, quoteCents, type QuoteInput, type QuoteMention } from "./accepted-quote";
import { readPositionedQuotePages, unquantifiedPdfItem, UNQUANTIFIED_QUOTE_NOTE } from "./accepted-quote-pdf";
import { readPrintedQuoteTotals, type PrintedQuoteTotals } from "./accepted-quote-totals";
import { isQuoteSectionTitle, quoteNoteCode, quoteTextNote, type QuoteScopeNote, type QuoteSection } from "./accepted-quote-notes";

export type UnimportedQuoteLine = { source: string; text: string; reason: string };

const cell = (value: unknown) => String(value ?? "").trim();
function findColumns(headers: string[]) {
  const roles = headers.map(dpgfColumnRole);
  function unique(role: ReturnType<typeof dpgfColumnRole>) {
    return roles.indexOf(role) === roles.lastIndexOf(role) ? roles.indexOf(role) : -1;
  }
  const price = unique("unit-price");
  return {
    title: unique("description"), unit: unique("unit"), quantity: unique("quantity"),
    price: price < 0 || /ttc|achat|cout|debours/i.test(headers[price].normalize("NFD").replace(/[^a-z]/gi, "")) ? -1 : price,
    total: unique("total"),
  };
}

export async function extractQuote(file: File) {
  const rows: QuoteInput[] = [];
  const mentions: QuoteMention[] = [];
  const unimported: UnimportedQuoteLine[] = [];
  const notes: QuoteScopeNote[] = [];
  let section: QuoteSection | undefined;
  let totals: PrintedQuoteTotals = {};
  let scope = "Tableaux du PDF";
  function keep(row: QuoteInput) {
    if (rows.length >= MAX_QUOTE_LINES) unimported.push({
      source: row.source, text: row.title, reason: "Limite de postes importables atteinte",
    });
    else rows.push(row);
  }
  function add(columns: ReturnType<typeof findColumns>, values: unknown[], source: string, pdf?: { uncertain: boolean }) {
    const title = cell(values[columns.title]);
    const quantity = cell(values[columns.quantity]);
    const price = cell(values[columns.price]).replace(/\s*€$/, "");
    const unit = cell(values[columns.unit]);
    const unitNote = quoteNoteCode(unit);
    const code = unitNote ?? quoteNoteCode(quantity) ?? quoteNoteCode(price) ?? quoteTextNote(title);
    const row = { title, unit, quantity, price, source };
    const printedTotal = pdf || code ? quoteCents(cell(values[columns.total]).replace(/\s*(?:€|EUR)$/iu, "")) : null;
    const priced = code ? parseQuoteLine({ ...row, unit: unit || "u" }) : null;
    const hasLineAmount = (printedTotal ?? 0) > 0 || Boolean(priced && priced.priceCents > 0);
    if (code && title) {
      notes.push({ code, text: title, source, section, attachedTo: hasLineAmount ? source : undefined });
      if (hasLineAmount) keep({ ...row, unit: unitNote ? "" : unit, price: "",
        reviewNote: "Une mention de périmètre accompagne ce poste chiffré. Vérifiez son prix et sa portée sur la pièce." });
      return;
    }
    if (!quantity && !price && !unit && isQuoteSectionTitle(title)) section = { title, source };
    if ((!quantity && !price && !unit) || (!unit && !quantity && /^(?:sous[- ]?total|total|tva|net à payer)\b/i.test(title))) return;
    if (pdf && title && unquantifiedPdfItem(quantity, title)) {
      mentions.push({ source, text: title, attachedTo: source, option: true });
      keep({ ...row, unquantified: true, reviewNote: UNQUANTIFIED_QUOTE_NOTE,
        ...(pdf.uncertain ? { quantity: "", unit: "", price: "" } : {}) });
      return;
    }
    if (pdf?.uncertain) {
      keep({ ...row, unit: "", quantity: "", price: "", reviewNote: "Colonnes à vérifier sur le PDF." });
      return;
    }
    if (pdf && columns.total >= 0) {
      const parsed = parseQuoteLine({ ...row, title: title || "Poste", unit: unit || "u" });
      if (printedTotal === null || !parsed || quoteAmount(parsed) !== printedTotal) {
        keep({ ...row, price: "", reviewNote: "Quantité et prix non rapprochés du total imprimé. Vérifiez la ligne sur le PDF." });
        return;
      }
    }
    keep(row);
  }
  if (/\.pdf$/i.test(file.name)) {
    const layout = await extractTabularPdfSource(file);
    const pages = typeof layout === "string" ? layout.split("\f").map(page => page.split("\n").map(text =>
      ({ cells: text.trim().split(/\s{2,}/u), bounds: null }))) : positionedTabularPdfPages(layout);
    totals = readPrintedQuoteTotals(pages);
    const positioned = readPositionedQuotePages(pages, mentions, notes);
    const tables = new Map<number, ReturnType<typeof detectTabularPdfTablesFromLayout>>();
    for (const table of detectTabularPdfTablesFromLayout(layout)) {
      const page = tables.get(table.source_page) ?? [];
      page.push(table);
      tables.set(table.source_page, page);
    }
    for (const page of [...new Set([...positioned.keys(), ...tables.keys()])].sort((a, b) => a - b)) {
      const confirmedPositions = positioned.get(page);
      if (confirmedPositions) {
        confirmedPositions.forEach(keep);
        continue;
      }
      for (const table of tables.get(page) ?? []) {
        section = undefined;
        if (!isDpgfHeading(table.headers)) {
          for (const row of table.rows) unimported.push({
            source: `P. ${page} · tableau ${table.table_index + 1} · ligne ${row.row_index + 1}`,
            text: row.cells.map(cell).filter(Boolean).join(" · "),
            reason: "Colonnes de chiffrage non reconnues",
          });
          continue;
        }
        const columns = findColumns(table.headers);
        for (const row of table.rows) {
          add(columns, row.cells, `P. ${page} · tableau ${table.table_index + 1} · ligne ${row.row_index + 1}`,
            { uncertain: Boolean(row.position_uncertain) || row.cells.length !== table.headers.length });
        }
      }
    }
  } else {
    const { sheetName, matrix, sheetFirstRow } = await parseWorkbookMatrixWithTimeout(await file.arrayBuffer());
    scope = `Feuille analysée · ${sheetName ?? "aucune"}`;
    let columns;
    for (const [index, values] of matrix.entries()) {
      const headers = values.map(value => cell(value).replace(/^poste$/i, "Désignation"));
      if (isDpgfHeading(headers)) columns = findColumns(headers);
      else if (columns) add(columns, values, `${sheetName} · ligne ${(sheetFirstRow ?? 1) + index}`);
    }
  }
  return { rows, scope, unimported, mentions, totals, notes };
}
