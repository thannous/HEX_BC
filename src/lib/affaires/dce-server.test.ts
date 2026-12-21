import { createHash, randomUUID } from "node:crypto";
import * as converter from "@/lib/cad/dwg-conversion-server";
import { readFile } from "node:fs/promises";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dceAction, downloadDce, previewDceDrawing, previewDceOffice } from "./dce-server";
import { beginDce, openDce, previewDce, transfer } from "./dce-client";
import { fromFile, zipSources } from "./dce-input";
import { zipSync } from "fflate";
import { DCE_PARTS_HEADER, MAX_BATCH_BYTES, MAX_PARTS_PER_REQUEST, PART_BYTES } from "./dce";
import { dceRoot } from "./dce-scope-server";
import { GET, POST } from "@/app/api/affaires/[projectId]/intake/dce/route";
import { createEmptyAffaireIntakeExtractedMetadata, type AffaireIntakeExtractedMetadata } from "./intake";
import { createAffaireIntakeUpload } from "./intake-upload-server";
import { releaseInterruptedAndFindDuplicateIntakeDocument } from "./intake-content-identity";
import { requireAffaireAccess } from "./access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

const active = new Set<string>();
const metadata = new Map<string, AffaireIntakeExtractedMetadata>();
const write = vi.fn((id: string, value: AffaireIntakeExtractedMetadata) => {
  metadata.set(id, value);
  return { data: { id } };
});
const database = {
  from: () => ({
    update: ({ extracted_metadata }: { extracted_metadata: AffaireIntakeExtractedMetadata }) => {
      let id = "";
      const query = {
        eq: (key: string, value: string) => {
          if (key === "id") id = value;
          return query;
        },
        select: () => query,
        maybeSingle: async () => write(id, extracted_metadata),
      };
      return query;
    },
  }),
};
vi.mock("@/lib/supabase/read-all", () => ({
  readAllRows: async () => ({
    data: [...active].map((id) => ({
      id,
      extracted_metadata: metadata.get(id) ?? createEmptyAffaireIntakeExtractedMetadata(),
    })),
  }),
}));
const objects = new Map<string, Buffer>();
const putObject = async (path: string, bytes: Buffer) => {
  if (objects.has(path)) return { error: true };
  objects.set(path, bytes);
  return {};
};
const uploadObject = vi.fn(putObject);
let manifestReads = 0;
let chunkLists = 0;
const probe = vi.fn(async (path: string) => ({
  data: objects.has(path), error: objects.has(path) ? null : { code: "NoSuchKey" },
}));
const downloads: string[] = [];
const signalFailure = vi.fn<(path: string) => boolean>();
const listFolder = vi.fn<(signal?: AbortSignal) => void>();
const readRecord = vi.fn<(signal?: AbortSignal) => void>();
const readPart = vi.fn<(signal?: AbortSignal) => void>();
const readManifest = vi.fn<(signal?: AbortSignal) => void>();
let created = "today";
let tenant = "a",
  owner = "owner";
vi.mock("./access-server", () => ({
  requireAffaireAccess: vi.fn(async (id: string) => ({
    context: { tenantId: tenant, userId: owner, supabase: database },
    project: { id, user_id: owner },
  })),
  readAffaireRow: async () => ({ data: { created_at: created, user_id: owner } }),
}));
vi.mock("./intake-upload-server", () => ({ createAffaireIntakeUpload: vi.fn() }));
vi.mock("./intake-content-identity", () => ({
  releaseInterruptedAndFindDuplicateIntakeDocument: vi.fn(async () => null),
  INTAKE_DUPLICATE_MESSAGE: "duplicate",
}));
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: vi.fn(() => ({
    storage: {
      from: () => ({
        exists: probe,
        list: async (prefix: string, { offset, limit, sortBy }: {
          offset: number; limit: number; sortBy?: { order: string };
        }, request?: { signal?: AbortSignal }) => {
          listFolder(request?.signal);
          if (prefix.endsWith("/chunks")) chunkLists++;
          return { data: Array.from(objects.keys())
            .filter((k) => k.startsWith(prefix + "/"))
            .sort((a, b) => sortBy?.order === "desc" ? b.localeCompare(a) : a.localeCompare(b))
            .slice(offset, offset + limit)
            .map((k) => ({ name: k.slice(prefix.length + 1) })) };
        },
        download: async (path: string, _options?: unknown, request?: { signal?: AbortSignal }) => {
          downloads.push(path);
          if (path.includes("/signals/") && signalFailure(path)) return { data: null, error: { status: 500 } };
          if (/\/(choices|signals)\//.test(path)) readRecord(request?.signal);
          if (/\/(chunks|parts)\//.test(path)) readPart(request?.signal);
          if (path.includes("/manifests/")) {
            manifestReads++;
            readManifest(request?.signal);
          }
          return { data: objects.has(path) ? new Blob([new Uint8Array(objects.get(path)!)]) : null };
        },
        upload: uploadObject,
      }),
    },
  })),
}));
const file = new File(["Lot 23 plomberie"], "note.txt");
const parts = [createHash("sha256").update("Lot 23 plomberie").digest("hex")];
const files = [
  { path: "dossier/note.txt", size: file.size, parts },
  { path: "dossier/opaque.nwd", size: file.size, parts },
];
const begin = async () => (await dceAction("p", { action: "begin", files })) as { id: string };
afterEach(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
  vi.stubEnv("MERGEONE_DCE_WRITE_CHUNKS", "1");
  active.clear();
  metadata.clear();
  objects.clear();
  manifestReads = 0;
  chunkLists = 0;
  downloads.length = 0;
  tenant = "a";
  owner = "owner";
  created = "today";
  vi.clearAllMocks();
  uploadObject.mockReset();
});

it.each(["0", "1"])("assembles verified immutable parts once per key and preserves the digest in mode %s", async (mode) => {
  vi.stubEnv("MERGEONE_DCE_WRITE_CHUNKS", mode);
  const a = Buffer.alloc(PART_BYTES, 65), b = Buffer.alloc(PART_BYTES, 66), c = Buffer.from("fin");
  const parts = [a, b, a, c];
  const hashes = parts.map(bytes => createHash("sha256").update(bytes).digest("hex"));
  const sha = createHash("sha256");
  for (const part of parts) sha.update(part);
  const expected = sha.digest("hex");
  const size = parts.reduce((sum, bytes) => sum + bytes.length, 0);
  const { id } = await dceAction("p", { action: "begin", files: [{ path: "dossier/plan.txt", size, parts: hashes }] }) as { id: string };
  const path = (i: number) => dceRoot(tenant, "p", owner, created) +
    (mode === "1" ? "chunks/" + hashes[i] + "-" + parts[i].length : id + "/parts/" + hashes[i]);
  parts.forEach((bytes, i) => objects.set(path(i), bytes));
  const { receipt } = await dceAction("p", {
    action: "approve", id, selection: { lots: ["Plomberie"], decisions: ["keep"] }, operation: randomUUID(),
  }) as { receipt: string };
  const copy = () => dceAction("p", { action: "copy", id, receipt, index: 0 });
  objects.set(path(3), Buffer.from("zzz"));
  await expect(copy()).rejects.toThrow(/Empreinte/);
  expect(releaseInterruptedAndFindDuplicateIntakeDocument).not.toHaveBeenCalled();
  expect(createAffaireIntakeUpload).not.toHaveBeenCalled();

  objects.set(path(3), c);
  downloads.length = 0;
  vi.mocked(createAffaireIntakeUpload).mockResolvedValueOnce({
    uploadId: "u", files: [{ documentId: "d", status: "uploaded", rejectionReason: null, fileName: "plan.txt", sizeBytes: size, mimeType: "text/plain" }],
  });
  await expect(copy()).resolves.toEqual({ documentId: "d" });
  expect(downloads.filter(p => p === path(0))).toHaveLength(1);
  expect(releaseInterruptedAndFindDuplicateIntakeDocument).toHaveBeenCalledWith(expect.anything(), expected, size);
  const [, form, source] = vi.mocked(createAffaireIntakeUpload).mock.calls[0];
  expect(source).toEqual({ id, index: 0 });
  const result = form.get("file") as File;
  expect(result.name).toBe("plan.txt");
  expect(result.size).toBe(size);
  expect(createHash("sha256").update(new Uint8Array(await result.arrayBuffer())).digest("hex")).toBe(expected);
});

