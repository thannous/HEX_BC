import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import type { IntakePlanRevisionProof } from "./intake";
import { A3_TITLE_BLOCK, at, type FictionalSheet, fictionalSheetPdf, labelledTitleBlock } from "./intake-plan-fixtures.test-utils";
import { intakePlanRevisionHistory } from "./intake-plan-revisions";
import { readIntakePlanIdentity } from "./intake-plan-revisions-server";

// TI-783: the real reading of a deposited sheet (child process, pdfjs) on fictional « Les Tilleuls » sheets, then the
// notice shown on the last deposit. A false notice is worse than none: what is not one labelled block reads nothing.
const SPAWN = { timeout: 60_000 } as const;
const D1 = "2026-09-12T09:00:00Z", D2 = "2026-11-03T09:00:00Z";
const { left, top } = A3_TITLE_BLOCK;
const MM = 72 / 25.4;

async function deposit(file: string, sheet: FictionalSheet) {
  const bytes = await fictionalSheetPdf(sheet);
  return { file, bytes, proof: await readIntakePlanIdentity(new File([new Uint8Array(bytes)], file, { type: "application/pdf" }), 30_000) };
}
type Deposit = Awaited<ReturnType<typeof deposit>>;
const identity = (proof: IntakePlanRevisionProof | null | undefined) =>
  proof ? `${proof.source} ${proof.identity.number}/${proof.identity.revision ?? "-"}` : String(proof);
function notice(...deposits: Deposit[]) {
  const documents = deposits.map(({ file, bytes, proof }, index) => ({
    id: `doc-${index}`, created_at: new Date(Date.UTC(2026, 11, 1, 9, index)).toISOString(), file_name: file,
    document_kind: "plans" as const, upload_status: "uploaded" as const, storage_path: `fiction/${file}`, deletion_token: null,
    drive_file_id: null, content_sha256: createHash("sha256").update(bytes).digest("hex"),
    extracted_metadata: proof ? { planRevisionProof: proof } : {},
  }));
  const shown = intakePlanRevisionHistory(documents).notices.get(documents.at(-1)!.id);
  return shown ? `${shown.kind} ${shown.previousRevision}→${shown.currentRevision}` : "aucun";
}
// The real PLB-200 at index C, its title block where the corner of an A3 reads it.
const realPlan200 = () => deposit("Tilleuls colonnes.pdf", { date: D1, lines: at(960, 690, [["N° plan : PLB-200", 0, 0, 8], ["Indice : C", 0, 12, 8]]) });

