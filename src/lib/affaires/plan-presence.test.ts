import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";

import { hasStoredIntakePlan, hasStoredStandalonePlan, readStandalonePlanRowsByProject } from "@/lib/affaires/plan-presence";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
type PlanFile = { id: string; file_path: string; file_size_bytes: number; metadata: Record<string, unknown> | null; project_id: string };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

// PostgREST's `max_rows` (supabase/config.toml): a read without a range gets at most this many rows.
const MAX_ROWS = 1000;

/**
 * A real supabase-js client over a strict fake: the plan_files reads of the presence checks (each with exactly its
 * filters, paginated like PostgREST), `stored_object_sizes` and Storage `info`, answered from `stored`
 * (bucket → name → size); a name in `failing` answers `info` with a 500. Any other request, or a known one with
 * another filter, is recorded in `unexpected` and answered with a 400, so the check under test rejects at once.
 * Every request is logged as one line.
 */
function backend(input: { planFiles?: PlanFile[]; stored?: Record<string, Record<string, number>>; failing?: string[];
  rpc?: "deployed" | "missing" | "failing" }) {
  const planFiles = input.planFiles ?? [];
  const stored = input.stored ?? {};
  const log: string[] = [];
  const unexpected: string[] = [];
  const params = (url: URL) => Object.fromEntries([...url.searchParams].filter(([key]) => !["offset", "limit"].includes(key)));
  const page = (url: URL, rows: PlanFile[]) => {
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Math.min(Number(url.searchParams.get("limit") ?? MAX_ROWS), MAX_ROWS);
    const sorted = [...rows].sort((left, right) => left.id.localeCompare(right.id)).slice(offset, offset + limit);
    return json(sorted, 200, { "content-range": `${offset}-${offset + sorted.length - 1}/${rows.length}` });
  };
  const client = createClient("https://example.test", "test-key", { global: { fetch: async (request, init) => {
    const url = new URL(String(request));
    const method = init?.method ?? "GET";
    if (method === "GET" && url.pathname === "/rest/v1/plan_files") {
      const filters = params(url);
      const standalone = { select: "id,file_path,file_size_bytes,metadata,plan_sets!inner(project_id)", tenant_id: `eq.${TENANT_ID}`,
        "plan_sets.project_id": `eq.${PROJECT_ID}`, order: "id.asc" };
      if (JSON.stringify(filters) === JSON.stringify(standalone)) {
        log.push("read plan files of the affaire");
        return page(url, planFiles.filter((row) => row.project_id === PROJECT_ID));
      }
      const ids = /^in\.\((.*)\)$/.exec(filters["metadata->>intake_document_id"] ?? "")?.[1].split(",") ?? [];
      const copies = { select: "id,file_path,file_size_bytes,metadata,plan_sets!inner(project_id)", "plan_sets.project_id": `eq.${PROJECT_ID}`,
        metadata: 'cs.{"source":"affaire-intake"}', "metadata->>intake_document_id": `in.(${ids.join(",")})`, order: "id.asc" };
      if (ids.length > 0 && JSON.stringify(filters) === JSON.stringify(copies)) {
        log.push(`read working copies of ${ids.join(",")}`);
        return page(url, planFiles.filter((row) => row.project_id === PROJECT_ID && row.metadata?.source === "affaire-intake"
          && ids.includes(String(row.metadata?.intake_document_id))));
      }
    }
    if (method === "POST" && url.pathname === "/rest/v1/rpc/stored_object_sizes") {
      const body = JSON.parse(String(init?.body)) as { p_bucket: string; p_names: string[] };
      expect(Object.keys(body).sort()).toEqual(["p_bucket", "p_names"]);
      log.push(`sizes in ${body.p_bucket} of ${body.p_names.join(",")}`);
      if (input.rpc === "missing") return json({ code: "PGRST202", message: "Could not find the function", details: null, hint: null }, 404);
      if (input.rpc === "failing") return json({ code: "57014", message: "canceling statement due to statement timeout", details: null, hint: null }, 500);
      return json(body.p_names.filter((name) => name in (stored[body.p_bucket] ?? {}))
        .map((name) => ({ name, size: stored[body.p_bucket][name] })));
    }
    const info = /^\/storage\/v1\/object\/info\/([^/]+)\/(.+)$/.exec(url.pathname);
    if (method === "GET" && info) {
      const [bucket, name] = [info[1], decodeURIComponent(info[2])];
      log.push(`info ${bucket} ${name}`);
      if (input.failing?.includes(name)) return json({ statusCode: "500", error: "internal", message: "Storage backend unavailable" }, 500);
      return name in (stored[bucket] ?? {}) ? json({ name, size: stored[bucket][name] })
        : json({ statusCode: "404", error: "not_found", message: "Object not found" }, 400);
    }
    unexpected.push(`${method} ${url.pathname}${url.search}`);
    return json({ code: "FAKE_UNEXPECTED", message: "Request outside the presence checks", details: null, hint: null }, 400);
  } } });
  return { client: client as never, log, unexpected };
}

