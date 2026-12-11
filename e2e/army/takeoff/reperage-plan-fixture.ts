import {
  PDFDocument,
  StandardFonts,
  rgb,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
} from "pdf-lib";

/** Same fictional core on A3 sheets. Upper floor ink is shifted right 30 pt and up 20 pt on paper. */
export async function levelPdf(upper: boolean, denominator = 50) {
  const doc = await PDFDocument.create(),
    font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([1190.55, 841.89]);
  const dx = upper ? 30 : 0,
    dy = upper ? 20 : 0;
  const ratio = 50 / denominator;
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(ratio, 0, 0, ratio, 0, (1 - ratio) * page.getHeight()),
  );
  for (let i = 0; i < 28; i++) {
    const x = 160 + 31 * (i % 4) + dx,
      y = 180 + 11 * i + dy;
    page.drawLine({
      start: { x, y },
      end: { x: x + 65 + 15 * (i % 6), y },
      color: rgb(0.52, 0.52, 0.52),
      thickness: 0.7,
    });
  }
  for (const [i, name] of ["Atelier", "Local commun", "Hall central", "Escalier"].entries())
    page.drawText(name, { font, x: 188 + 16 * i + dx, y: 205 + 38 * i + dy, size: 8 });
  for (const [i, name] of ["EP.2 PVC DN 80", "EV.3 Ø100"].entries()) {
    const x = 420 + i * 160 + dx + (upper && i === 0 ? 45 : 0),
      y = 450 + i * 40 + dy;
    const color = i === 0 ? rgb(0.8, 0, 0.65) : rgb(0, 0, 0);
    for (const [a, b] of [
      [15, 15],
      [6, 1],
      [1, 6],
    ]) {
      page.drawLine({
        start: { x, y },
        end: { x: x + a, y: y + b },
        color,
        thickness: 0.6,
      });
    }
    page.drawText(name, { font, x: x + 18, y: y + 15, size: 7 });
  }
  page.pushOperators(popGraphicsState());
  page.drawText(upper ? "Niveau R+2" : "Niveau R+1", { font, x: 900, y: 95, size: 12 });
  page.drawText("Echelle 1/" + denominator, { font, x: 900, y: 75, size: 10 });
  page.drawText("Format A3", { font, x: 900, y: 60, size: 10 });
  return Buffer.from(await doc.save());
}
