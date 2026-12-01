import { randomUUID } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { AFFAIRE_INTAKE_BUCKET } from "@/lib/affaires/intake";
import { hasStoredIntakePlan, hasStoredStandalonePlan } from "@/lib/affaires/plan-presence";
import { internalError, mapSupabaseError } from "@/lib/http/api-response";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { readAllRows } from "@/lib/supabase/read-all";
import type { Database } from "@/types/database";
import { assertLoopbackSupabaseUrl } from "@/test/local-supabase-ci";

// Run by `npm run db:ci:local` on its migrated stack (DATABASE_INTEGRATION_TEST_FILES, phase « run database integration
// tests »), which fails unless every test here ran and passed. Fixtures are fictional and live only in that stack.
const ENABLED = process.env.MERGEONE_TEST_PLAN_PRESENCE_PARITY === "1";

type Client = SupabaseClient<Database>;
type Calls = { storage: number; rpc: number };

// ---- The per-file checks as they were before stored_object_sizes (origin/main 00d735b89), verbatim but renamed:
// the oracle every answer is compared with.
type StandalonePlanRow = { file_path: string; file_size_bytes: number; metadata: Record<string, unknown> | null };
const STANDALONE_PLAN_SELECT = "id, file_path, file_size_bytes, metadata, plan_sets!inner(project_id)";
async function legacyHasStoredStandalonePlan(input: { supabase: Client; projectId: string; tenantId: string;
  rows?: readonly StandalonePlanRow[] }) {
  let rows = input.rows;
  if (!rows) {
    const { data, error } = await readAllRows(() => input.supabase
      .from("plan_files")
      .select(STANDALONE_PLAN_SELECT as never, { count: "exact" })
      .eq("tenant_id", input.tenantId)
      .eq("plan_sets.project_id", input.projectId));
    if (error) throw mapSupabaseError(error, "Impossible de vérifier les plans de l'affaire.");
    rows = (data ?? []) as unknown as StandalonePlanRow[];
  }
  for (const row of rows) {
    if (row.metadata?.source === "affaire-intake" || row.metadata?.intake_cleanup_pending === true) continue;
    const { data: object, error: storageError } = await input.supabase.storage
      .from(PLAN_FILES_BUCKET).info(row.file_path);
    if (storageError) {
      const status = Number(storageError.statusCode ?? storageError.status);
      if (status === 400 || status === 404) continue;
      throw internalError("Impossible de vérifier le stockage des plans.", storageError);
    }
    if (object && object.size === row.file_size_bytes && row.file_size_bytes > 0) return true;
  }
  return false;
}
type IntakePlanDocument = { id?: string; storage_path: string | null; size_bytes: number;
  source_provider?: string | null; drive_file_id?: string | null; plan_copy_generation?: string | null };
async function legacyHasDrivePlanWorkingCopy(supabase: Client, projectId: string, document: IntakePlanDocument) {
  if (!document.id || !document.drive_file_id || !document.plan_copy_generation) return false;
  const { data, error } = await supabase.from("plan_files")
    .select("file_path, file_size_bytes, metadata, plan_sets!inner(project_id)" as never)
    .eq("plan_sets.project_id", projectId)
    .contains("metadata", { source: "affaire-intake", intake_document_id: document.id, intake_drive_file_id: document.drive_file_id,
      intake_generation: document.plan_copy_generation } as never);
  if (error) throw mapSupabaseError(error, "Impossible de vérifier la copie de travail du plan Drive.");
  for (const row of (data ?? []) as unknown as Array<{ file_path: string; file_size_bytes: number; metadata: Record<string, unknown> | null }>) {
    if (row.metadata?.intake_cleanup_pending === true || row.file_size_bytes <= 0) continue;
    const { data: object, error: storageError } = await supabase.storage.from(PLAN_FILES_BUCKET).info(row.file_path);
    if (storageError) {
      const status = Number(storageError.statusCode ?? storageError.status);
      if (status === 400 || status === 404) continue;
      throw internalError("Impossible de vérifier le stockage des plans.", storageError);
    }
    if (object && object.size === row.file_size_bytes) return true;
  }
  return false;
}
async function legacyHasStoredIntakePlan(input: { supabase: Client; serverClient: () => Client; projectId: string;
  documents: IntakePlanDocument[] }) {
  for (const document of input.documents) {
    if (document.source_provider === "google_drive" && !document.storage_path) {
      if (await legacyHasDrivePlanWorkingCopy(input.serverClient(), input.projectId, document)) return true;
      continue;
    }
    if (!document.storage_path || document.size_bytes <= 0) continue;
    const { data: object, error } = await input.supabase.storage
      .from(AFFAIRE_INTAKE_BUCKET).info(document.storage_path);
    if (error) {
      const status = Number(error.statusCode ?? error.status);
      if (status === 400 || status === 404) continue;
      throw internalError("Impossible de vérifier le stockage des plans du dossier.", error);
    }
    if (object && object.size === document.size_bytes) return true;
  }
  return false;
}
// ---- End of the oracle.

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};
const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

