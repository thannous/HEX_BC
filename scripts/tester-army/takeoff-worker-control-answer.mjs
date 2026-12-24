// The automatic method counts each plan a second time, in a call of its own (src/lib/takeoff/automatic-control.ts).
export const isControlPrompt = (prompt) => prompt.startsWith("CONTRÔLE INDÉPENDANT DU MÉTRÉ.");

/** The second count of a controlled provider: every page checked, every item asked in the prompt at the figure first read. */
export async function agreeingControl(pdfBase64, prompt, quantityOf) {
  const { PDFDocument } = await import("pdf-lib");
  const pages = (await PDFDocument.load(Buffer.from(pdfBase64, "base64"))).getPageCount();
  const asked = JSON.parse(prompt.split("\n").find((line) => line.startsWith('[{"champ"')) ?? "[]");
  return Object.fromEntries([
    ...Array.from({ length: pages }, (_, index) => [`p${index + 1}`, { marks: [], issues: [] }]),
    ...asked.map((item, index) => [item.champ,
      { measure: { quantity: quantityOf(item, index), unit: item.unit }, evidence: "Recomptage fictif concordant" }]),
  ]);
}
