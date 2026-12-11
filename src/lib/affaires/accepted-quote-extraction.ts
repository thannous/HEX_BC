import { dpgfColumnRole, isDpgfHeading } from "@/lib/imports/dpgf-column-role";
import { parseWorkbookMatrixWithTimeout } from "@/lib/imports/parser";
import { extractTabularPdfTablesFromFile } from "@/lib/imports/tabular-pdf-extraction";
import { MAX_QUOTE_LINES, type QuoteInput } from "./accepted-quote";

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
  };
}

export async function extractQuote(file: File) {
  const rows: QuoteInput[] = [];
  let ignored = 0;
  let scope = "Tableaux du PDF";
  function add(columns: ReturnType<typeof findColumns>, values: unknown[], source: string, uncertain = false) {
    const title = cell(values[columns.title]);
    const quantity = cell(values[columns.quantity]);
    const price = cell(values[columns.price]).replace(/\s*€$/, "");
    const unit = cell(values[columns.unit]);
    if ((!quantity && !price && !unit) || /^(?:sous[- ]?total|total|tva|net à payer)\b/i.test(title)) return;
    if (rows.length >= MAX_QUOTE_LINES) { ignored++; return; }
    rows.push({ title, unit, quantity, price: uncertain ? "" : price, source });
  }
  if (/\.pdf$/i.test(file.name)) {
    const tables = await extractTabularPdfTablesFromFile(file);
    for (const table of tables) {
      if (!isDpgfHeading(table.headers)) { ignored += table.rows.length; continue; }
      const columns = findColumns(table.headers);
      for (const row of table.rows) {
        add(columns, row.cells, `P. ${table.source_page} · tableau ${table.table_index + 1} · ligne ${row.row_index + 1}`, row.position_uncertain);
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
  return { rows, scope, ignored };
}
