import ExcelJS, { type Worksheet } from "exceljs";
import { buildingLabel, type VerticalExport, type ExportTitle } from "./export-model";

const columns = [
  ["Gaine", 15],
  ["Verticale", 20],
  ["Nature", 13],
  ["Matériau", 20],
  ["DN", 15],
  ["Niveau bas", 20],
  ["Niveau haut", 20],
  ["Dalles traversées", 19],
  ["Hauteur (m)", 16],
  ["Longueur (m)", 16],
  ["Complément (m)", 18],
  ["Motif du complément", 34],
  ["Note", 34],
  ["Niveaux repérés", 36],
  ["Dévoiements observés", 25],
  ["État du tronçon", 32],
] as const;

function styleSheet(sheet: Worksheet) {
  sheet.getRow(1).eachCell((cell) => {
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF25475A" } };
  });
  sheet.getRow(1).height = 23;
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: sheet.rowCount, column: sheet.columnCount } };
}

export async function makeVerticalWorkbook(model: VerticalExport, title: ExportTitle) {
  const book = new ExcelJS.Workbook();
  book.title = [title.project, buildingLabel(title.building), title.date].join(" · ");
  const rows = model.verticals.flatMap((v) =>
    (v.runs.length ? v.runs : [null]).map((r) => ({
      name: v.name,
      shaft: v.shaft ?? Infinity,
      values: [
        v.group,
        v.name,
        v.nature,
        r?.material,
        r?.diameter,
        r?.bottom,
        r?.top,
        r?.slabs,
        r?.height,
        r?.length,
        r?.extra,
        r?.extraNote,
        v.note,
        v.marked
          .map((l) => {
            const mark = v.marks.get(l.id)!;
            return l.level + (mark.replace ? " (à replacer)" : mark.review ? " (à revoir)" : "");
          })
          .join(", "),
        model.denominator && r?.crossed.length ? r.offsets.length : null,
        r ? r.issue || "Renseigné" : "Sans tronçon",
      ],
    })),
  );
  const byName = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    a.name.localeCompare(b.name, "fr", { numeric: true });
  const views: [string, typeof byName][] = [
    ["Par verticale", byName],
    ["Par gaine", (a, b) => a.shaft - b.shaft || byName(a, b)],
  ];
  for (const [name, sort] of views) {
    const sheet = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    sheet.columns = columns.map(([header, width]) => ({ header, width }));
    for (const { values } of [...rows].sort(sort)) sheet.addRow(values);
    styleSheet(sheet);
    for (const column of [8, 15]) sheet.getColumn(column).numFmt = "[$-040C]0";
    sheet.getColumn(9).numFmt = "[$-040C]0.00#";
    for (const column of [10, 11]) sheet.getColumn(column).numFmt = "[$-040C]0.00";
    for (const column of [6, 7, 12, 13, 14, 16])
      sheet.getColumn(column).alignment = { wrapText: true, vertical: "middle" };
  }
  const levels = book.addWorksheet("Par niveau", { views: [{ state: "frozen", ySplit: 1 }] });
  levels.columns = [
    ["Niveau", 24],
    ["Verticale", 20],
    ["Gaine", 15],
    ["Nature", 13],
    ["Matériau", 24],
    ["DN", 20],
    ["État au niveau", 22],
  ].map(([header, width]) => ({ header: String(header), width: Number(width) }));
  for (const sheet of model.sheets) {
    for (const row of sheet.rows)
      levels.addRow([sheet.level.level, row.name, row.group, row.nature, row.material, row.diameter, row.state]);
  }
  styleSheet(levels);
  return new Uint8Array(await book.xlsx.writeBuffer());
}