const file = (index: number, overrides: Partial<PlanFile> = {}): PlanFile => ({ id: `file-${String(index).padStart(4, "0")}`,
  file_path: `${TENANT_ID}/set/file-${index}/plan-${index}.pdf`, file_size_bytes: 9, metadata: null, project_id: PROJECT_ID, ...overrides });
const standalone = (fake: ReturnType<typeof backend>, rows?: PlanFile[]) =>
  hasStoredStandalonePlan({ supabase: fake.client, projectId: PROJECT_ID, tenantId: TENANT_ID, rows });

describe("hasStoredStandalonePlan", () => {
  it("asks the database once for every plan file of the affaire, and never Storage", async () => {
    for (const count of [1, 8, 40]) {
      const files = Array.from({ length: count }, (_, index) => file(index));
      const absent = backend({ planFiles: files });
      expect(await standalone(absent)).toBe(false);
      expect(absent.log).toEqual(["read plan files of the affaire", `sizes in plan-files of ${files.map((row) => row.file_path).join(",")}`]);
      const lastStored = backend({ planFiles: files, stored: { "plan-files": { [files[count - 1].file_path]: 9 } } });
      expect(await standalone(lastStored)).toBe(true);
      expect(lastStored.log).toHaveLength(2);
    }
  });

  it("counts only a file stored with its declared size, outside intake copies and pending cleanups", async () => {
    const files = [
      file(1, { metadata: { source: "affaire-intake" } }),
      file(2, { metadata: { intake_cleanup_pending: true } }),
      file(3, { file_size_bytes: 0 }),
      file(4),
      file(5),
    ];
    const stored = Object.fromEntries(files.map((row) => [row.file_path, row.file_size_bytes]));
    stored[files[3].file_path] = 4;
    const truncated = backend({ planFiles: files.slice(0, 4), stored: { "plan-files": stored } });
    expect(await standalone(truncated)).toBe(false);
    expect(truncated.log).toEqual(["read plan files of the affaire", `sizes in plan-files of ${files[3].file_path}`]);
    expect(await standalone(backend({ planFiles: files, stored: { "plan-files": stored } }))).toBe(true);
  });

  it("uses the rows of a portfolio read without reading them again", async () => {
    const rows = [file(1), file(2)];
    const fake = backend({ stored: { "plan-files": { [rows[1].file_path]: 9 } } });
    expect(await standalone(fake, rows)).toBe(true);
    expect(fake.log).toEqual([`sizes in plan-files of ${rows[0].file_path},${rows[1].file_path}`]);
    const none = backend({});
    expect(await standalone(none, [])).toBe(false);
    expect(none.log).toEqual([]);
  });

  it("splits a long list of files into requests of 200 names", async () => {
    const rows = Array.from({ length: 450 }, (_, index) => file(index));
    const fake = backend({ stored: { "plan-files": { [rows[449].file_path]: 9 } } });
    expect(await standalone(fake, rows)).toBe(true);
    expect(fake.log.map((line) => line.split(",").length)).toEqual([200, 200, 50]);
  });

  it("asks Storage file by file while the database function is not deployed", async () => {
    const rows = [file(1), file(2), file(3)];
    const fake = backend({ rpc: "missing", stored: { "plan-files": { [rows[0].file_path]: 4, [rows[2].file_path]: 9 } } });
    expect(await standalone(fake, rows)).toBe(true);
    expect(fake.log).toEqual([`sizes in plan-files of ${rows.map((row) => row.file_path).join(",")}`,
      ...rows.map((row) => `info plan-files ${row.file_path}`)]);
    expect(await standalone(backend({ rpc: "missing", stored: { "plan-files": { [rows[0].file_path]: 4 } } }), rows)).toBe(false);
  });

  it("stops at the first complete file while asking Storage file by file, as the per-file checks did", async () => {
    const rows = Array.from({ length: 40 }, (_, index) => file(index));
    const fake = backend({ rpc: "missing", stored: { "plan-files": { [rows[0].file_path]: 9, [rows[39].file_path]: 9 } } });
    expect(await standalone(fake, rows)).toBe(true);
    expect(fake.log.filter((line) => line.startsWith("info "))).toEqual([`info plan-files ${rows[0].file_path}`]);
  });

  it("keeps an answer found before a later Storage failure, and fails on one before any match", async () => {
    const rows = [file(1), file(2), file(3)];
    const stored = { "plan-files": { [rows[1].file_path]: 9 } };
    expect(await standalone(backend({ rpc: "missing", stored, failing: [rows[2].file_path] }), rows)).toBe(true);
    await expect(standalone(backend({ rpc: "missing", stored, failing: [rows[0].file_path] }), rows)).rejects
      .toMatchObject({ status: 500, message: "Impossible de vérifier le stockage des plans." });
    // The same for names outside the batch, which always go through Storage (non-ASCII ones still resolve there).
    const rewritten = rows.map((row, index) => ({ ...row, file_path: `${TENANT_ID}/set/file-${index}/plané-${index}.pdf` }));
    const answered = backend({ stored: { "plan-files": { [rewritten[1].file_path]: 9 } }, failing: [rewritten[2].file_path] });
    expect(await standalone(answered, rewritten)).toBe(true);
    expect(answered.log.filter((line) => line.startsWith("info "))).toHaveLength(2);
  });

  it("fails on any other database error rather than reporting no plan", async () => {
    await expect(standalone(backend({ rpc: "failing" }), [file(1)])).rejects
      .toMatchObject({ status: 500, message: "Impossible de vérifier le stockage des plans." });
  });

  it("keeps a Storage call for a name the info URL would rewrite", async () => {
    const plain = file(1);
    const rewritten = [`${TENANT_ID}/set/file-2/plan #2.pdf`, `/${TENANT_ID}/set/file-3/plan.pdf`, `${TENANT_ID}/set/../file-4/plan.pdf`,
      `${TENANT_ID}/set/file-5/plan.pdf `, `${TENANT_ID}/set/file-6/plan?v=2.pdf`, `${TENANT_ID}/set/file-7/plan%41.pdf`,
      `${TENANT_ID}/set/file-8/plané.pdf`].map((filePath, index) => file(index + 2, { file_path: filePath }));
    const fake = backend({ stored: { "plan-files": { [rewritten[6].file_path]: 9 } } });
    expect(await standalone(fake, [plain, ...rewritten])).toBe(true);
    // The log shows the key Storage receives: the URL rewrote most of these names, which is why they keep `info`.
    expect(fake.log[0]).toBe(`sizes in plan-files of ${plain.file_path}`);
    expect(fake.log.slice(1).map((line) => line.startsWith("info plan-files "))).toEqual(rewritten.map(() => true));
  });

  it("skips the Storage calls of rewritten names once the batch found a stored plan", async () => {
    const plain = file(1);
    const rewritten = file(2, { file_path: `${TENANT_ID}/set/file-2/plané.pdf` });
    const fake = backend({ stored: { "plan-files": { [plain.file_path]: 9, [rewritten.file_path]: 9 } } });
    expect(await standalone(fake, [rewritten, plain])).toBe(true);
    expect(fake.log).toEqual([`sizes in plan-files of ${plain.file_path}`]);
  });
});