it("only transfers changed fragments of a revision and keeps both originals immutable", async () => {
  const block = new Uint8Array(PART_BYTES).fill(41);
  const versions = [new File([block, "A"], "A.ifc"), new File([block, "B"], "B.ifc")];
  const streams = versions.map(file => vi.spyOn(file, "stream"));
  const slices = versions.map(file => vi.spyOn(file, "slice"));
  const sent: number[] = [];
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const body = init?.body as FormData;
    const cmd = JSON.parse(String(body.get("command")));
    const part = body.get("part");
    if (part instanceof File) sent.push(part.size);
    const data = await dceAction("p", cmd, part instanceof File ? part : undefined);
    return Response.json({ ok: true, data });
  });
  try {
    const first = await transfer("p", [fromFile(versions[0])], vi.fn());
    const second = await transfer("p", [fromFile(versions[1])], vi.fn());
    expect(first).not.toBe(second);
    expect(await transfer("p", [fromFile(versions[1])], vi.fn())).toBe(second);
    expect(sent).toEqual([PART_BYTES, 1, 1]);
    expect(streams[0]).toHaveBeenCalledOnce();
    expect(streams[1]).toHaveBeenCalledTimes(2);
    expect(slices[1].mock.calls).toEqual([[PART_BYTES, PART_BYTES + 1]]);
    expect([...objects.values()].filter(bytes => bytes.length === PART_BYTES)).toHaveLength(1);
    for (const [i, id] of [first, second].entries()) {
      expect(await dceAction("p", { action: "open", id })).toMatchObject({ count: 1 });
      const original = await downloadDce("p", id, 0);
      expect(createHash("sha256").update(new Uint8Array(await original.arrayBuffer())).digest("hex"))
        .toBe(createHash("sha256").update(new Uint8Array(await versions[i].arrayBuffer())).digest("hex"));
    }
  } finally {
    request.mockRestore();
  }
});

it.each([true, false])("negotiates grouping for files and ZIP entries, including repeats (support %s)", async supported => {
  const projectId = randomUUID();
  const sources = Array.from({ length: 32 }, (_, i) =>
    fromFile(new File(["contenu " + i], String(i).padStart(2, "0") + ".txt")));
  const zip = new File([new Uint8Array(zipSync({
    "a.txt": new TextEncoder().encode("un"),
    "b.txt": new TextEncoder().encode("deux"),
    "c.txt": new TextEncoder().encode("deux"),
  }))], "sources.zip");
  sources.push(...await zipSources(zip));
  const groups: number[] = [];
  const progress: number[] = [];
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const form = init?.body as FormData;
    const cmd = JSON.parse(String(form.get("command")));
    if (cmd.action === "part") groups.push(1);
    if (cmd.action === "parts") groups.push(cmd.parts.length);
    const response = await POST(new Request("http://localhost" + url, init), { params: Promise.resolve({ projectId }) });
    if (!supported) response.headers.delete(DCE_PARTS_HEADER);
    return response;
  });
  try {
    const id = await transfer(projectId, sources, (phase, value) => {
      if (phase === "Transfert") progress.push(value);
    });
    expect(groups).toEqual(supported ? [16, 16, 2] : Array(34).fill(1));
    expect(progress).toEqual(progress.toSorted((a, b) => a - b));
    expect(progress.at(-1)).toBe(sources.reduce((sum, item) => sum + item.size, 0));
    expect(requireAffaireAccess).toHaveBeenCalledTimes(groups.length + 1);
    expect(await (await downloadDce(projectId, id, 32)).text()).toBe("un");
    expect(await (await downloadDce(projectId, id, 33)).text()).toBe("deux");
    expect(await (await downloadDce(projectId, id, 34)).text()).toBe("deux");
    const count = request.mock.calls.length;
    expect(await transfer(projectId, sources, vi.fn())).toBe(id);
    expect(request).toHaveBeenCalledTimes(count + 1);
  } finally {
    request.mockRestore();
  }
});

it("falls back once if a different server does not recognize the batch command", async () => {
  const sources = Array.from({ length: 34 }, (_, index) => fromFile(new File(["pièce " + index], index + ".txt")));
  const projectId = randomUUID();
  const calls: string[] = [];
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const cmd = JSON.parse(String((init?.body as FormData).get("command")));
    calls.push(cmd.action);
    if (cmd.action === "parts") {
      // The former server validates the discriminator before writing anything.
      return Response.json({ ok: false, error: {
        code: "VALIDATION_ERROR", message: "Payload invalide.",
        details: { issues: [{ code: "invalid_union", path: "action" }] },
      } }, { status: 400 });
    }
    return POST(new Request("http://localhost" + url, init), { params: Promise.resolve({ projectId }) });
  });
  try {
    const id = await transfer(projectId, sources, vi.fn());
    expect(calls).toEqual(["begin", "parts", ...Array(34).fill("part")]);
    expect(await (await downloadDce(projectId, id, 0)).text()).toBe("pièce 0");
    expect(await transfer(projectId, sources, vi.fn())).toBe(id);
    expect(calls.slice(36)).toEqual(["begin"]);
  } finally {
    request.mockRestore();
  }
});

it.each([
  [400, "BAD_REQUEST", "action", false],
  [400, "VALIDATION_ERROR", "parts.0.index", false],
  [400, "VALIDATION_ERROR", "action", true],
  [403, "FORBIDDEN", "action", false],
  [500, "INTERNAL_ERROR", "action", false],
] as const)("never resubmits a recognized or failed batch (%s, %s, %s, %s)", async (status, code, path, supported) => {
  const sources = ["un", "deux"].map(text => fromFile(new File([text], text + ".txt")));
  const request = vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ ok: true, data: { id: "x", sent: [] } }, { headers: { [DCE_PARTS_HEADER]: "16" } }))
    .mockResolvedValueOnce(Response.json({ ok: false, error: {
      code, message: "Lot refusé", details: { issues: [{ code: "invalid_union", path }] },
    } }, { status, headers: supported ? { [DCE_PARTS_HEADER]: "16" } : {} }));
  try {
    await expect(transfer("p", sources, vi.fn())).rejects.toThrow("Lot refusé");
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    request.mockRestore();
  }
});

const documents = (values: string[]) => values.map((value, i) => ({
  path: i + ".txt", size: Buffer.byteLength(value), parts: [createHash("sha256").update(value).digest("hex")],
}));

