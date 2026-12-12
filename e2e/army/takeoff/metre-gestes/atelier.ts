import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

// Same 1 000 × 700 pt fictional plumbing sheet throughout. No customer PDF or external service.
export const sheet = { width: 1000, height: 700 };

export async function atelierPdf() {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date(0));
  pdf.setModificationDate(new Date(0));
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.16, 0.2, 0.25),
    muted = rgb(0.51, 0.55, 0.57),
    water = rgb(0.03, 0.38, 0.66),
    hot = rgb(0.76, 0.25, 0.13);
  for (let i = 1; i <= 9; i++) {
    const p = pdf.addPage([sheet.width, sheet.height]);
    function line(x: number, y: number, a: number, b: number, w = 1, color = muted) {
      p.drawLine({ start: { x, y: 700 - y }, end: { x: a, y: 700 - b }, thickness: w, color });
    }
    function box(x: number, y: number, w: number, h: number, t = 1, color = muted) {
      p.drawRectangle({ x, y: 700 - y - h, width: w, height: h, borderWidth: t, borderColor: color });
    }
    function txt(s: string, x: number, y: number, size = 11, heavy = false, color = ink) {
      p.drawText(s, { x, y: 700 - y, size, font: heavy ? bold : font, color });
    }
    box(24, 22, 952, 658);
    txt("ATELIER DU PARC   /   PROJET FICTIF", 46, 55, 14, true);
    txt("PLOMBERIE    •    DISTRIBUTION EF / ECS", 46, 77, 11);
    txt("NIVEAU 0" + (i - 1) + "     /     FEUILLE 0" + i, 746, 60, 14, true);
    for (const [x, y, w, h] of [
      [85, 145, 820, 400],
      [89, 149, 812, 392],
      [300, 145, 4, 270],
      [574, 145, 4, 130],
      [574, 337, 4, 208],
      [745, 145, 4, 230],
      [85, 424, 155, 4],
      [296, 425, 190, 4],
      [742, 374, 162, 4],
    ])
      box(x, y, w, h, 1.3, ink);
    for (let n = 0; n < 10; n++) {
      line(104, 450 + n * 8, 212, 450 + n * 8);
      line(132 + n * 11, 145, 132 + n * 11, 149);
    }
    for (const [k, x, y] of [
      ["ESCALIER", 130, 440],
      ["ATELIER", 142, 190],
      ["LOCAL TECHNIQUE", 364, 191],
      ["CIRCULATION", 613, 194],
      ["SANITAIRES", 785, 191],
      ["RÉSERVE", 766, 486],
    ] as const)
      txt(k, x, y, 12, true, muted);
    for (const x of [348, 414, 480]) {
      p.drawCircle({ x, y: 453, size: 22, borderWidth: 1, borderColor: ink });
      box(x - 22, 279, 44, 10);
      line(x, 269, x, 334, 2, water);
      line(x + 6, 269, x + 6, 348, 2, hot);
    }
    for (const x of [797, 854]) {
      box(x - 18, 213, 36, 47, 1.5);
      p.drawCircle({ x, y: 463, size: 12, borderWidth: 1, borderColor: muted });
      line(x, 260, x, 310, 2, water);
    }
    for (const [dy, c] of [
      [0, water],
      [14, hot],
    ] as const) {
      line(140, 334 + dy, 655 + dy, 334 + dy, 2.4, c);
      line(655 + dy, 334 + dy, 655 + dy, 470, 2.4, c);
      line(655 + dy, 470, 805, 470, 2.4, c);
      line(190, 334 + dy, 190, 228 + dy, 2.4, c);
      for (const x of [235, 524]) {
        line(x - 6, 328 + dy, x + 6, 340 + dy, 1.4, c);
        line(x + 6, 328 + dy, x - 6, 340 + dy, 1.4, c);
        line(x - 6, 328 + dy, x - 6, 340 + dy, 1.4, c);
        line(x + 6, 328 + dy, x + 6, 340 + dy, 1.4, c);
      }
    }
    line(655, 334, 655, 310, 2.4, water);
    line(655, 310, 854, 310, 2.4, water);
    txt("EF   DN 32", 535, 320, 11, true, water);
    txt("ECS   DN 25", 535, 370, 11, true, hot);
    for (const [a, b, y, n] of [
      [85, 302, 119, "3,20"],
      [302, 576, 119, "4,00"],
      [576, 905, 119, "4,85"],
      [85, 905, 580, "12,05"],
    ] as const) {
      line(a, y, b, y, 0.65);
      line(a, y - 7, a, y + 7);
      line(b, y - 7, b, y + 7);
      txt(n, (a + b) / 2 - 12, y - 5);
    }
    line(24, 610, 976, 610);
    line(46, 638, 94, 638, 3, water);
    txt("Eau froide", 105, 642);
    line(46, 656, 94, 656, 3, hot);
    txt("Eau chaude sanitaire", 105, 660);
    txt("MAQUETTE DE TEST   /   AUCUNE VALEUR D'EXÉCUTION", 325, 650, 11, true, muted);
    line(740, 610, 740, 680);
    txt("PLB - 0" + i + "     /     IND. A", 770, 647, 16, true);
  }
  return Buffer.from(await pdf.save());
}
