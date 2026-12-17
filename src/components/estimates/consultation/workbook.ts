import { offerCents, type sellerDocument } from "@/lib/estimates/consultation/drafts";

const headers = ["Repère", "Famille", "Quantité", "Unité", "Caractéristiques", "Référence", "Prix unitaire HT", "Délai"];

export async function workbook(doc: NonNullable<ReturnType<typeof sellerDocument>>) {
  if (!doc.token) throw new Error("Créez une nouvelle version avant l’export Excel.");
  const xlsx = await import("xlsx");
  const book = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet([
    headers,
    ...doc.rows.map(r => [r.marker, r.family, r.quantity, r.unit, r.label, r.ref, "", ""]),
  ]);
  sheet["!cols"] = [12, 24, 12, 10, 55, 22, 18, 24].map(wch => ({ wch }));
  xlsx.utils.book_append_sheet(book, sheet, "Articles");
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([
    ["Demande", doc.token], ["Devise", doc.currency],
  ]), "Consultation");
  const bytes = xlsx.write(book, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

type Document = NonNullable<ReturnType<typeof sellerDocument>>;
export async function readReply(doc: Document, bytes: ArrayBuffer) {
  const xlsx = await import("xlsx");
  const { Sheets } = xlsx.read(bytes, { sheetRows: 5001, cellFormula: true, cellDates: true, cellNF: true });
  const sheet = Sheets.Articles;
  const meta = Sheets.Consultation;
  if (!doc.token || !sheet || !meta || meta.B1?.v !== doc.token || meta.B2?.v !== doc.currency)
    throw new Error("Vérifiez la version, le fournisseur et la devise du tableau.");
  if (headers.some((value, i) => sheet[xlsx.utils.encode_cell({ r: 0, c: i })]?.v !== value))
    throw new Error("Conservez les colonnes du tableau dans leur ordre initial.");
  const end = xlsx.utils.decode_range(sheet["!ref"] ?? "A1").e.r;
  if (sheet["!fullref"] || end > 4999) throw new Error("Tableau trop long.");
  const expected = new Map(doc.rows.map(r => [r.marker, r]));
  const prices = new Map<string, { price: string; delay: string; row: number }>();
  for (let i = 2; i <= end + 1; i++) {
    const cells = Array.from("ABCDEFGH", c => sheet[c + i]);
    if (cells.some(cell => cell?.f)) throw new Error("Collez les valeurs sans formules.");
    const [marker, family, quantity, unit, label, ref, raw, delay] = cells.map(cell => String(cell?.v ?? "").trim());
    if (!marker && !raw) continue;
    const row = expected.get(marker);
    if (!row || row.family !== family || row.unit !== unit || row.label !== label || row.ref !== ref ||
      String(row.quantity ?? "") !== quantity) throw new Error("Article modifié ou en double à la ligne " + i + ".");
    expected.delete(marker);
    if (!raw) continue;
    if (!["n", "s"].includes(cells[6].t) || String(cells[6].z).includes("%"))
      throw new Error("Type du prix invalide à la ligne " + i + ".");
    const price = raw.replace(".", ",");
    if (!/^\d+(,\d{1,2})?$/.test(price) || !offerCents(price)) throw new Error("Prix à vérifier à la ligne " + i + ".");
    prices.set(marker, { price, delay, row: i });
  }
  if (!prices.size) throw new Error("Aucun prix renseigné.");
  return prices;
}