it("keeps single and grouped writes readable by old servers until the explicit switch", async () => {
  vi.stubEnv("MERGEONE_DCE_WRITE_CHUNKS", undefined);
  const docs = documents(["a", "b", "c"]);
  const { id } = await dceAction("p", { action: "begin", files: docs }) as { id: string };
  await dceAction("p", { action: "part", id, index: 0, part: 0 }, new File(["a"], "part"));
  await dceAction("p", {
    action: "parts", id, parts: [{ index: 1, part: 0 }, { index: 2, part: 0 }],
  }, new File(["bc"], "parts"));
  const root = dceRoot(tenant, "p", owner, created);
  for (const doc of docs) expect(objects.has(root + id + "/parts/" + doc.parts[0])).toBe(true);
  expect([...objects.keys()].some(path => path.startsWith(root + "chunks/"))).toBe(false);

  vi.stubEnv("MERGEONE_DCE_WRITE_CHUNKS", "1");
  expect(await dceAction("p", { action: "open", id })).toMatchObject({ count: 3 });
  const next = await begin();
  await dceAction("p", { action: "part", id: next.id, index: 0, part: 0 }, file);
  expect(objects.has(root + "chunks/" + parts[0] + "-" + file.size)).toBe(true);

  vi.stubEnv("MERGEONE_DCE_WRITE_CHUNKS", "0");
  expect(await dceAction("p", { action: "open", id: next.id })).toMatchObject({ count: 2 });
  expect(await (await downloadDce("p", next.id, 0)).text()).toBe(await file.text());
  expect(await (await downloadDce("p", id, 2)).text()).toBe("c");
});

it("verifies every group member and both limits before storing any fragment", async () => {
  const docs = documents(["a", "b", "c".repeat(MAX_BATCH_BYTES)]);
  const { id } = await dceAction("p", { action: "begin", files: docs }) as { id: string };
  const submit = (indices: number[], data: string) => dceAction("p", {
    action: "parts", id, parts: indices.map(index => ({ index, part: 0 })),
  }, new File([data], "parts"));
  uploadObject.mockClear();
  await expect(submit([0, 1], "az")).rejects.toThrow(/changé/);
  await expect(submit([0, 1], "a")).rejects.toThrow(/Taille/);
  await expect(submit([0, 0], "aa")).rejects.toThrow(/double/);
  await expect(submit([0, 3], "az")).rejects.toThrow(/inconnu/);
  await expect(submit([0, 2], "a" + "c".repeat(MAX_BATCH_BYTES))).rejects.toThrow(/Taille/);
  await expect(submit(Array(MAX_PARTS_PER_REQUEST + 1).fill(0), "a")).rejects.toThrow();
  expect(uploadObject).not.toHaveBeenCalled();
});

it("drains at most three writes after a failure and resumes only the missing group members", async () => {
  const docs = documents(["a", "b", "c", "d"]);
  const start = () => dceAction("p", { action: "begin", files: docs }) as Promise<{ id: string; sent: string[] }>;
  const { id } = await start();
  const submit = (indices: number[], data: string) => dceAction("p", {
    action: "parts", id, parts: indices.map(index => ({ index, part: 0 })),
  }, new File([data], "parts"));
  let release = () => {};
  const wait = new Promise<void>(resolve => { release = resolve; });
  uploadObject.mockClear().mockRejectedValueOnce(new Error("interrupted")).mockImplementationOnce(async (path, bytes) => {
    await wait;
    return putObject(path, bytes);
  });
  let settled = false;
  const task = submit([0, 1, 2, 3], "abcd").catch(error => { settled = true; return error; });
  try {
    await vi.waitFor(() => expect(uploadObject).toHaveBeenCalledTimes(3));
    expect(settled).toBe(false);
  } finally {
    release();
  }
  expect(await task).toEqual(new Error("interrupted"));
  expect(new Set((await start()).sent)).toEqual(new Set(docs.slice(1, 3).map(doc => doc.parts[0])));
  await submit([0, 3], "ad");
  expect(await dceAction("p", { action: "open", id })).toMatchObject({ count: 4 });
});

it("limits reuse to this inventory, byte length, company, project, owner and incarnation", async () => {
  const { id } = await begin();
  const part = { action: "part", id, index: 0, part: 0 };
  await Promise.all([dceAction("p", part, file), dceAction("p", part, file)]);
  const rename = { action: "begin", files: [{ ...files[0], path: "nouveau.txt" }] };
  expect(await dceAction("p", rename)).toMatchObject({ sent: parts });
  const unrelated = { action: "begin", files: [{ ...files[0], parts: ["0".repeat(64)] }] };
  expect(await dceAction("p", unrelated)).toMatchObject({ sent: [] });
  const wrong = await dceAction("p", { action: "begin", files: [{ ...files[0], size: file.size + 1 }] }) as { id: string };
  expect(wrong).toMatchObject({ sent: [] });
  await expect(dceAction("p", { action: "open", id: wrong.id })).rejects.toThrow(/incomplet/);
  expect(await dceAction("q", rename)).toMatchObject({ sent: [] });
  tenant = "b";
  expect(await dceAction("p", rename)).toMatchObject({ sent: [] });
  tenant = "a";
  owner = "another";
  expect(await dceAction("p", rename)).toMatchObject({ sent: [] });
  owner = "owner";
  created = "tomorrow";
  expect(await dceAction("p", rename)).toMatchObject({ sent: [] });
});

it("can resume a partially uploaded legacy manifest and still rejects corrupt bytes", async () => {
  const other = new File(["complément"], "modificatif.txt");
  const extra = createHash("sha256").update(await other.text()).digest("hex");
  const docs = [files[0], { path: other.name, size: other.size, parts: [extra] }];
  const root = dceRoot(tenant, "p", owner, created);
  const manifest = Buffer.from(JSON.stringify(docs));
  const id = createHash("sha256").update(manifest).digest("hex");
  objects.set(root + "manifests/" + id, manifest);
  const old = root + id + "/parts/" + parts[0];
  objects.set(old, Buffer.from(await file.text()));
  expect(await dceAction("p", { action: "begin", files: docs })).toEqual({ id, sent: parts });
  await dceAction("p", { action: "part", id, index: 1, part: 0 }, other);
  expect(await dceAction("p", { action: "open", id })).toMatchObject({ count: 2 });
  expect(await (await downloadDce("p", id, 0)).text()).toBe(await file.text());
  expect(await (await downloadDce("p", id, 1)).text()).toBe(await other.text());
  objects.set(old, Buffer.alloc(file.size));
  await expect((await downloadDce("p", id, 0)).text()).rejects.toThrow(/Empreinte/);
  const shared = [...objects.keys()].find(path => path.includes(extra))!;
  objects.set(shared, Buffer.alloc(other.size));
  await expect((await downloadDce("p", id, 1)).text()).rejects.toThrow(/Empreinte/);
});

it("prefers an intact copy and skips the shared history for a complete legacy transfer", async () => {
  const root = dceRoot(tenant, "p", owner, created);
  const { id } = await begin();
  const local = root + id + "/parts/" + parts[0];
  const shared = root + "chunks/" + parts[0] + "-" + file.size;
  const bytes = Buffer.from(await file.text());
  objects.set(local, bytes);
  objects.set(shared, Buffer.alloc(bytes.length));
  const read = async () => (await downloadDce("p", id, 0)).text();
  expect(await read()).toBe(await file.text());
  probe.mockClear();
  downloads.length = 0;
  expect(await dceAction("p", { action: "open", id })).toMatchObject({ count: 2 });
  expect(await read()).toBe(await file.text());
  expect(downloads).toContain(local);
  expect(downloads).not.toContain(shared);
  expect(chunkLists).toBe(0);
  expect(probe).not.toHaveBeenCalled();
  objects.set(local, bytes.subarray(0, 3));
  objects.set(shared, bytes);
  expect(await read()).toBe(await file.text());
  objects.set(shared, Buffer.alloc(bytes.length));
  await expect(read()).rejects.toThrow(/Empreinte/);
});

