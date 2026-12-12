import { describe, it, expect, vi } from "vitest";
import { zipSync } from "fflate";
import { DCE_BYTES, PART_BYTES, dceManifest, usable } from "./dce";
import { inventory, zipSources, fromFile } from "./dce-input";
import { buildTriage, identify, propose } from "./dce-triage";
import { applyDce, transfer } from "./dce-client";

const hash = "a".repeat(64);
const sample = { path: "DCE/Lot 22 Plomberie/note.txt", size: 5, parts: [hash] };
const bytes = new TextEncoder().encode("essai");
describe("Dossier complet", () => {
  it("keeps dotted sub-lots selectable independently in folders and file names", () => {
    const files = ["Lot 01.01/notice.txt", "Lot 01.02/notice.txt", "Lot 01.03.txt"].map((path, i) => ({
      ...sample,
      path: "DCE/" + path,
      parts: [String(i).repeat(64)],
    }));
    const { lots, rows } = buildTriage(
      files,
      files.map((f) => identify(f.path)),
    );
    expect(lots.map((lot) => lot.name)).toEqual(["Lot 01.01", "Lot 01.02", "Lot 01.03"]);
    expect(rows.map((row) => propose(row, ["Lot 01.02"])[0])).toEqual(["reference", "keep", "reference"]);
  });

  it("accepts 2 GiB including oversized originals but no extra byte or conflicting part", () => {
    const large = {
      ...sample,
      size: DCE_BYTES,
      parts: [...Array(Math.floor(DCE_BYTES / PART_BYTES)).fill(hash), "b".repeat(64)],
    };
    expect(dceManifest.safeParse([large]).success).toBe(true);
    expect(usable(large)).toBe(false);
    expect(dceManifest.safeParse([{ ...large, size: DCE_BYTES + 1 }]).success).toBe(false);
    expect(
      dceManifest.safeParse([large, { ...sample, path: "other", parts: ["c".repeat(64)] }]).success,
    ).toBe(false);
    expect(dceManifest.safeParse([sample, { ...sample, path: "other", size: 6 }]).success).toBe(false);
    for (const path of ["../note", "a/../note", "/note", "C:\\a", "a//b", "a/./note", sample.path])
      expect(dceManifest.safeParse([sample, { ...sample, path }]).success).toBe(false);
  });

  it("streams a ZIP across fragment boundaries, checks CRC and rejects unsafe names", async () => {
    const source = await zipSources(
      new File(
        [new Uint8Array(zipSync({ "a/m.ifc": new Uint8Array(PART_BYTES + 10), "b/é.txt": bytes }))],
        "test.zip",
      ),
    );
    const files = await inventory(source, vi.fn());
    expect(files[0].parts).toHaveLength(2);
    expect(files[1].path).toBe("test.zip/b/é.txt");
    await expect(inventory([{ ...source[1], crc: 1 }], vi.fn())).rejects.toThrow();
    await expect(inventory([{ ...source[1], path: "test.zip/../note" }], vi.fn())).rejects.toThrow();
    await expect(inventory([{ ...source[0], size: 1 }], vi.fn())).rejects.toThrow();
  });

  it("detects numbered lots even with English labels, preserves duplicate trade context and warnings", () => {
    const files = [
      sample,
      { ...sample, path: "Annexe/Lot 34_Piping/notice.txt" },
      { ...sample, path: "Annexe/intervalle.txt", parts: ["b".repeat(64)] },
    ];
    const { lots, rows } = buildTriage(files, [
      identify(sample.path),
      identify(files[1].path),
      identify(files[2].path, "Fourreaux à la charge du lot 22"),
    ]);
    expect(lots.map((l) => l.name)).toEqual(["Lot 22 · Plomberie", "Lot 34 · Tuyauterie"]);
    expect(propose(rows[1], [lots[1].name])[0]).toBe("review");
    expect(propose(rows[2], [lots[1].name])[0]).toBe("review");
    expect(identify("sans nom.pdf", "Water services").found).toContain("Plomberie");
    expect(identify("sans nom.pdf", "").reading).toBe("empty");
  });

  it("keeps the first explicit source after a later trade refinement and preserves numeric ordering", () => {
    const paths = [
      "Plans/Tuyauterie.pdf", "Lot 10/notice.pdf", "Lot 2 Tuyauterie/notice.pdf",
      "Combles/Lot 10 Tuyauterie/CCTP.pdf", "Annexes/Ventilation.pdf", "Pièces/CCTP ventilation.pdf",
    ];
    const files = paths.map((path, i) => ({ ...sample, path, parts: [String(i).repeat(64)] }));
    const { lots, rows } = buildTriage(files, paths.map(path => identify(path)));
    expect(rows[0].lots).toEqual(["Lot 10 · Tuyauterie", "Lot 2 · Tuyauterie"]);
    expect(lots).toEqual([
      { name: "Lot 2 · Tuyauterie", count: 2, source: paths[2], suggested: true, reason: "Lot numéroté" },
      { name: "Lot 10 · Tuyauterie", count: 3, source: paths[1], suggested: true, reason: "Lot numéroté" },
      { name: "Ventilation", count: 2, source: paths[5], suggested: false, reason: "Pièce écrite" },
    ]);
  });

  it("skips already received fragments and resumes only outstanding copies", async () => {
    const source = fromFile(new File([bytes], "note.txt"));
    const [file] = await inventory([source], vi.fn());
    const seen: object[] = [];
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const cmd = JSON.parse(String((init?.body as FormData).get("command")));
      seen.push(cmd);
      return Response.json({ ok: true, data: { id: hash, sent: file.parts, documentId: "doc" } });
    });
    try {
      await transfer("project", [source], vi.fn());
      const choice = {
        lots: ["Test"],
        decisions: ["keep" as const, "keep" as const],
        operation: "op",
        receipt: hash,
        done: ["0"],
        finished: false,
      };
      await applyDce("project", { id: hash, choice, files: [file, file], signals: [] }, choice, vi.fn());
      expect(seen).toEqual([
        { action: "begin", files: [file] },
        { action: "copy", id: hash, receipt: hash, index: 1 },
        { action: "finish", id: hash, receipt: hash },
      ]);
    } finally {
      request.mockRestore();
    }
  });
});
