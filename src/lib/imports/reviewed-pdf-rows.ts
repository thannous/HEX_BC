import { resolveReviewedPdfOrder, type ReviewedDpgfZone, type ReviewedPdfSelection } from "./pdf-zone-contract";
import { buildApprovedTabularPdfRows, type TabularPdfDetectedTable } from "./tabular-pdf";

export function buildReviewedPdfRows(input: {
  selection: ReviewedPdfSelection;
  fileName: string;
  sourceDocumentId: string | null;
  pageCount: number;
  nativeTables: TabularPdfDetectedTable[];
}) {
  const { selection, fileName, sourceDocumentId, nativeTables, pageCount } = input;
  const nativeKeys = new Set(nativeTables.map(table => `${table.source_page}:${table.table_index}`));
  const approved = new Set(selection.approvedTables.map(table => `${table.sourcePage}:${table.tableIndex}`));
  for (const key of approved) {
    if (!nativeKeys.has(key)) throw new Error("Un tableau retenu est absent du PDF actuel.");
  }
  const lastTableByPage = new Map<number, number>();
  for (const table of nativeTables) {
    lastTableByPage.set(table.source_page, Math.max(table.table_index, lastTableByPage.get(table.source_page) ?? -1));
  }

  const order = resolveReviewedPdfOrder(selection);
  if (!order.ok) throw new Error(order.error);
  const tables = nativeTables.map(table => {
    const approvedIndexes = order.nativeIndexesByPage.get(table.source_page) ?? [];
    const index = approvedIndexes.indexOf(table.table_index);
    return { table, position: 2 * (index < 0 ? approvedIndexes.length : index) + 1 };
  });
  const byTable = new Map<string, ReviewedDpgfZone>();
  const seenRectangles = new Set<string>();
  for (const { zone, slot } of order.zones) {
    if (zone.page > pageCount) throw new Error("La page de la zone est absente du PDF actuel.");
    const rectangle = [zone.page, zone.box.x, zone.box.y, zone.box.width, zone.box.height].join(":");
    if (seenRectangles.has(rectangle)) throw new Error("La même zone du PDF a été retenue deux fois.");
    seenRectangles.add(rectangle);
    const index = (lastTableByPage.get(zone.page) ?? -1) + 1;
    lastTableByPage.set(zone.page, index);
    const key = `${zone.page}:${index}`;
    byTable.set(key, zone);
    approved.add(key);
    tables.push({ position: 2 * slot, table: {
      source_page: zone.page, table_index: index, title: null, headers: zone.headers,
      rows: zone.rows.map((cells, row_index) => ({ cells, row_index })),
    } });
  }
  // Sorting chooses the emission order only. Table indexes continue to identify their source.
  tables.sort((a, b) => a.table.source_page - b.table.source_page || a.position - b.position ||
    a.table.table_index - b.table.table_index);
  return buildApprovedTabularPdfRows({
    body: { sourceFileName: fileName, sourceDocumentId, tables: tables.map(({ table }) => table) },
    approvedTables: approved,
    reviewedRegions: { byTable, sourceSha256: selection.sourceSha256 },
  });
}