it("checks all fragments of a text original even after finding the lot on the first one", async () => {
  const beginning = Buffer.alloc(PART_BYTES, 97);
  beginning.write("Lot 41 plomberie\n");
  const content = [beginning, Buffer.from("Fin de la consultation")];
  const hashes = content.map(bytes => createHash("sha256").update(bytes).digest("hex"));
  const text = { path: "dossier/clauses.TXT", size: content[0].length + content[1].length, parts: hashes };
  const { id } = await dceAction("p", { action: "begin", files: [text] }) as { id: string };
  for (const [part, data] of content.entries()) {
    await dceAction("p", { action: "part", id, index: 0, part }, new File([new Uint8Array(data)], "part"));
  }
  const query = { action: "read", id, index: 0, cached: false };
  expect(await dceAction("p", query)).toMatchObject({
    signals: [{ number: "41", found: ["Plomberie"], passage: "Lot 41 plomberie", reading: "excerpt" }],
  });
  const tail = [...objects.keys()].find(key => key.includes("/chunks/" + hashes[1] + "-"))!;
  expect(downloads).toContain(tail);
  objects.set(tail, Buffer.alloc(content[1].length));
  await expect(dceAction("p", query)).rejects.toThrow(/Empreinte/);
});

it("checks only requested keys for a sparse transfer and bounds the scan for a larger one", async () => {
  const root = dceRoot(tenant, "p", owner, created);
  const folder = root + "chunks/";
  for (let i = 0; i < 501; i++) objects.set(folder + i.toString(16).padStart(64, "0") + "-1", Buffer.from("x"));
  objects.set(folder + parts[0] + "-" + file.size, Buffer.from(await file.text()));
  expect(await begin()).toMatchObject({ sent: parts });
  expect(probe).toHaveBeenCalledOnce();
  expect(chunkLists).toBe(0);
  probe.mockClear();
  const docs = Array.from({ length: 10 }, (_, i) => {
    const bytes = Buffer.from("fichier " + i);
    const hash = createHash("sha256").update(bytes).digest("hex");
    objects.set(folder + hash + "-" + bytes.length, bytes);
    return { path: "piece" + i + ".txt", size: bytes.length, parts: [hash] };
  });
  let concurrent = 0, peak = 0;
  const check = probe.getMockImplementation()!;
  probe.mockImplementation(async path => {
    peak = Math.max(peak, ++concurrent);
    try {
      return await check(path);
    } finally {
      concurrent--;
    }
  });
  const result = await dceAction("p", { action: "begin", files: docs }) as { id: string; sent: string[] };
  probe.mockImplementation(check);
  expect(peak).toBe(4);
  expect(new Set(result.sent)).toEqual(new Set(docs.flatMap(doc => doc.parts)));
  expect(chunkLists).toBe(1);
  expect(probe).toHaveBeenCalledTimes(10);
  expect(await dceAction("p", { action: "open", id: result.id })).toMatchObject({ count: 10 });
  expect(await (await downloadDce("p", result.id, 0)).text()).toBe("fichier 0");
});

it("uses pages instead of issuing 4,000 individual probes against a dense project", async () => {
  const root = dceRoot(tenant, "p", owner, created);
  const bytes = Buffer.from("x");
  for (let i = 0; i < 20_000; i++) objects.set(root + "chunks/" + i.toString(16).padStart(64, "0") + "-1", bytes);
  const docs = Array.from({ length: 4_000 }, (_, i) => ({
    path: "plan/" + i + ".txt", size: 1, parts: [createHash("sha256").update(String(i)).digest("hex")],
  }));
  expect(await dceAction("p", { action: "begin", files: docs })).toMatchObject({ sent: [] });
  expect(chunkLists).toBe(41);
  expect(probe).not.toHaveBeenCalled();
});

it("distinguishes a missing part from an unavailable inventory", async () => {
  expect(await begin()).toMatchObject({ sent: [] });
  probe.mockRejectedValueOnce(new Error("unavailable"));
  await expect(begin()).rejects.toThrow(/Inventaire/);
});

it("streams a multipart upload through the 4 MiB limit before any storage access", async () => {
  const projectId = randomUUID();
  const post = (body: FormData) => POST(new Request("http://localhost/api/dce", {
    method: "POST", headers: { "X-MergeOne-DCE": "1" }, body,
  }), { params: Promise.resolve({ projectId }) });
  const oversized = new FormData();
  oversized.set("command", JSON.stringify({ action: "list" }));
  oversized.set("part", new Blob([new Uint8Array(4 * 1024 ** 2)]));
  const result = await post(oversized);
  expect(result.status).toBe(400);
  expect((await result.json()).error.message).toMatch(/4 Mio/);
  expect(createServiceRoleClient).not.toHaveBeenCalled();
  const normal = new FormData();
  normal.set("command", JSON.stringify({ action: "begin", files }));
  const start = await post(normal);
  expect(start.status).toBe(200);
  const { id } = (await start.json()).data;
  const upload = new FormData();
  upload.set("command", JSON.stringify({ action: "part", id, index: 0, part: 0 }));
  upload.set("part", file);
  expect((await post(upload)).status).toBe(200);
  expect(await (await downloadDce(projectId, id, 0)).text()).toBe(await file.text());
});

it("transfers 4,000 long paths in bounded requests and checks the whole inventory on resume", async () => {
  const all = Array.from({ length: 4000 }, (_, i) => ({
    path: ("界".repeat(252) + "/").repeat(4) + String(i).padStart(8, "0") + ".nwd",
    size: file.size,
    parts,
  }));
  expect(Buffer.byteLength(JSON.stringify(all))).toBeGreaterThan(4 * 1024 ** 2);
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
    const body = init?.body as FormData;
    expect((await new Response(body).arrayBuffer()).byteLength).toBeLessThan(4 * 1024 ** 2);
    const cmd = JSON.parse(String(body.get("command")));
    const data = await dceAction("p", cmd);
    return Response.json({ ok: true, data });
  });
  try {
    const { id } = await beginDce("p", all);
    expect(id).toBe(createHash("sha256").update(JSON.stringify(all)).digest("hex"));
    await dceAction("p", { action: "part", id, index: 0, part: 0 }, file);
    expect(manifestReads).toBe(1);
    expect(await beginDce("p", all)).toEqual({ id, sent: parts });
    expect(manifestReads).toBe(2); // Resuming verifies the existing immutable manifest.
    const result = await dceAction("p", { action: "open", id });
    expect(result).toMatchObject({ count: 4000 });
    expect(result).not.toHaveProperty("files");
    const last = await dceAction("p", { action: "read", id, index: 3995, cached: false });
    expect(last).toMatchObject({ files: all.slice(-5) });
    expect(await dceAction("p", { action: "read", id, index: 3995, cached: true })).toEqual(last);
    expect(manifestReads).toBe(2); // Opening and reading batches reused it.
    tenant = "b";
    await expect(dceAction("p", { action: "read", id, index: 3995, cached: false })).rejects.toThrow();
    tenant = "a";
    await expect(beginDce("p", [...all.slice(0, 500), all[0]])).rejects.toThrow();
  } finally {
    request.mockRestore();
  }
}, 15000);

async function storedOriginal(name: string, bytes: Buffer) {
  const projectId = randomUUID();
  const entry = { path: name, size: bytes.length, parts: [createHash("sha256").update(bytes).digest("hex")] };
  const { id } = (await dceAction(projectId, { action: "begin", files: [entry] })) as { id: string };
  await dceAction(
    projectId,
    { action: "part", id, index: 0, part: 0 },
    new File([new Uint8Array(bytes)], name),
  );
  return { id, projectId };
}

