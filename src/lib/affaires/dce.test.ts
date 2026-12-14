import { describe, it, expect, vi } from "vitest";
import { zipSync, type Zippable } from "fflate";
import { DCE_BYTES, MAX_BATCH_BYTES, MAX_PARTS_PER_REQUEST, PART_BYTES, dceManifest, usable } from "./dce";
import { inventory, zipSources, fromFile } from "./dce-input";
import { buildTriage, identify, prioritizeCopies, propose } from "./dce-triage";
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

  it("indexes uncompressed files in order, within the byte and read budgets", async () => {
    const sizes = [...Array.from({ length: 32 }, (_, i) => i + 1), 0, MAX_BATCH_BYTES / 2,
      MAX_BATCH_BYTES / 2, MAX_BATCH_BYTES / 2 + 1, PART_BYTES + 1, 21, 22];
    const sources = sizes.map((n, i) => fromFile(new File([new Uint8Array(n).fill(i)], i + ".ifc")));
    const progress: number[] = [];
    const streams = sources.map(({ path, size, stream }) => ({ path, size, stream }));
    const expected = await inventory(streams, (n) => progress.push(n));

    const second = Promise.withResolvers<void>();
    let reading = 0, bytes = 0, peak = 0, peakBytes = 0;
    for (const { file } of sources) {
      if (!file || file.size > MAX_BATCH_BYTES) continue;
      const read = file.arrayBuffer.bind(file);
      vi.spyOn(file, "arrayBuffer").mockImplementation(async () => {
        bytes += file.size;
        peakBytes = Math.max(bytes, peakBytes);
        peak = Math.max(++reading, peak);
        try {
          const data = await read();
          if (file.size === 1) await second.promise;
          if (file.size === 2) second.resolve();
          return data;
        } finally {
          bytes -= file.size;
          reading--;
        }
      });
    }
    const seen: number[] = [];
    expect(await inventory(sources, (n) => seen.push(n))).toEqual(expected);
    expect(seen).toEqual(progress);
    expect(peak).toBe(MAX_PARTS_PER_REQUEST);
    expect(peakBytes).toBe(MAX_BATCH_BYTES);
    expect(reading).toBe(0);
  });

  it("waits for all outstanding reads on failure, without starting the next batch", async () => {
    const sources = Array.from({ length: MAX_PARTS_PER_REQUEST + 1 }, (_, i) =>
      fromFile(new File([bytes], i + ".txt")));
    const read = Promise.withResolvers<void>();
    let finished = false;
    vi.spyOn(sources[0].file!, "arrayBuffer").mockRejectedValueOnce(new Error("Échec de lecture"));
    vi.spyOn(sources[1].file!, "arrayBuffer").mockImplementationOnce(async () => {
      await read.promise;
      finished = true;
      return bytes.slice().buffer;
    });
    const next = vi.spyOn(sources.at(-1)!.file!, "arrayBuffer");
    const report = vi.fn();
    const result = inventory(sources, report).catch((error) => ({ error, finished }));
    await crypto.subtle.digest("SHA-256", bytes);
    read.resolve();
    expect(await result).toEqual({ error: new Error("Échec de lecture"), finished: true });
    expect(next).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();

    vi.spyOn(sources[0].file!, "arrayBuffer").mockResolvedValueOnce(new ArrayBuffer(1));
    await expect(inventory(sources, report)).rejects.toThrow("Contenu incomplet ou modifié.");
    expect(report).not.toHaveBeenCalled();
  });

  it("opens nearby ZIP headers together and validates each compressed or stored entry before any upload", async () => {
    const raw = new Uint8Array(1700).fill(61);
    const entries: Zippable = {};
    for (let i = 0; i < 64; i++) entries[String(i).padStart(2, "0") + ".txt"] = i % 2 ? raw : [raw, { level: 0 }];
    const file = new File([new Uint8Array(zipSync(entries))], "lot.zip");
    const slices = vi.spyOn(file, "slice");
    const sources = await zipSources(file);
    expect(slices.mock.calls.length).toBeLessThan(8);
    slices.mockClear();
    const progress: number[] = [];
    const files = await inventory(sources, value => progress.push(value));
    expect(slices).toHaveBeenCalledTimes(4);
    expect(progress).toEqual(sources.map((_, i) => (i + 1) * raw.length));
    const plain = sources.map(({ path, size, crc, stream }) => ({ path, size, crc, stream }));
    expect(files).toEqual(await inventory(plain, vi.fn()));

    const post = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Envoi inattendu"));
    try {
      for (const index of [0, 1]) {
        const broken = sources.map((s, i) => i === index ? { ...s, crc: s.crc! ^ 1 } : s);
        await expect(transfer("project", broken, vi.fn())).rejects.toThrow("Contenu incomplet ou modifié.");
        const tooLong = sources.map((s, i) => i === index ? { ...s, size: 2 } : s);
        await expect(transfer("project", tooLong, vi.fn())).rejects.toThrow("Contenu incomplet ou modifié.");
      }
      expect(post).not.toHaveBeenCalled();
    } finally {
      post.mockRestore();
    }
  });

  it("keeps a resumed ZIP ordered across skipped files, repeated bytes and a large stored entry", async () => {
    const fields = ["abc", "déjà reçu", "ghi", "ghi", "jkl", "mno", "p".repeat(PART_BYTES + 2)];
    const archive = new File([new Uint8Array(zipSync(Object.fromEntries(fields.map((value, i) =>
      [i + ".txt", new TextEncoder().encode(value)])), { level: 0 }))], "lot.zip");
    const sources = await zipSources(archive);
    const inventoryOnly = await inventory(sources, vi.fn());
    const total = sources.reduce((sum, source) => sum + source.size, 0);
    const fragments: [number, number, number][] = [];
    const stream = vi.spyOn(sources.at(-1)!, "stream");
    const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const body = init?.body as FormData;
      const command = JSON.parse(String(body.get("command")));
      if (command.action === "begin") {
        expect(command.files).toEqual(inventoryOnly);
        return Response.json({ ok: true, data: { id: hash, sent: [inventoryOnly[1].parts[0], inventoryOnly[6].parts[0]] } });
      }
      const blob = body.get("part") as Blob;
      fragments.push([command.index, command.part, blob.size]);
      expect(await blob.text()).toBe(fields[command.index].slice(PART_BYTES * command.part));
      return Response.json({ ok: true, data: {} });
    });
    try {
      const progress = vi.fn();
      await transfer("project", sources, progress);
      expect(stream).toHaveBeenCalledTimes(1);
      expect(fragments).toEqual([[0, 0, 3], [2, 0, 3], [4, 0, 3], [5, 0, 3], [6, 1, 2]]);
      expect(progress).toHaveBeenLastCalledWith("Transfert", total, total);
    } finally {
      request.mockRestore();
    }
  });

  it("reads local headers once in physical order without changing a shuffled directory", async () => {
    const name = (index: number) => String(index).padStart(4, "0") + ".txt";
    const count = 800;
    const zip = new Uint8Array(zipSync(Object.fromEntries(Array.from({ length: count }, (_, i) =>
      [name(i), new Uint8Array(12).fill(i)])), { level: 0 }));
    const directory = new DataView(zip.buffer).getUint32(zip.length - 6, true);
    const stride = 46 + name(0).length;
    const headers = zip.slice(directory, zip.length - 22);
    expect(headers.byteLength).toBe(stride * count);
    const order = Array.from({ length: count }, (_, i) => (i >> 1) + (i % 2) * (count / 2));
    order.forEach((index, i) => zip.set(headers.subarray(index * stride, (index + 1) * stride), directory + i * stride));
    const file = new File([zip], "dossier.zip");
    const slices = vi.spyOn(file, "slice");
    const sources = await zipSources(file);
    expect(sources.map(s => s.path)).toEqual(order.map(i => "dossier.zip/" + name(i)));
    const bytesRead = slices.mock.results.reduce((n, result) => n + (result.value as Blob).size, 0);
    expect(bytesRead).toBeLessThanOrEqual(file.size + 65557);
    expect(slices.mock.calls.length).toBeLessThan(5);
    for (const i of [0, 1, 398, 799]) {
      const content = await new Response(sources[i].stream()).arrayBuffer();
      expect(new Uint8Array(content)).toEqual(new Uint8Array(12).fill(order[i]));
    }
  });

  it("still rejects an invalid local header inside a shared read window", async () => {
    const raw = new Uint8Array(zipSync({ "a.txt": bytes, "b.txt": bytes, "c.txt": bytes }, { level: 0 }));
    const second = 30 + "a.txt".length + bytes.length;
    expect(raw[second]).toBe(0x50);
    raw[second] = 0;
    await expect(zipSources(new File([raw], "lot.zip"))).rejects.toThrow("Archive ZIP illisible");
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
    const scope = [lots[1].name];
    const ranked = prioritizeCopies(rows, scope);
    expect(ranked[0].copy).toBe(1);
    expect(ranked[1].copy).toBeUndefined();
    expect(ranked.map(row => propose(row, scope)[0])).toEqual(["skip", "keep", "review"]);
    expect(prioritizeCopies(rows, scope, ["keep"])[1].copy).toBe(0);
    expect(propose(rows[2], [lots[1].name])[0]).toBe("review");
    expect(identify("sans nom.pdf", "Water services").found).toContain("Plomberie");
    expect(identify("sans nom.pdf", "").reading).toBe("empty");
  });

  it("only excludes byte-identical copies, including repeated indices, with stable manifest positions", () => {
    const files = [
      { ...sample, path: "Lot 22/Plan_RevA.pdf" },
      { ...sample, path: "Lot 22/Plan_RevB.pdf" },
      { ...sample, path: "Lot 22/Autre.pdf", parts: ["b".repeat(64)] },
      { ...sample, path: "Lot 22/Copie.pdf" },
      { ...sample, path: "Lot 22/Vide.txt", size: 0, parts: [] },
      { ...sample, path: "Lot 22/Vide aussi.txt", size: 0, parts: [] },
    ];
    const { rows } = buildTriage(files, files.map(f => identify(f.path)));
    const scope = ["Lot 22"];
    const ranked = prioritizeCopies(rows, scope);
    expect(ranked.map(row => propose(row, scope)[0])).toEqual(["keep", "skip", "keep", "skip", "reference", "reference"]);
    const preferred = prioritizeCopies(rows, scope, [undefined, undefined, undefined, "keep"]);
    expect(preferred.map(row => row.copy)).toEqual([3, 3, undefined, undefined, undefined, undefined]);
    expect(preferred.map(row => row.index)).toEqual([0, 1, 2, 3, 4, 5]);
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