/** A client whose Storage and stored_object_sizes requests are counted. */
function countedClient(key: string, calls: Calls, accessToken?: string) {
  return createClient<Database>(env("NEXT_PUBLIC_SUPABASE_URL"), key, { ...clientOptions, global: {
    ...(accessToken ? { headers: { Authorization: `Bearer ${accessToken}` } } : {}),
    fetch: (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path.startsWith("/storage/v1/")) calls.storage += 1;
      if (path === "/rest/v1/rpc/stored_object_sizes") calls.rpc += 1;
      return fetch(input, init);
    },
  } });
}

const must = <T,>(result: { data: T; error: unknown }, what: string) => {
  if (result.error) throw new Error(`${what}: ${JSON.stringify(result.error)}`);
  return result.data;
};

describe.runIf(ENABLED)("plan presence through stored_object_sizes, against per-file Storage info", () => {
  let service: Client;
  const calls: Calls = { storage: 0, rpc: 0 };
  let counted: { service: Client; member: Client };
  const members: Record<"a" | "b", { userId: string; tenantId: string; accessToken: string }> = {} as never;

  async function signUp(tag: string) {
    const email = `plan-presence-${tag}-${randomUUID()}@example.test`;
    const password = `Fictif-${randomUUID()}-A1!`;
    const created = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error) throw new Error(`create user: ${created.error.code ?? created.error.status}`);
    const session = createClient<Database>(env("NEXT_PUBLIC_SUPABASE_URL"), env("NEXT_PUBLIC_SUPABASE_ANON_KEY"), clientOptions);
    const signedIn = await session.auth.signInWithPassword({ email, password });
    if (signedIn.error) throw new Error(`sign in: ${signedIn.error.code ?? signedIn.error.status}`);
    const membership = must(await service.from("tenant_memberships").select("tenant_id").eq("user_id", created.data.user.id).single(),
      "membership")!;
    return { userId: created.data.user.id, tenantId: membership.tenant_id, accessToken: signedIn.data.session.access_token };
  }

  async function project(owner: "a" | "b") {
    const id = randomUUID();
    must(await service.from("estimate_projects").insert({ id, tenant_id: members[owner].tenantId, user_id: members[owner].userId,
      name: "Affaire fictive" } as never), "project");
    return id;
  }

  async function planSet(owner: "a" | "b", projectId: string) {
    const id = randomUUID();
    must(await service.from("plan_sets").insert({ id, tenant_id: members[owner].tenantId, project_id: projectId,
      name: "Jeu de plans fictif" } as never), "plan set");
    return id;
  }

  async function upload(bucket: string, path: string, bytes: number) {
    must(await service.storage.from(bucket).upload(path, new Blob([new Uint8Array(bytes)], { type: "application/pdf" })), "upload");
  }

  /** A plan file row of `size` bytes, its object holding `stored` bytes (none when null). */
  async function planFile(owner: "a" | "b", setId: string, input: { size: number; stored: number | null; name?: string;
    metadata?: Record<string, unknown> }) {
    const id = randomUUID();
    const fileName = input.name ?? `plan-${id.slice(0, 8)}.pdf`;
    const path = `${members[owner].tenantId}/${setId}/${id}/${fileName}`;
    must(await service.from("plan_files").insert({ id, tenant_id: members[owner].tenantId, plan_set_id: setId, file_path: path,
      file_name: fileName, file_type: "application/pdf", file_size_bytes: input.size, metadata: input.metadata ?? {} } as never), "plan file");
    if (input.stored !== null) await upload(PLAN_FILES_BUCKET, path, input.stored);
    return { id, file_path: path, file_size_bytes: input.size, metadata: input.metadata ?? {} };
  }

  async function intakeDocument(owner: "a" | "b", projectId: string, uploadId: string, input: { size: number; stored: number | null }) {
    const id = randomUUID();
    const path = `${members[owner].tenantId}/${projectId}/${uploadId}/${id}/plan-dossier.pdf`;
    must(await service.from("affaire_intake_documents").insert({ id, tenant_id: members[owner].tenantId, project_id: projectId,
      upload_id: uploadId, file_name: "plan-dossier.pdf", mime_type: "application/pdf", storage_path: path, size_bytes: input.size,
      upload_status: "uploaded", classification_status: "classified", document_kind: "plans" } as never), "intake document");
    if (input.stored !== null) await upload(AFFAIRE_INTAKE_BUCKET, path, input.stored);
    return { id, storage_path: path, size_bytes: input.size };
  }

  async function intakeUpload(owner: "a" | "b", projectId: string) {
    const id = randomUUID();
    must(await service.from("affaire_intake_uploads").insert({ id, tenant_id: members[owner].tenantId, project_id: projectId,
      created_by: members[owner].userId, status: "ready" } as never), "intake upload");
    return id;
  }

  /** Runs one check through the new code and the oracle; returns the new answer and the new code's requests. */
  async function compare(check: (clients: { service: Client; member: Client }) => Promise<boolean>,
    oracle: (clients: { service: Client; member: Client }) => Promise<boolean>) {
    const expected = await oracle({ service, member: memberClient("a") });
    calls.storage = 0;
    calls.rpc = 0;
    const answer = await check(counted);
    return { answer, expected, storage: calls.storage, rpc: calls.rpc };
  }

  const memberClient = (owner: "a" | "b") => createClient<Database>(env("NEXT_PUBLIC_SUPABASE_URL"), env("NEXT_PUBLIC_SUPABASE_ANON_KEY"),
    { ...clientOptions, global: { headers: { Authorization: `Bearer ${members[owner].accessToken}` } } });

  beforeAll(async () => {
    assertLoopbackSupabaseUrl(env("NEXT_PUBLIC_SUPABASE_URL"));
    service = createClient<Database>(env("NEXT_PUBLIC_SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), clientOptions);
    members.a = await signUp("a");
    members.b = await signUp("b");
    counted = {
      service: countedClient(env("SUPABASE_SERVICE_ROLE_KEY"), calls),
      member: countedClient(env("NEXT_PUBLIC_SUPABASE_ANON_KEY"), calls, members.a.accessToken),
    };
  }, 60_000);

  it("answers as per-file info for every kind of standalone plan file, for the server and for a member", async () => {
    const otherTenantSet = await planSet("b", await project("b"));
    const otherTenantFile = await planFile("b", otherTenantSet, { size: 9, stored: 9 });
    // An object of the member's tenant that no plan file names: the bucket policy refuses it to the member.
    const ownSet = await planSet("a", await project("a"));
    const unnamed = { file_path: `${members.a.tenantId}/${ownSet}/${randomUUID()}/plan-orphelin.pdf`, file_size_bytes: 9, metadata: null };
    await upload(PLAN_FILES_BUCKET, unnamed.file_path, 9);

    const fixtures: Array<{ kind: string; files: Array<{ size: number; stored: number | null; name?: string;
      metadata?: Record<string, unknown> }>; rows?: StandalonePlanRow[]; given?: Record<string, unknown>; server: boolean;
      member: boolean }> = [
      { kind: "present with the expected size", files: [{ size: 9, stored: 9 }], server: true, member: true },
      { kind: "absent", files: [{ size: 9, stored: null }], server: false, member: false },
      { kind: "present with another size", files: [{ size: 9, stored: 4 }], server: false, member: false },
      { kind: "present with zero bytes", files: [{ size: 9, stored: 0 }], server: false, member: false },
      // The database admits these rows only with a live dossier source: they come here as a portfolio read hands them over.
      { kind: "intake-sourced copy, skipped", files: [{ size: 9, stored: 9 }], given: { source: "affaire-intake" }, server: false, member: false },
      { kind: "cleanup pending, skipped", files: [{ size: 9, stored: 9 }], given: { intake_cleanup_pending: true }, server: false, member: false },
      { kind: "a name with spaces and punctuation", files: [{ size: 9, stored: 9, name: "Plan R+1 (indice B) & coupe d'angle.pdf" }],
        server: true, member: true },
      { kind: "first files missing, the last one complete", files: [{ size: 9, stored: null }, { size: 9, stored: 4 }, { size: 9, stored: 9 }],
        server: true, member: true },
      { kind: "another tenant's file", files: [], rows: [otherTenantFile], server: true, member: false },
      { kind: "an object no plan file names", files: [], rows: [unnamed], server: true, member: false },
    ];
    for (const fixture of fixtures) {
      const projectId = await project("a");
      const setId = await planSet("a", projectId);
      const created = [];
      for (const file of fixture.files) created.push(await planFile("a", setId, file));
      const tenantId = members.a.tenantId;
      for (const who of ["server", "member"] as const) {
        // Rows given as a portfolio read hands them over; otherwise the check reads its own.
        const given = fixture.rows ?? (fixture.given ? created.map((row) => ({ ...row, metadata: fixture.given! })) : undefined);
        const result = await compare(
          (clients) => hasStoredStandalonePlan({ supabase: who === "server" ? clients.service : clients.member, projectId, tenantId, rows: given }),
          (clients) => legacyHasStoredStandalonePlan({ supabase: who === "server" ? clients.service : clients.member, projectId, tenantId, rows: given }),
        );
        expect({ kind: fixture.kind, who, answer: result.answer, expected: result.expected })
          .toEqual({ kind: fixture.kind, who, answer: fixture[who], expected: fixture[who] });
        expect({ kind: fixture.kind, who, storage: result.storage, rpc: result.rpc })
          .toEqual({ kind: fixture.kind, who, storage: 0, rpc: fixture.kind.endsWith("skipped") ? 0 : 1 });
      }
    }
  }, 120_000);

  it("answers as per-file info for dossier plans and Drive working copies", async () => {
    const projectId = await project("a");
    const uploadId = await intakeUpload("a", projectId);
    const complete = await intakeDocument("a", projectId, uploadId, { size: 9, stored: 9 });
    const truncated = await intakeDocument("a", projectId, uploadId, { size: 9, stored: 4 });
    const missing = await intakeDocument("a", projectId, uploadId, { size: 9, stored: null });
    const empty = { ...await intakeDocument("a", projectId, uploadId, { size: 9, stored: 9 }), size_bytes: 0 };
    const otherProject = await project("b");
    const otherTenant = await intakeDocument("b", otherProject, await intakeUpload("b", otherProject), { size: 9, stored: 9 });

    // Drive plans: classified links of a fictional Google account, each with its métré working copy.
    const connectionId = must(await service.rpc("save_google_drive_connection", { p_tenant_id: members.a.tenantId,
      p_user_id: members.a.userId, p_google_account_id: `account-${randomUUID()}`, p_email: "drive-fictif@example.test",
      p_display_name: "Compte fictif", p_refresh_token_ciphertext: "v1.aaaa.bbbb.cccc" } as never), "Drive connection") as unknown as string;
    const copySet = await planSet("a", projectId);
    const otherAffaireSet = await planSet("a", await project("a"));
    const drivePlan = async (copy: { stored: number; cleanupPending?: boolean; setId?: string }) => {
      const id = randomUUID();
      const driveFileId = `drive-${id.slice(0, 8)}`;
      must(await service.from("affaire_intake_documents").insert({ id, tenant_id: members.a.tenantId, project_id: projectId,
        upload_id: uploadId, created_by: members.a.userId, file_name: "plan-drive.pdf", mime_type: "application/pdf", size_bytes: 9,
        upload_status: "uploaded", source_provider: "google_drive", drive_connection_id: connectionId, drive_file_id: driveFileId } as never),
      "Drive document");
      const classified = must(await service.from("affaire_intake_documents").update({ classification_status: "classified",
        document_kind: "plans", classified_at: new Date().toISOString() } as never).eq("id", id).select("plan_copy_generation").single(),
      "Drive classification") as { plan_copy_generation: string };
      const document = { id, storage_path: null, size_bytes: 9, source_provider: "google_drive", drive_file_id: driveFileId,
        plan_copy_generation: classified.plan_copy_generation };
      const file = await planFile("a", copy.setId ?? copySet, { size: 9, stored: copy.stored, metadata: { source: "affaire-intake",
        intake_document_id: id, intake_storage_path: null, intake_drive_file_id: driveFileId, intake_generation: document.plan_copy_generation } });
      if (copy.cleanupPending) {
        // Reclassified since: a new generation, the copy awaits its cleanup, the caller still holds the previous document.
        must(await service.from("affaire_intake_documents").update({ classified_at: new Date(Date.now() + 1000).toISOString() } as never)
          .eq("id", id), "reclassification");
        must(await service.from("plan_files").update({ metadata: { ...file.metadata, intake_cleanup_pending: true } } as never)
          .eq("id", file.id), "cleanup pending");
      }
      return document;
    };
    const linked = await drivePlan({ stored: 9 });
    // The dossier moved to a new generation of the Drive file: the copy is of the previous one.
    const stale = { ...await drivePlan({ stored: 9 }), plan_copy_generation: randomUUID() };
    const pending = await drivePlan({ stored: 9, cleanupPending: true });
    // A complete copy of the current generation, filed in another affaire of the tenant: it is not this affaire's plan.
    const elsewhere = await drivePlan({ stored: 9, setId: otherAffaireSet });
    const short = await drivePlan({ stored: 4 });

    const fixtures: Array<{ kind: string; documents: IntakePlanDocument[]; present: boolean; rpc: number }> = [
      { kind: "stored with the expected size", documents: [complete], present: true, rpc: 1 },
      { kind: "stored with another size", documents: [truncated], present: false, rpc: 1 },
      { kind: "absent", documents: [missing], present: false, rpc: 1 },
      { kind: "declared empty, skipped", documents: [empty], present: false, rpc: 0 },
      { kind: "another tenant's piece", documents: [otherTenant], present: false, rpc: 1 },
      { kind: "missing pieces, then a complete one", documents: [missing, truncated, complete], present: true, rpc: 1 },
      { kind: "Drive plan with its complete working copy", documents: [linked], present: true, rpc: 1 },
      { kind: "Drive plan whose copy is of another generation", documents: [stale], present: false, rpc: 0 },
      { kind: "Drive plan whose copy awaits cleanup", documents: [pending], present: false, rpc: 0 },
      { kind: "Drive plan whose copy is truncated", documents: [short], present: false, rpc: 1 },
      { kind: "Drive plan whose only complete copy is in another affaire", documents: [elsewhere], present: false, rpc: 0 },
      { kind: "missing piece and incomplete Drive plans, then a complete Drive plan", documents: [missing, stale, short, linked],
        present: true, rpc: 2 },
    ];
    for (const fixture of fixtures) {
      const result = await compare(
        (clients) => hasStoredIntakePlan({ supabase: clients.member, serverClient: () => clients.service, projectId, documents: fixture.documents }),
        (clients) => legacyHasStoredIntakePlan({ supabase: clients.member, serverClient: () => clients.service, projectId, documents: fixture.documents }),
      );
      expect({ kind: fixture.kind, answer: result.answer, expected: result.expected })
        .toEqual({ kind: fixture.kind, answer: fixture.present, expected: fixture.present });
      // One read per bucket at most: the dossier bucket, then the plan bucket for Drive copies.
      expect({ kind: fixture.kind, storage: result.storage, rpc: result.rpc }).toEqual({ kind: fixture.kind, storage: 0, rpc: fixture.rpc });
    }
  }, 120_000);

  it("costs one database read and no Storage call for any number of files, where per-file info cost one each", async () => {
    const legacyCalls: Calls = { storage: 0, rpc: 0 };
    const legacyClient = countedClient(env("SUPABASE_SERVICE_ROLE_KEY"), legacyCalls);
    const measured: Record<string, unknown> = {};
    for (const count of [0, 1, 8, 40]) {
      const projectId = await project("a");
      // No file of the affaire is stored: every file is checked (20 files at most per plan set).
      const sets: string[] = [];
      for (let index = 0; index < count; index += 1) {
        if (index % 20 === 0) sets.push(await planSet("a", projectId));
        await planFile("a", sets[sets.length - 1], { size: 9, stored: null });
      }
      legacyCalls.storage = 0;
      const before = await legacyHasStoredStandalonePlan({ supabase: legacyClient, projectId, tenantId: members.a.tenantId });
      calls.storage = 0;
      calls.rpc = 0;
      const after = await hasStoredStandalonePlan({ supabase: counted.service, projectId, tenantId: members.a.tenantId });
      measured[`${count} files`] = { before, after, storageBefore: legacyCalls.storage, storageAfter: calls.storage, rpcAfter: calls.rpc };
    }
    expect(measured).toEqual({
      "0 files": { before: false, after: false, storageBefore: 0, storageAfter: 0, rpcAfter: 0 },
      "1 files": { before: false, after: false, storageBefore: 1, storageAfter: 0, rpcAfter: 1 },
      "8 files": { before: false, after: false, storageBefore: 8, storageAfter: 0, rpcAfter: 1 },
      "40 files": { before: false, after: false, storageBefore: 40, storageAfter: 0, rpcAfter: 1 },
    });
  }, 180_000);
});