it.each([["plan.dwg", "1"], ["notice.docx", "0"]])("stops a cancelled %s before probing the other storage location", async (name, mode) => {
  vi.stubEnv("MERGEONE_DCE_WRITE_CHUNKS", mode);
  const { projectId, id } = await storedOriginal(name, Buffer.from("AC1032"));
  // The download was started, then the tab closed before storage reported the missing part.
  const part = [...objects.keys()].find(path => /\/(chunks|parts)\//.test(path))!;
  expect(objects.delete(part)).toBe(true);
  const request = new AbortController();
  readPart.mockImplementationOnce(() => request.abort());
  const result = name.endsWith(".dwg")
    ? previewDceDrawing(projectId, id, 0, request.signal)
    : previewDceOffice(projectId, id, 0, 0, request.signal);
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(readPart).toHaveBeenCalledExactlyOnceWith(request.signal);
});

it.each(["word", "drawing", "download"])("cancels the inventory read before assembling the %s", async kind => {
  const { projectId, id } = await storedOriginal(kind === "drawing" ? "plan.dwg" : "notice.docx", Buffer.from("abc"));
  // Move the one-entry inventory cache to a different project.
  await storedOriginal("autre.txt", Buffer.from("z"));
  readPart.mockClear();
  readManifest.mockClear();
  const request = new AbortController();
  readManifest.mockImplementationOnce(() => request.abort());
  const result = kind === "word" ? previewDceOffice(projectId, id, 0, 0, request.signal)
    : kind === "drawing" ? previewDceDrawing(projectId, id, 0, request.signal)
    : downloadDce(projectId, id, 0, request.signal);
  await expect(result).rejects.toMatchObject({ name: "AbortError" });
  expect(readManifest).toHaveBeenCalledExactlyOnceWith(request.signal);
  expect(readPart).not.toHaveBeenCalled();
});

it("cancels the in-flight storage read when the original's response is closed", async () => {
  const { projectId, id } = await storedOriginal("notice.txt", Buffer.from("abc"));
  const response = await downloadDce(projectId, id, 0);
  expect(readPart).toHaveBeenCalledTimes(1);
  const signal = readPart.mock.calls[0][0];
  await response.body!.cancel();
  expect(signal?.aborted).toBe(true);
});

async function officeFixture(name: string, bytes: Buffer, preview = "office") {
  const { projectId, id } = await storedOriginal(name, bytes);
  return (sheet = 0, header = true) =>
    GET(
      new Request(
        "http://localhost/api/affaires/" +
          projectId +
          "/intake/dce?preview=" + preview + "&id=" +
          id +
          "&index=0&sheet=" +
          sheet,
        { headers: header ? { "X-MergeOne-DCE": "1" } : {} },
      ),
      { params: Promise.resolve({ projectId }) },
    );
}

it("converts only the requested DWG in its own project, without storing a drawing", async () => {
  const convert = vi.spyOn(converter, "convertDwgToDxf").mockResolvedValue(new Uint8Array([7, 9]));
  try {
    const wrong = await officeFixture("plan.ifc", Buffer.from("AC1032"), "drawing");
    const get = await officeFixture("plan.DWG", Buffer.from("AC1032"), "drawing");
    const before = objects.size;
    expect((await wrong()).status).toBe(400);
    expect((await get(0, false)).status).toBe(400);
    tenant = "other";
    expect((await get()).status).toBe(404);
    expect(convert).not.toHaveBeenCalled();
    tenant = "a";
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([7, 9]));
    expect(convert).toHaveBeenCalledTimes(1);
    expect(objects.size).toBe(before);
    expect(createAffaireIntakeUpload).not.toHaveBeenCalled();
  } finally {
    convert.mockRestore();
  }
});

it.each(["doc", "docx"])("previews Word text without approving a %s original", async (ext) => {
  const get = await officeFixture("notice." + ext, await readFile("e2e/fixtures/word/intake-word." + ext));
  const before = objects.size;
  expect((await get(0, false)).status).toBe(400);
  const result = await get();
  expect(result.headers.get("cache-control")).toContain("no-store");
  expect(await result.json()).toMatchObject({
    ok: true,
    data: { kind: "word", text: expect.stringContaining("Tube cuivre DN20") },
  });
  expect(objects.size).toBe(before);
  expect(createAffaireIntakeUpload).not.toHaveBeenCalled();
  tenant = "b";
  expect((await get()).status).toBe(404);
});

it.each(["xls", "xlsx", "xlsm"] as const)(
  "reads one selected sheet of a %s and keeps cell addresses",
  async (ext) => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["Premier"]]), "Prix");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([[], ["Cuivre", null, 42]]), "Détail");
    const get = await officeFixture("devis." + ext, XLSX.write(workbook, { bookType: ext, type: "buffer" }));
    const before = objects.size;
    expect((await get(-1)).status).toBe(400);
    expect((await get(256)).status).toBe(400);
    expect(await (await get(1)).json()).toMatchObject({
      ok: true,
      data: {
        kind: "excel",
        sheets: ["Prix", "Détail"],
        columns: ["A", "C"],
        rows: [{ number: 2, cells: { A: "Cuivre", C: "42" } }],
      },
    });
    expect((await get(2)).status).toBe(400);
    expect(objects.size).toBe(before);
    expect(write).not.toHaveBeenCalled();
  },
  15000,
);

it("reads the title block of a neutral PDF on demand and preserves the previous analysis", async () => {
  const { PDFDocument } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([1000, 900]);
  page.drawText("Titre : Synoptique plomberie", { x: 780, y: 120, size: 10 });
  page.drawText("N° plan : PLB-123", { x: 780, y: 96, size: 10 });
  page.drawText("Indice : C", { x: 780, y: 76, size: 10 });
  const { projectId, id } = await storedOriginal("neutral.pdf", Buffer.from(await pdf.save()));
  const prefix = [...objects.keys()].find(key => key.endsWith("/manifests/" + id))!.split("manifests/")[0] + id + "/signals/";
  const old = Buffer.from(JSON.stringify([{ reading: "empty", common: false, found: [] }]));
  objects.set(prefix + "study-0", old);
  const read = (cached: boolean) => dceAction(projectId, { action: "read", id, index: 0, cached });
  await expect(dceAction(projectId, { action: "open", id })).resolves.toMatchObject({ legacy: ["0"] });
  await expect(read(true)).resolves.toMatchObject({ signals: [{ reading: "empty" }] });
  expect(objects.has(prefix + "heading-0")).toBe(false);
  const heading = Buffer.from(JSON.stringify([{ reading: "excerpt", heading: { number: "PLB-123" } }]));
  objects.set(prefix + "heading-0", heading);
  await expect(dceAction(projectId, { action: "open", id })).resolves.toMatchObject({ legacy: ["0"] });
  await expect(read(true)).resolves.toMatchObject({ signals: [{ reading: "excerpt", heading: { number: "PLB-123" } }] });
  expect(objects.has(prefix + "indices-0")).toBe(false);
  const enriched = await read(false);
  expect(enriched).toMatchObject({ signals: [{ heading: { source: "Cartouche", page: 1,
    title: "Synoptique plomberie", number: "PLB-123", revision: "C" } }] });
  expect(objects.get(prefix + "study-0")).toEqual(old);
  expect(objects.get(prefix + "heading-0")).toEqual(heading);
  expect(objects.has(prefix + "indices-0")).toBe(true);
  await expect(dceAction(projectId, { action: "open", id })).resolves.not.toHaveProperty("legacy");
  await expect(read(true)).resolves.toEqual(enriched);
  signalFailure.mockReturnValueOnce(true);
  await expect(read(true)).rejects.toThrow(/momentanément indisponible/);
});