describe("hasStoredIntakePlan", () => {
  const piece = (index: number, size = 9) => ({ id: `doc-${index}`, storage_path: `${TENANT_ID}/${PROJECT_ID}/upload/doc-${index}/plan.pdf`,
    size_bytes: size });
  const drive = (index: number, generation = "generation-1") => ({ id: `drive-doc-${index}`, storage_path: null, size_bytes: 5,
    source_provider: "google_drive", drive_file_id: `drive-file-${index}`, plan_copy_generation: generation });
  const copy = (index: number, overrides: { size?: number; generation?: string; pending?: boolean; projectId?: string } = {}): PlanFile => ({
    id: `copy-${index}`, file_path: `${TENANT_ID}/set/copy-${index}/plan.pdf`, file_size_bytes: overrides.size ?? 9,
    project_id: overrides.projectId ?? PROJECT_ID, metadata: { source: "affaire-intake", intake_document_id: `drive-doc-${index}`,
      intake_drive_file_id: `drive-file-${index}`, intake_generation: overrides.generation ?? "generation-1",
      ...(overrides.pending ? { intake_cleanup_pending: true } : {}) } });
  // The caller may read the dossier without takeoff rights: its client never reads plan copies.
  const check = (reader: ReturnType<typeof backend>, server: ReturnType<typeof backend>, documents: Parameters<typeof hasStoredIntakePlan>[0]["documents"]) =>
    hasStoredIntakePlan({ supabase: reader.client, serverClient: () => server.client, projectId: PROJECT_ID, documents });

  it("asks the database once for the dossier's stored plans, with the caller's client", async () => {
    const documents = [piece(1), piece(2, 0), piece(3), piece(4)];
    const reader = backend({ stored: { "affaire-intake": { [documents[0].storage_path]: 4, [documents[3].storage_path]: 9 } } });
    const server = backend({});
    expect(await check(reader, server, documents)).toBe(true);
    expect(reader.log).toEqual([`sizes in affaire-intake of ${[documents[0], documents[2], documents[3]].map((row) => row.storage_path).join(",")}`]);
    expect(server.log).toEqual([]);
    const truncated = backend({ stored: { "affaire-intake": { [documents[0].storage_path]: 4 } } });
    expect(await check(truncated, backend({}), documents)).toBe(false);
  });

  it("counts a Drive plan through its complete working copy of the current generation, in one read and one size request", async () => {
    const documents = [drive(1), drive(2), drive(3), drive(4, "generation-2"), drive(5), drive(6)];
    const copies = [copy(1, { size: 9 }), copy(2, { pending: true }), copy(3, { projectId: "another-affaire" }), copy(4), copy(5, { size: 9 }),
      copy(6)];
    const stored = { "plan-files": { [copies[0].file_path]: 4, [copies[1].file_path]: 9, [copies[2].file_path]: 9, [copies[3].file_path]: 9,
      [copies[4].file_path]: 9 } };
    const server = backend({ planFiles: copies, stored });
    await expect(check(backend({}), server, documents)).resolves.toBe(true);
    expect(server.unexpected).toEqual([]);
    expect(server.log).toEqual([`read working copies of ${documents.map((row) => row.id).join(",")}`,
      `sizes in plan-files of ${[copies[0], copies[4], copies[5]].map((row) => row.file_path).join(",")}`]);
    // Without the complete copy of document 5: a truncated copy, a pending cleanup, another affaire, another generation, no bytes.
    expect(await check(backend({}), backend({ planFiles: copies.filter((row) => row.id !== "copy-5"), stored }), documents)).toBe(false);
  });

  it("reads the copies of many Drive plans in bounded chunks of ids", async () => {
    const documents = Array.from({ length: 400 }, (_, index) => drive(index));
    const last = copy(399);
    const server = backend({ planFiles: [last], stored: { "plan-files": { [last.file_path]: 9 } } });
    await expect(check(backend({}), server, documents)).resolves.toBe(true);
    const reads = server.log.filter((line) => line.startsWith("read working copies of "));
    expect(reads.map((line) => line.split(",").length)).toEqual([150, 150, 100]);
  });

  it("reads every page of copies, so the complete one is found after more rows than the API returns at once", async () => {
    const document = drive(1, "generation-current");
    // Earlier generations and pending cleanups of the same document come first in id order; the complete current copy last.
    const stale = Array.from({ length: MAX_ROWS + 100 }, (_, index) => ({ ...copy(1, { generation: `generation-${index}` }),
      id: `copy-${String(index).padStart(5, "0")}`, file_path: `${TENANT_ID}/set/stale-${index}/plan.pdf` }));
    const current = { ...copy(1, { generation: "generation-current" }), id: "copy-zzzzz", file_path: `${TENANT_ID}/set/current/plan.pdf` };
    const server = backend({ planFiles: [...stale, current], stored: { "plan-files": { [current.file_path]: 9 } } });
    await expect(check(backend({}), server, [document])).resolves.toBe(true);
    expect(server.log.at(-1)).toBe(`sizes in plan-files of ${current.file_path}`);
  });

  it("does not read Drive copies once a stored plan answers", async () => {
    const documents = [drive(1), piece(2)];
    const server = backend({ planFiles: [copy(1)] });
    expect(await check(backend({ stored: { "affaire-intake": { [documents[1].storage_path!]: 9 } } }), server, documents)).toBe(true);
    expect(server.log).toEqual([]);
  });
});

