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
  page.pushOperators(popGraphicsState());
  page.drawText(upper ? "Niveau R+2" : "Niveau R+1", { font, x: 900, y: 95, size: 12 });
  page.drawText("Echelle 1/" + denominator, { font, x: 900, y: 75, size: 10 });
  page.drawText("Format A3", { font, x: 900, y: 60, size: 10 });
  return Buffer.from(await doc.save());
}