it("upgrades old snapshots only on explicit resume and preserves choices, indexed sources and original bytes", async () => {
  const book = XLSX.utils.book_new();
  for (const name of ["Garde", "Notes", "Lot 21", "Lot 22"]) {
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(name === "Lot 22"
      ? [["Repère", "Désignation", "Qte"], ["V1", "Vanne", 5]] : [["Entête"]]), name);
  }
  const bytes = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
  const { projectId, id } = await storedOriginal("Liste.xlsx", bytes);
  const prefix = [...objects.keys()].find(key => key.endsWith("/manifests/" + id))!.split("manifests/")[0] + id + "/";
  const old = Buffer.from(JSON.stringify([{ reading: "empty", common: false, found: [] }]));
  objects.set(prefix + "signals/0", old);
  const selection = { lots: ["Lot 21"], decisions: ["keep"] };
  await dceAction(projectId, { action: "approve", id, selection, operation: randomUUID() });
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const handler = init?.method === "GET" ? GET : POST;
    return handler(new Request("http://localhost" + url, init), { params: Promise.resolve({ projectId }) });
  });
  try {
    const cached = await openDce(projectId, id);
    expect(cached).toMatchObject({ legacy: true, signals: [{ reading: "empty" }], choice: selection });
    expect(request.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
    const upgraded = await openDce(projectId, id, vi.fn());
    expect(upgraded.signals[0]).toMatchObject({ reading: "excerpt", study: { kind: "excel", total: 4, read: 4,
      lots: [{ number: "21", sheet: 2 }, { number: "22", sheet: 3 }],
      tables: [{ sheet: 3, label: "B", quantity: "C", header: 1 }] } });
    expect(upgraded.choice).toEqual(cached?.choice);
    expect(objects.get(prefix + "signals/0")).toEqual(old);
    expect(createAffaireIntakeUpload).not.toHaveBeenCalled();
    request.mockClear();
    expect(await openDce(projectId, id)).toEqual(upgraded);
    expect(request.mock.calls.every(([, options]) => options?.method === "GET")).toBe(true);
    expect(Buffer.from(await (await downloadDce(projectId, id, 0)).arrayBuffer())).toEqual(bytes);
  } finally { request.mockRestore(); }
});

it("rejects non-Office files and damaged archives in the Office reader", async () => {
  for (const name of ["dessin.pdf", "corrompu.xlsx", "corrompu.docx"]) {
    const get = await officeFixture(name, Buffer.from("incorrect"));
    expect((await get()).status).toBe(400);
  }
});

it("restricts automatic preview GETs to the inventory, saved selection and existing analysis", async () => {
  const projectId = randomUUID();
  const { id } = (await dceAction(projectId, { action: "begin", files })) as { id: string };
  // The original exists, so an accidental extraction would succeed and write a signal.
  await dceAction(projectId, { action: "part", id, index: 0, part: 0 }, file);
  const before = objects.size;
  const get = (query: string, header = true) =>
    GET(
      new Request("http://localhost/api/affaires/" + projectId + "/intake/dce?" + query, {
        headers: header ? { "X-MergeOne-DCE": "1" } : {},
      }),
      { params: Promise.resolve({ projectId }) },
    );
  expect((await get("preview=list", false)).status).toBe(400);
  expect((await get("preview=finish&id=" + id)).status).toBe(400);
  expect((await get("preview=read&index=0&cached=false&id=" + id)).status).toBe(404);
  expect(objects.size).toBe(before);
  const result = await get("preview=list");
  expect(result.headers.get("cache-control")).toContain("no-store");
  expect(await result.json()).toMatchObject({ ok: true, data: { ids: [id] } });
  expect(requireAffaireAccess).toHaveBeenLastCalledWith(projectId, "write");
  tenant = "b";
  expect(await (await get("preview=list")).json()).toMatchObject({ ok: true, data: { ids: [] } });
  expect((await get("preview=open&id=" + id)).status).toBe(404);
});

it("reopens cached signals in order without extracting anything in the background", async () => {
  const projectId = randomUUID();
  const all = Array.from({ length: 53 }, (_, i) => ({ ...files[1], path: "DCE/plan-" + i + ".nwd" }));
  const { id } = (await dceAction(projectId, { action: "begin", files: all })) as { id: string };
  await dceAction(projectId, { action: "part", id, index: 0, part: 0 }, file);
  const request = vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    if (init?.method === "GET") {
      return GET(new Request("http://localhost" + url, init), { params: Promise.resolve({ projectId }) });
    }
    const cmd = JSON.parse(String((init?.body as FormData).get("command")));
    const data = await dceAction(projectId, cmd);
    return Response.json({ ok: true, data });
  });
  try {
    const before = objects.size;
    expect(await previewDce(projectId, { preview: "list" })).toEqual({ ids: [id] });
    expect(await openDce(projectId, id)).toBeNull();
    expect(objects.size).toBe(before);
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "GET"]);
    const opened = await openDce(projectId, id, vi.fn());
    expect(opened.files).toEqual(all);
    expect(request.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(2);
    expect([...objects.keys()].filter((name) => name.includes("/signals/"))).toHaveLength(11);
    request.mockClear();
    expect(await openDce(projectId, id)).toEqual(opened);
    expect(request.mock.calls.map(([, options]) => options?.method)).toEqual(["GET", "GET", "GET"]);
    await expect(
      dceAction(projectId, { action: "read", id, index: 0, cached: true, pages: 11 }),
    ).rejects.toThrow();
  } finally {
    request.mockRestore();
  }
});

it("refuses a background refresh after the reader changes, before opening originals", async () => {
  const { projectId, id } = await storedOriginal("Plan.txt", Buffer.from("abc"));
  const read = { action: "read", id, index: 0, cached: false, expectedReader: "b".repeat(64) };
  await expect(dceAction(projectId, read)).rejects.toThrow("Le compte ou le dossier a changé");
  expect(downloads.filter(name => name.includes("/chunks/"))).toHaveLength(0);
});

it("groups only pages made of paths after inspecting the first five originals", async () => {
  const projectId = randomUUID();
  const all = Array.from({ length: 28 }, (_, i) =>
    ({ ...files[1], path: "Lot 08/Original-" + i + (i < 5 || i === 17 ? ".TXT" : ".dwg") }));
  const { id } = (await dceAction(projectId, { action: "begin", files: all })) as { id: string };
  await dceAction(projectId, { action: "part", id, index: 0, part: 0 }, file);
  const read = { action: "read", id, index: 0, cached: false };
  const page = await dceAction(projectId, { ...read, namePages: 10 });
  expect(page).toMatchObject({ files: all.slice(0, 15) });
  expect(downloads.filter(name => name.includes("/chunks/"))).toHaveLength(5);
  expect(await dceAction(projectId, { ...read, cached: true, pages: 3 })).toEqual(page);
  expect(await dceAction(projectId, { ...read, index: 15, namePages: 10 })).toMatchObject({ files: all.slice(15) });
  expect(downloads.filter(name => name.includes("/chunks/"))).toHaveLength(6);
  await expect(dceAction(projectId, { ...read, namePages: 11 })).rejects.toThrow();
  expect(await dceAction(projectId, { ...read, index: 5 })).toMatchObject({ files: all.slice(5, 10) });
});