describe("standalone plan files of a portfolio", () => {
  const TENANT_ID = "22222222-2222-4222-8222-222222222222";
  const planFile = (id: string, projectId: string, overrides: Record<string, unknown> = {}) => ({
    id, tenant_id: TENANT_ID, file_path: `${projectId}/${id}.pdf`, file_size_bytes: 9, metadata: null,
    plan_sets: { project_id: projectId }, ...overrides,
  });
  const files = [
    planFile("file-a1", "project-a"),
    planFile("file-b1", "project-b", { metadata: { source: "affaire-intake" } }),
    planFile("file-b2", "project-b"),
    planFile("file-c1", "project-c", { tenant_id: "another-tenant" }),
    planFile("file-d1", "project-d"),
  ];
  // The embedded filter on the plan set, which the generic fixture does not express.
  const api = () => createInMemoryRestApi({ plan_files: files }, { plan_files: (url, rows) => {
    const projects = url.searchParams.get("plan_sets.project_id")!;
    const wanted = projects.startsWith("in.(") ? projects.slice(4, -1).split(",") : [projects.slice(3)];
    return rows.filter((row) => `eq.${row.tenant_id}` === url.searchParams.get("tenant_id")
      && wanted.includes((row.plan_sets as { project_id: string }).project_id));
  } });

  it("reads the plan files of every requested affaire of the tenant in one request, grouped by affaire", async () => {
    const { client, requests } = api();

    const rows = await readStandalonePlanRowsByProject({
      supabase: client as never, tenantId: TENANT_ID, projectIds: ["project-a", "project-b", "project-c", "project-e"],
    });

    expect(requests).toHaveLength(1);
    expect(Object.fromEntries([...rows].map(([projectId, group]) => [projectId, group.map((row) => row.id)])))
      .toEqual({ "project-a": ["file-a1"], "project-b": ["file-b1", "file-b2"] });
  });
});