describe("title block beyond the corner of an A3 or larger sheet at deposit", () => {
  it("reads a classic labelled title block beyond the 20 % corner, and tells a new index", SPAWN, async () => {
    const first = await deposit("Tilleuls plomberie RDC.pdf", { date: D1, lines: labelledTitleBlock("PLB-101", "A") });
    const second = await deposit("Tilleuls plomberie RDC v2.pdf", { date: D2, lines: labelledTitleBlock("PLB-101", "B") });
    // Stored in portrait with /Rotate 90, displayed in landscape: the same block in the lower right.
    const turned = await deposit("Tilleuls plomberie RDC tourné.pdf", { date: D2, rotated: true, lines: labelledTitleBlock("PLB-101", "B") });
    expect([first, second, turned].map(({ proof }) => identity(proof))).toEqual(["title_block plb-101/A", "title_block plb-101/B", "title_block plb-101/B"]);
    expect(notice(first, second)).toBe("new_revision A→B");
  });

  it("keeps out a level the block left out, even when the page holds no other", SPAWN, async () => {
    const sheet = await deposit("Tilleuls plomberie R+8.pdf", { date: D2, lines: [["Niveau : R+1", 640, 600],
      ...at(left, 620, [["N° plan : PLB-101", 0, 0], ["Indice : B", 0, 20]])] });
    expect(sheet.proof).toMatchObject({ source: "title_block", identity: { number: "plb-101", revision: "B", level: null } });
  });

  it("reads nothing from a number labelled 60 mm to the left of the title block", SPAWN, async () => {
    const sheet = await deposit("Tilleuls plomberie R+1.pdf", { date: D2, lines: [
      ...at(left, top, [["Repère : PLB-823", 0, 0, 11], ["Indice : B", 0, 20]]),
      ["Nota : réseaux repris du fond", left - 60 * MM, top - 12, 9], ["N° plan : PLB-200", left - 60 * MM, top, 9]] });
    expect(identity(sheet.proof)).toBe("null");
    expect(notice(await realPlan200(), sheet)).toBe("aucun");
  });

  it("reads nothing from a plan cited in a note, even in the title block's column", SPAWN, async () => {
    const sheet = await deposit("Tilleuls plomberie R+2.pdf", { date: D2, lines: at(left, top, [
      ["Repère : PLB-824", 0, 0, 11], ["Nota : colonnes montantes au", 0, 20, 9], ["plan n° PLB-200", 0, 32, 9], ["Indice : B", 0, 50]]) });
    expect(identity(sheet.proof)).toBe("null");
    expect(notice(await realPlan200(), sheet)).toBe("aucun");
  });

  it("reads nothing from a « Fond de plan » box beside a title block that does not label its number", SPAWN, async () => {
    const architect = await deposit("Archi R+1.pdf", { date: D1, lines: at(left, top, [["N° plan : ARC-EXE-R1-001", 0, 0], ["Indice : C", 0, 20]]) });
    const sheet = await deposit("Tilleuls plomberie R+3.pdf", { date: D2, lines: at(left, top, [["Plan : P11-R1-01", 0, 0], ["Lot : 11 Plomberie", 0, 20],
      ["Fond de plan architecte", 0, 50, 8], ["N° plan : ARC-EXE-R1-001", 0, 62, 8], ["Indice : D", 0, 74, 8]]) });
    expect([identity(architect.proof), identity(sheet.proof)]).toEqual(["title_block arc-exe-r1-001/C", "null"]);
    expect(notice(architect, sheet)).toBe("aucun");
  });

  // Second review: blocks that pair the number of one block with the index of another (false notices in review).
  it("reads nothing from the number of a box under the block, whose index sits above it", SPAWN, async () => {
    const architect = await deposit("Archi R+1.pdf", { date: D1, lines: at(960, 690, [["N° plan : ARC-EXE-R1-001", 0, 0, 8], ["Indice : C", 0, 12, 8]]) });
    const sheet = await deposit("Tilleuls plomberie R+4.pdf", { date: D2, lines: at(left - 160, top, [["Plan : P11-R1-01", 0, 0, 9],
      ["Lot : 11 Plomberie", 0, 16, 9], ["Indice : D", 0, 32, 9], ["Plan support architecte", 0, 48, 9], ["N° plan : ARC-EXE-R1-001", 0, 64, 9]]) });
    expect(identity(sheet.proof)).toBe("null");
    expect(notice(architect, sheet)).toBe("aucun");
  });

  it("reads nothing from a « Plan de repérage » inset above a block that does not label its own number", SPAWN, async () => {
    const real000 = await deposit("Tilleuls masse.pdf", { date: D1, lines: at(960, 690, [["N° plan : PLB-000", 0, 0, 8], ["Indice : B", 0, 12, 8]]) });
    const sheet = await deposit("Tilleuls plomberie R+5.pdf", { date: D2, lines: [
      ...at(left - 150, 570, [["Plan de repérage", 0, 0, 7], ["N° plan : PLB-000", 0, 16, 7], ["Indice : A", 0, 32, 7]]),
      ...at(left - 160, 640, [["Plan : PLB-503", 0, 0, 9], ["Ind. D", 0, 16, 9]])] });
    expect(identity(sheet.proof)).toBe("null");
    expect(notice(real000, sheet)).toBe("aucun");
  });

  it("never takes the next line's cell for an empty « Indice : » cell", SPAWN, async () => {
    const first = await deposit("Tilleuls plomberie R+6.pdf", { date: D1, lines: at(960, 690, [["N° plan : PLB-523", 0, 0, 8], ["Indice : B", 0, 12, 8]]) });
    const sheet = await deposit("Tilleuls plomberie R+6 v2.pdf", { date: D2, lines: at(left - 160, 600, [["N° plan : PLB-523", 0, 0, 9],
      ["Indice :", 0, 16, 9], ["A3", 0, 32, 9]]) });
    expect(identity(sheet.proof)).toBe("null");
    expect(notice(first, sheet)).toBe("aucun");
  });

  it("never takes a cell of another column for an empty « Indice : » cell, past PDF.js's blank filler (TI-787)", SPAWN, async () => {
    const first = await deposit("Tilleuls plomberie RDC.pdf", { date: D1, lines: at(810, 600, [["N° plan : PLB-101", 0, 20], ["Indice : A", 0, 40],
      ["A3", 310, 40]]) });
    const sheet = await deposit("Tilleuls plomberie RDC export.pdf", { date: D2, lines: at(810, 600, [["N° plan : PLB-101", 0, 20], ["Indice :", 0, 40],
      ["A3", 310, 40]]) });
    expect(identity(first.proof)).toBe("title_block plb-101/A");
    expect(identity(sheet.proof)).toBe("null");
    expect(notice(first, sheet)).toBe("aucun");
  });

  it("keeps the corner's reading: the larger region never completes or replaces it", SPAWN, async () => {
    const sheet = await deposit("Tilleuls plomberie R+7.pdf", { date: D2, lines: [["Niveau : R+3", 100, 100, 9],
      ...at(960, 660, [["Niveau : R+2", 0, 0, 8], ["N° plan : PLB-700", 0, 30, 8], ["Indice : A", 0, 42, 8]])] });
    expect(sheet.proof).toMatchObject({ source: "title_block", identity: { number: "plb-700", revision: "A", level: null } });
  });

  it("reads nothing from a note in the lower half of an A4 in landscape", SPAWN, async () => {
    const sheet = await deposit("Tilleuls détail A4 paysage.pdf", { format: "A4L", date: D2, lines: at(450, 350, [
      ["Réseau existant conservé :", 0, 0, 8], ["N° plan : PLB-200", 0, 16, 8], ["Indice : B", 0, 32, 8]]) });
    expect(identity(sheet.proof)).toBe("null");
    expect(notice(await realPlan200(), sheet)).toBe("aucun");
  });

  it("reads nothing from the body of an A4, beyond half of its width", SPAWN, async () => {
    const sheet = await deposit("Tilleuls détail A4.pdf", { format: "A4", date: D2, lines: [
      ["Plan : P11-D-04", 400, 760, 8], ["Phase : EXE", 400, 772, 8],
      ["N° plan : PLB-200", 40, 700, 8], ["Indice : B", 40, 712, 8]] });
    expect(identity(sheet.proof)).toBe("null");
    expect(notice(await realPlan200(), sheet)).toBe("aucun");
  });
});