it.each(["list", "read", "open"])("stops a closed %s preview at the current storage read", async preview => {
  const { projectId, id } = await storedOriginal("jeu.nwd", Buffer.from("abc"));
  await dceAction(projectId, { action: "read", id, index: 0, cached: false });
  const control = new AbortController();
  const request = new Request("http://localhost/?preview=" + preview + "&id=" + id + "&index=0&pages=1", {
    headers: { "X-MergeOne-DCE": "1" }, signal: control.signal,
  });
  const spy = preview === "read" ? readRecord : listFolder;
  spy.mockClear();
  spy.mockImplementationOnce(() => control.abort());
  const response = await GET(request, { params: Promise.resolve({ projectId }) });
  expect(spy).toHaveBeenCalledExactlyOnceWith(request.signal);
  expect(response.ok).toBe(false);
});

it("limits simultaneous choices, keeps the newest receipt on a tie and stops on close", async () => {
  const { projectId, id } = await storedOriginal("lot.nwd", Buffer.from("abc"));
  const root = [...objects.keys()].find(key => key.endsWith("/manifests/" + id))!.split("manifests/")[0] + id + "/";
  const receipt = (i: number) => i.toString(16).padStart(64, "0");
  for (let i = 0; i < 32; i++) {
    objects.set(root + "choices/" + receipt(i), Buffer.from(JSON.stringify({
      date: i === 9 || i === 21 ? "2026-03-24" : "2026-03-22", lots: ["Lot " + i], decisions: ["keep"],
    })));
  }
  readRecord.mockClear();
  const control = new AbortController();
  readRecord.mockImplementationOnce(() => { queueMicrotask(() => control.abort()); });
  const req = new Request("http://localhost/?preview=open&id=" + id, {
    headers: { "X-MergeOne-DCE": "1" }, signal: control.signal,
  });
  const closed = await GET(req, { params: Promise.resolve({ projectId }) });
  expect(closed.ok).toBe(false);
  expect(readRecord).toHaveBeenCalledTimes(10);
  expect(readRecord.mock.calls.every(([signal]) => signal === req.signal)).toBe(true);
  await expect(dceAction(projectId, { action: "open", id })).resolves.toMatchObject({
    choice: { receipt: receipt(21), lots: ["Lot 21"], decisions: ["keep"] },
  });
  // Still verify the current choice on every open, without re-reading all older ones.
  readRecord.mockClear();
  const open = () => dceAction(projectId, { action: "open", id });
  await expect(open()).resolves.toMatchObject({ choice: { receipt: receipt(21) } });
  expect(readRecord).toHaveBeenCalledTimes(1);
  objects.delete(root + "choices/" + receipt(31));
  objects.set(root + "choices/" + receipt(32), Buffer.from(JSON.stringify({
    date: "2026-03-26", lots: ["Nouveau"], decisions: ["keep"],
  })));
  await expect(open()).resolves.toMatchObject({ choice: { receipt: receipt(32), lots: ["Nouveau"] } });
  expect(readRecord).toHaveBeenCalledTimes(33);
  objects.set(root + "choices/" + receipt(32), Buffer.from("{"));
  await expect(open()).rejects.toThrow();
});

async function twoSelections() {
  const { id } = await begin();
  const root =
    [...objects.keys()].find((key) => key.endsWith("/manifests/" + id))!.split("manifests/")[0] + id + "/";
  const finish = (i: number) => {
    const receipt = String(i).repeat(64);
    objects.set(
      root + "choices/" + receipt,
      Buffer.from(
        JSON.stringify({
          date: "2026-01-02T00:00:00.000Z",
          decisions: i ? ["reference", "keep"] : ["keep", "reference"],
          lots: ["Lot " + i],
        }),
      ),
    );
    active.add("doc" + i);
    objects.set(root + "copies/" + receipt + "/" + i + "_doc" + i, Buffer.from("doc" + i));
    return () => dceAction("p", { action: "finish", id, receipt });
  };
  return [finish(0), finish(1)];
}

it("claims one shared revision before publishing concurrent disjoint selections", async () => {
  const [first, second] = await twoSelections();
  const results = await Promise.allSettled([first(), second()]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  expect([...objects.keys()].filter((k) => k.includes("/applied/"))).toHaveLength(1);
  expect(write).toHaveBeenCalledTimes(1);
  await second();
  await expect(first()).rejects.toThrow(/plus récente/);
  for (const value of metadata.values()) expect(value.dceScopes?.[0].lots).toEqual(["Lot 1"]);
});

it("includes a new working copy even if its tab lost the first revision slot", async () => {
  const [, second] = await twoSelections();
  const id = [...objects.keys()]
    .find((key) => key.includes("/manifests/"))!
    .split("/")
    .at(-1)!;
  metadata.set("doc0", { ...createEmptyAffaireIntakeExtractedMetadata(), dce: { id, index: 0 } });
  await second();
  expect(metadata.get("doc0")?.dceScopes?.[0].lots).toEqual(["Lot 1"]);
});

it("covers disjoint documents from an interrupted revision before the new scope is published", async () => {
  const [first, second] = await twoSelections();
  write.mockImplementationOnce(() => {
    throw Error("interrupted");
  });
  await expect(first()).rejects.toThrow("interrupted");
  await second();
  active.delete("doc1");
  expect(metadata.get("doc0")?.dceScopes?.[0].lots).toEqual(["Lot 1"]);
  await expect(first()).rejects.toThrow(/plus récente/);
});

it("checks project write access before any privileged read, including downloads", async () => {
  vi.mocked(requireAffaireAccess)
    .mockRejectedValueOnce(new Error("deny"))
    .mockRejectedValueOnce(new Error("deny"));
  await expect(dceAction("p", { action: "list" })).rejects.toThrow("deny");
  await expect(downloadDce("p", parts[0], 0)).rejects.toThrow("deny");
  expect(requireAffaireAccess).toHaveBeenCalledWith("p", "write");
  expect(createServiceRoleClient).not.toHaveBeenCalled();
});
it("isolates reading preferences across accounts and rejects invalid, stale or corrupt positions", async () => {
  const { id } = await begin();
  await dceAction("p", { action: "part", id, index: 0, part: 0 }, file);
  const open = async () => (await dceAction("p", { action: "open", id })) as { marks: { reader: string } };
  const first = await open();
  const marks = { reader: first.marks.reader, revision: 0, pinned: [0], read: [0], dismissed: [1], favorites: [0, 1] };
  const command = { action: "reading", id, marks };
  const access = await requireAffaireAccess("p", "write");
  const asOther = () => vi.mocked(requireAffaireAccess).mockResolvedValueOnce({
    ...access, context: { ...access.context, userId: "other" },
  });
  asOther();
  await expect(dceAction("p", command)).rejects.toThrow(/compte/);
  for (const invalid of [{ favorites: [2] }, { favorites: [0, 0] }, { read: [2] }, { read: [1, 0] }, { read: [1, 1] }, { dismissed: [0] }])
    await expect(dceAction("p", { ...command, marks: { ...marks, ...invalid } })).rejects.toThrow(/repères/);
  await expect(dceAction("p", command)).resolves.toEqual({ revision: 1 });
  await expect(dceAction("p", command)).resolves.toEqual({ revision: 1 });
  await expect(dceAction("p", { ...command, marks: { ...marks, read: [] } })).rejects.toThrow(/changé/);
  await expect(open()).resolves.toMatchObject({ marks: { ...marks, revision: 1 }, choice: null });
  asOther();
  await expect(open()).resolves.toMatchObject({ marks: { revision: 0, read: [], pinned: [], dismissed: [] } });
  const path = [...objects.keys()].find(key => key.includes("/reading/"))!;
  objects.set(path, Buffer.from(JSON.stringify({ ...marks, revision: 1, read: [2] })));
  await expect(open()).resolves.toMatchObject({ marks: null, reader: marks.reader, count: 2 });
  expect(write).not.toHaveBeenCalled();
});

it("keeps a partial classification on the deposit without creating an approval or copying anything", async () => {
  const { id } = await begin();
  const selection = { lots: ["Lot 23"], decisions: ["review", "reference"], confirmed: [] };
  const first = { action: "draft", id, revision: 0, receipt: null, selection };
  await expect(dceAction("p", first)).rejects.toThrow(/incomplet/);
  await dceAction("p", { action: "part", id, index: 0, part: 0 }, file);
  await expect(dceAction("p", first)).resolves.toEqual({ revision: 1 });
  await expect(dceAction("p", first)).resolves.toEqual({ revision: 1 });
  await expect(dceAction("p", { action: "open", id })).resolves.toMatchObject({
    choice: null, draft: { ...selection, revision: 1 },
  });
  const next = { ...selection, decisions: ["skip", "reference"], confirmed: [0] };
  await expect(dceAction("p", { ...first, revision: 1, selection: next })).resolves.toEqual({ revision: 2 });
  await expect(dceAction("p", first)).rejects.toThrow(/changé/);
  await expect(dceAction("p", { ...first, revision: 1 })).rejects.toThrow(/changé/);
  for (const invalid of [{ decisions: ["keep"] }, { decisions: ["review", "keep"] }, { confirmed: [2] }]) {
    await expect(dceAction("p", { ...first, revision: 2, selection: { ...next, ...invalid } })).rejects.toThrow();
  }
  await expect(dceAction("p", { action: "open", id })).resolves.toMatchObject({
    choice: null, draft: { ...next, revision: 2 },
  });
  await expect(dceAction("p", {
    action: "approve", id, operation: randomUUID(), selection: { lots: selection.lots, decisions: ["keep", "reference"] },
  })).rejects.toThrow(/tri a changé/);
  expect(createAffaireIntakeUpload).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect([...objects.keys()].some(path => /\/(choices|copies|applied)\//.test(path))).toBe(false);
  owner = "another";
  await expect(dceAction("p", first)).rejects.toThrow();
});

it("distinguishes an interrupted addition from a newer draft and rejects stale tabs", async () => {
  const { id } = await begin();
  await dceAction("p", { action: "part", id, index: 0, part: 0 }, file);
  const selection = { lots: ["Lot 23"], decisions: ["keep", "reference"] };
  const { receipt } = await dceAction("p", {
    action: "approve", id, selection, operation: randomUUID(),
  }) as { receipt: string };
  const draft = { ...selection, decisions: ["skip", "reference"], confirmed: [0] };
  const cmd = { action: "draft", id, revision: 0, selection: draft };
  await expect(dceAction("p", { ...cmd, receipt: null })).rejects.toThrow(/changé/);
  await dceAction("p", { ...cmd, receipt });
  await expect(dceAction("p", { action: "open", id })).resolves.toMatchObject({
    choice: { ...selection, receipt, finished: false }, draft: { ...draft, revision: 1 },
  });
  await expect(dceAction("p", { action: "copy", id, receipt, index: 0 })).rejects.toThrow(/tri a changé/);
  await expect(dceAction("p", { action: "finish", id, receipt })).rejects.toThrow(/tri a changé/);
  expect(createAffaireIntakeUpload).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
});

it("rechecks the triage after reconstructing the file and before publishing the final receipt", async () => {
  const { id } = await begin();
  await dceAction("p", { action: "part", id, index: 0, part: 0 }, file);
  const selection = { lots: ["Lot 23"], decisions: ["keep", "reference"] };
  const { receipt } = await dceAction("p", {
    action: "approve", id, selection, operation: randomUUID(),
  }) as { receipt: string };
  const change = (revision: number, decision: string) => dceAction("p", {
    action: "draft", id, receipt, revision,
    selection: { ...selection, decisions: [decision, "reference"], confirmed: [0] },
  });
  const copy = () => dceAction("p", { action: "copy", id, receipt, index: 0 });
  vi.mocked(releaseInterruptedAndFindDuplicateIntakeDocument).mockImplementationOnce(async () => {
    await change(0, "skip");
    return null;
  });
  await expect(copy()).rejects.toThrow(/tri a changé/);
  expect(createAffaireIntakeUpload).not.toHaveBeenCalled();
  expect([...objects.keys()].some(path => path.includes("/copies/"))).toBe(false);

  await change(1, "keep");
  active.add("doc");
  vi.mocked(releaseInterruptedAndFindDuplicateIntakeDocument)
    .mockResolvedValueOnce({ documentId: "doc", message: "duplicate" });
  await copy();
  uploadObject.mockImplementationOnce(async (path, bytes) => {
    expect(path).toContain("/revisions/");
    await change(2, "skip");
    return putObject(path, bytes);
  });
  await expect(dceAction("p", { action: "finish", id, receipt })).rejects.toThrow(/tri a changé/);
  expect([...objects.keys()].some(path => path.includes("/applied/"))).toBe(false);
});

it("binds bytes to company, project, owner and position and requires explicit approval", async () => {
  const { id } = await begin();
  const part = { action: "part", id, index: 0, part: 0 };
  await expect(dceAction("p", part, new File(["Lot 99 plomberie"], "x"))).rejects.toThrow();
  await expect(dceAction("p", { action: "open", id })).rejects.toThrow(/incomplet/);
  await dceAction("p", part, file);
  expect(await (await downloadDce("p", id, 1)).text()).toBe(await file.text());
  tenant = "b";
  await expect(downloadDce("p", id, 1)).rejects.toThrow();
  tenant = "a";
  owner = "other";
  await expect(downloadDce("p", id, 1)).rejects.toThrow();
  owner = "owner";
  await expect(downloadDce("q", id, 1)).rejects.toThrow();
  const approve = {
    action: "approve",
    id,
    operation: randomUUID(),
    selection: { lots: ["Plomberie"], decisions: ["keep", "reference"] },
  };
  await expect(
    dceAction("p", { ...approve, selection: { lots: [], decisions: ["keep", "keep"] } }),
  ).rejects.toThrow();
  const { receipt } = (await dceAction("p", approve)) as { receipt: string };
  await expect(dceAction("p", { action: "copy", id, receipt, index: 1 })).rejects.toThrow(/hors sélection/);
  expect(createAffaireIntakeUpload).not.toHaveBeenCalled();
  vi.mocked(createAffaireIntakeUpload).mockResolvedValueOnce({
    uploadId: "u",
    files: [
      {
        documentId: "d",
        status: "uploaded",
        rejectionReason: null,
        fileName: "note.txt",
        sizeBytes: file.size,
        mimeType: "text/plain",
      },
    ],
  });
  await dceAction("p", { action: "copy", id, receipt, index: 0 });
  active.add("d");
  expect(await dceAction("p", { action: "open", id })).toMatchObject({ choice: { done: ["0"] } });
  active.clear();
  expect(await dceAction("p", { action: "open", id })).toMatchObject({ choice: { done: [] } });
  await expect(dceAction("p", { action: "finish", id, receipt })).rejects.toThrow(/incomplet/);
  expect(await dceAction("p", { ...approve, operation: randomUUID() })).not.toEqual({ receipt });
});
