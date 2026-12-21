import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const backendRef = vi.hoisted(() => ({
  current: undefined as undefined | { supabase: unknown },
}));
vi.mock("@/lib/affaires/access-server", () => ({
  requireAffaireAccess: vi.fn(),
}));
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => backendRef.current!.supabase,
}));
import { GET as getDriveFile } from "@/app/api/affaires/[projectId]/intake/google-drive/files/[fileId]/route";
import { POST as postDriveRequest } from "@/app/api/affaires/[projectId]/intake/google-drive/route";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import {
  saveDriveConnection as saveConnection,
  readDriveAuthorizationGeneration,
} from "./connections";
const saveDriveConnection = async (
  ...args: Parameters<typeof saveConnection> extends [...infer P, unknown]
    ? P
    : never
) =>
  saveConnection(...args, {
    purpose: "read",
    generation: await readDriveAuthorizationGeneration(args[0]),
  });
import { readLinkedDriveDocument, readLinkedDriveFile } from "./content";
import { DRIVE_WRITE_SCOPE, type DriveRequest } from "./contracts";
import { driveState, executeDriveRequest, readOwnDriveFile } from "./server";
import { driveConfiguration } from "./secrets";
import { fakeDrive, memoryBackend } from "./memory.test-utils";
import { rearmLotsFailedWithConnection } from "./store";

const TOKEN_KEY = Buffer.alloc(32, 7).toString("base64");
describe("Drive accounts kept on the server and pieces linked without copies (Google simulated)", () => {
  let backend: ReturnType<typeof memoryBackend>;
  let google: ReturnType<typeof fakeDrive>;
  let connectionId: string;
  const auth = vi.mocked(requireAffaireAccess);
  const execute = (request: DriveRequest) =>
    executeDriveRequest("project_demo", request, new AbortController().signal);
  const link = (
    files: Array<{ id: string; folderId?: string }> = [
      { id: "plan_demo", folderId: "folder_demo" },
    ],
  ) =>
    execute({ action: "link_files", connectionId, files }) as Promise<{
      results: Array<{ fileId: string; status: string; message: string }>;
      uploads: string[];
    }>;
  const downloads = () =>
    google.fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("alt=media"),
    ).length;
  const configuration = () =>
    driveConfiguration() as Extract<
      ReturnType<typeof driveConfiguration>,
      { enabled: true }
    >;
  beforeEach(async () => {
    backend = memoryBackend();
    google = fakeDrive();
    backendRef.current = backend;
    vi.stubGlobal("fetch", google.fetchMock);
    vi.stubEnv("MERGEONE_GOOGLE_DRIVE_ENABLED", "true");
    vi.stubEnv("MERGEONE_GOOGLE_DRIVE_CLIENT_ID", "fictitious-client");
    vi.stubEnv("MERGEONE_GOOGLE_DRIVE_CLIENT_SECRET", "fictitious-secret");
    vi.stubEnv("MERGEONE_GOOGLE_DRIVE_TOKEN_KEY", TOKEN_KEY);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fictitious-service-role");
    auth.mockReset().mockResolvedValue(backend.access as never);
    // An expired access token: every use must go through the stored refresh token.
    connectionId = await saveDriveConnection(
      backend.access.context,
      configuration(),
      {
        permissionId: "google_account_demo",
        emailAddress: "poc@example.invalid",
        displayName: "Compte fictif",
      },
      {
        refreshToken: "fictitious-refresh-token",
        accessToken: "expired",
        expiresAt: 0,
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe("checking the current version of a linked piece", () => {
    let documentId: string;
    let row: Record<string, unknown>;
    const check = () => execute({ action: "check_version", documentId });

    beforeEach(async () => {
      google.files.get("plan_demo")!.version = "9007199254740992";
      await link();
      [row] = backend.rows("affaire_intake_documents").values();
      documentId = String(row.id);
      google.fetchMock.mockClear();
    });

    it("reports the same Drive version", async () => {
      expect(await check()).toEqual({ versionStatus: "unchanged" });
      expect(downloads()).toBe(0);
    });

    it("reports a newer Drive version without modifying the piece or rearming analysis", async () => {
      google.files.get("plan_demo")!.version = "9007199254740993";
      const before = structuredClone(backend.tables);
      expect(await check()).toEqual({ versionStatus: "newer" });
      expect(backend.tables).toEqual(before);
      expect(downloads()).toBe(0);
    });

    it("does not infer a new version when there is no recorded version", async () => {
      row.drive_revision = null;
      expect(await check()).toEqual({ versionStatus: "unknown" });
      expect(downloads()).toBe(0);
    });

    it("reports lost access to the linked file without a version result", async () => {
      google.responses.set("plan_demo", 404);
      await expect(check()).rejects.toMatchObject({ code: "DRIVE_NOT_FOUND" });
      expect(downloads()).toBe(0);
    });

    it("refuses to read with a removed account", async () => {
      row.drive_connection_id = null;
      await expect(check()).rejects.toMatchObject({ code: "DRIVE_CONNECTION_REMOVED" });
      expect(google.fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ["another affaire", { project_id: "other_project" }],
      ["another tenant", { tenant_id: "other_tenant" }],
      ["a removed link", { deleted_at: "2026-11-17T12:00:00Z" }],
      ["a link being removed", { deletion_token: "deleting" }],
    ])("rejects %s before contacting Drive", async (_, fields) => {
      Object.assign(row, fields);
      await expect(check()).rejects.toMatchObject({ status: 404 });
      expect(google.fetchMock).not.toHaveBeenCalled();
    });
  });

  it("reads an unlinked file through the member's own account without creating a dossier piece", async () => {
    const signal = new AbortController().signal;
    await expect(readOwnDriveFile("project_demo", connectionId, "plan_demo", signal)).resolves.toMatchObject({
      fileName: "plan-fictif.txt",
      mimeType: "text/plain; charset=utf-8",
      bytes: expect.any(Uint8Array),
    });
    expect(auth).toHaveBeenCalledWith("project_demo", "write");
    expect(downloads()).toBe(1);
    expect(backend.rows("affaire_intake_documents").size).toBe(0);
  });

  it("sends verified bytes through the private download route without creating a dossier piece", async () => {
    const projectId = "dddddddd-0123-4f34-8397-34aca8644059";
    const response = await getDriveFile(new Request("http://localhost/document?connectionId=" + connectionId), {
      params: Promise.resolve({ projectId, fileId: "plan_demo" }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(response.headers.get("Content-Disposition")).toMatch(/^attachment;.*plan-fictif.txt/);
    expect(response.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
    expect(await response.text()).toBe("plans");
    expect(auth).toHaveBeenCalledWith(projectId, "write");
    expect(downloads()).toBe(1);
    expect(backend.rows("affaire_intake_documents").size).toBe(0);
  });

  it("rejects another member's account before making any request to Google", async () => {
    auth.mockResolvedValueOnce({
      ...backend.access,
      context: { ...backend.access.context, userId: "another_member" },
    } as never);
    await expect(readOwnDriveFile("project_demo", connectionId, "plan_demo", new AbortController().signal))
      .rejects.toMatchObject({ status: 404 });
    expect(google.fetchMock).not.toHaveBeenCalled();
  });

  it("keeps an added account between visits without ever exposing its token", async () => {
    const secret = backend
      .rows("google_drive_connection_secrets")
      .get(connectionId)!;
    expect(String(secret.refresh_token_ciphertext)).toMatch(/^v1\./);
    expect(
      JSON.stringify(
        [...backend.tables.entries()].map(([, table]) => [...table.values()]),
      ),
    ).not.toContain("fictitious-refresh-token");
    const state = await driveState("project_demo");
    expect(state.connections).toEqual([
      expect.objectContaining({
        id: connectionId,
        email: "poc@example.invalid",
        displayName: "Compte fictif",
        status: "active",
        writeEnabled: false,
      }),
    ]);
    expect(JSON.stringify(state)).not.toMatch(
      /fictitious-refresh-token|access-|v1\./,
    );
    // Back on the affaire: the browser names the account only; the server renews access itself.
    const result = await execute({
      action: "list",
      connectionId,
      location: { kind: "folder", folderId: "folder_demo" },
    });
    expect(result).toMatchObject({
      listing: {
        folder: { id: "folder_demo" },
        files: [{ id: "plan_demo" }, { id: "cctp_demo" }],
      },
    });
    expect(google.tokens).toEqual([
      {
        grant_type: "refresh_token",
        refresh_token: "fictitious-refresh-token",
        client_id: "fictitious-client",
        client_secret: "fictitious-secret",
        scope: "https://www.googleapis.com/auth/drive.readonly",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("access-");
    expect(downloads()).toBe(0);
    expect(backend.rows("affaire_intake_documents").size).toBe(0);
  });
  it("browses files shared with the member and shared drives", async () => {
    google.files.set("shared_demo", {
      id: "shared_demo",
      name: "Drive de Maxime",
      mimeType: "application/vnd.google-apps.folder",
    });
    google.sharedWithMe.add("shared_demo");
    expect(
      await execute({
        action: "list",
        connectionId,
        location: { kind: "shared_with_me" },
      }),
    ).toMatchObject({
      listing: {
        location: { kind: "shared_with_me" },
        files: [{ id: "shared_demo", name: "Drive de Maxime" }],
      },
    });
    expect(
      await execute({
        action: "list",
        connectionId,
        location: { kind: "shared_drives" },
      }),
    ).toMatchObject({
      listing: {
        files: [
          {
            id: "shared_drive_demo",
            name: "Drive partagé fictif",
            driveId: "shared_drive_demo",
          },
        ],
      },
    });
    const listings = google.fetchMock.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((url) => url.pathname.endsWith("/files"));
    expect(
      listings.every(
        (url) => url.searchParams.get("supportsAllDrives") === "true",
      ),
    ).toBe(true);
  });
  it.each([undefined, "not-a-number"])("keeps OAuth reading available with Picker project %s only outside Picker-only mode", async (projectNumber) => {
    vi.stubEnv("MERGEONE_GOOGLE_PICKER_API_KEY", "fixture-picker-key");
    vi.stubEnv("MERGEONE_GOOGLE_CLOUD_PROJECT_NUMBER", projectNumber);
    vi.stubEnv("MERGEONE_GOOGLE_DRIVE_PICKER_READ", "false");
    await expect(driveState("project_demo")).resolves.toMatchObject({
      enabled: true,
      connections: [expect.objectContaining({ id: connectionId })],
    });

    vi.stubEnv("MERGEONE_GOOGLE_DRIVE_PICKER_READ", "true");
    await expect(driveState("project_demo")).resolves.toMatchObject({
      enabled: false,
      connections: [],
    });
    expect(google.fetchMock).not.toHaveBeenCalled();
  });

  it("issues only the per-file Picker grant and links only files Google made accessible", async () => {
    vi.stubEnv("MERGEONE_GOOGLE_DRIVE_PICKER_READ", "true");
    vi.stubEnv("MERGEONE_GOOGLE_PICKER_API_KEY", "fixture-picker-key");
    vi.stubEnv("MERGEONE_GOOGLE_CLOUD_PROJECT_NUMBER", "123456");
    google.replyWithScope(DRIVE_WRITE_SCOPE);
    await expect(execute({ action: "list", connectionId, location: { kind: "shared_drives" } }))
      .rejects.toMatchObject({ status: 400 });
    expect(google.fetchMock).not.toHaveBeenCalled();
    await expect(execute({ action: "picker_read", connectionId }))
      .resolves.toEqual({ accessToken: "access-1", apiKey: "fixture-picker-key", projectNumber: "123456" });
    expect(google.tokens).toEqual([expect.objectContaining({ grant_type: "refresh_token", scope: DRIVE_WRITE_SCOPE })]);
    google.responses.set("cctp_demo", 404);

    const receipt = await link([{ id: "plan_demo" }, { id: "cctp_demo" }]);
    expect(receipt.results.find(item => item.fileId === "cctp_demo")).toMatchObject({ retryable: false });
    google.responses.set("cctp_demo", 429);
    expect((await link([{ id: "cctp_demo" }])).results[0]).toMatchObject({ status: "failed", retryable: true });
    expect(receipt.results.map(({ fileId, status }) => [fileId, status]))
      .toEqual([["plan_demo", "linked"], ["cctp_demo", "failed"]]);
    expect([...backend.rows("affaire_intake_documents").values()].map((row) => row.drive_file_id))
      .toEqual(["plan_demo"]);
    await expect(driveState("project_demo")).resolves.toMatchObject({ pickerRead: true, folder: null });
    expect(downloads()).toBe(0);
  });

  it("links files as pieces without transferring their content, once per file", async () => {
    const first = await link();
    expect(first.results).toEqual([
      expect.objectContaining({ fileId: "plan_demo", status: "linked" }),
    ]);
    expect(first.uploads).toHaveLength(1);
    expect(downloads()).toBe(0);
    const [document] = [...backend.rows("affaire_intake_documents").values()];
    expect(document).toMatchObject({
      storage_path: null,
      upload_status: "uploaded",
      classification_status: "awaiting_launch",
      source_provider: "google_drive",
      drive_connection_id: connectionId,
      drive_file_id: "plan_demo",
      drive_folder_id: "folder_demo",
      drive_folder_name: "Dossier fictif POC",
      drive_revision: "1",
    });
    expect(
      backend.rows("affaire_intake_uploads").get(first.uploads[0]),
    ).toMatchObject({ status: "deposited" });
    const replay = await link();
    expect(replay.results[0].status).toBe("already_linked");
    expect(replay.uploads).toEqual([]);
    expect(backend.rows("affaire_intake_documents").size).toBe(1);
    const state = await driveState("project_demo");
    expect(state.links).toEqual([
      expect.objectContaining({
        documentId: document.id,
        source: expect.objectContaining({
          fileId: "plan_demo",
          sourceUrl: "https://drive.google.com/file/d/plan_demo/view",
          revision: "1",
          connectionAvailable: true,
        }),
      }),
    ]);
  });
  it("records 45 Drive files over HTTP, including an isolated retry and a replay", async () => {
    const projectId = "9dfe9e26-bf14-4af6-b60a-b4fcbfc4d805";
    const origin = "http://localhost:3000";
    const folderId = "folder_demo";
    const files = Array.from({ length: 45 }, (_, index) => {
      const fileId = `qualif_${index}`;
      google.files.set(fileId, {
        id: fileId, name: `${fileId}.txt`, mimeType: "text/plain", size: "5", version: "2", parents: [folderId],
      });
      return { id: fileId, folderId };
    });
    const retry = [files[7], files[22], files[41]];
    for (const { id } of retry) google.responses.set(id, 404);
    async function post(selection: typeof files) {
      const response = await postDriveRequest(
        new Request(`${origin}/api/affaires/${projectId}/intake/google-drive`, {
          method: "POST",
          headers: { host: "localhost:3000", origin, "content-type": "application/json" },
          body: JSON.stringify({ action: "link_files", connectionId, files: selection }),
        }),
        { params: Promise.resolve({ projectId }) },
      );
      expect(response.status).toBe(200);
      const body = await response.json() as { data: Awaited<ReturnType<typeof link>> };
      return body.data;
    }

    const first = await post(files);
    expect(first.uploads).toHaveLength(1);
    expect(first.results.filter(({ status }) => status === "failed").map(({ fileId }) => fileId))
      .toEqual(retry.map(({ id }) => id));
    expect(backend.rows("affaire_intake_documents").size).toBe(42);
    for (const { id } of retry) google.responses.delete(id);
    google.fetchMock.mockClear();

    const second = await post(retry);
    expect(second.uploads).toHaveLength(1);
    expect(second.results.map(({ fileId, status }) => [fileId, status]))
      .toEqual(retry.map(({ id }) => [id, "linked"]));
    expect(google.fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname.split("/").at(-1)).sort())
      .toEqual([folderId, ...retry.map(({ id }) => id)].sort());

    const replay = await post(files);
    expect(replay.uploads).toEqual([]);
    expect(replay.results.map(({ status }) => status)).toEqual(files.map(() => "already_linked"));
    const persisted = [...backend.rows("affaire_intake_documents").values()];
    expect(persisted.map((row) => [row.drive_file_id, row.drive_revision]).sort())
      .toEqual(files.map(({ id }) => [id, "2"]).sort());
  });
  it("fails only the pieces that cannot be linked", async () => {
    google.files.set("native_demo", {
      id: "native_demo",
      name: "Note",
      mimeType: "application/vnd.google-apps.document",
      version: "1",
      parents: ["folder_demo"],
    });
    google.files.set("elsewhere_demo", {
      id: "elsewhere_demo",
      name: "ailleurs.txt",
      mimeType: "text/plain",
      size: "5",
      version: "1",
      parents: ["root_demo"],
    });
    const result = await link([
      { id: "plan_demo", folderId: "folder_demo" },
      { id: "native_demo", folderId: "folder_demo" },
      { id: "elsewhere_demo", folderId: "folder_demo" },
      { id: "cctp_demo" },
    ]);
    expect(
      Object.fromEntries(
        result.results.map(({ fileId, status }) => [fileId, status]),
      ),
    ).toEqual({
      plan_demo: "linked",
      cctp_demo: "linked",
      native_demo: "failed",
      elsewhere_demo: "failed",
    });
    expect(
      result.results.find((item) => item.fileId === "elsewhere_demo")!.message,
    ).toContain("plus dans le dossier");
    expect(
      [...backend.rows("affaire_intake_documents").values()].find(
        (row) => row.drive_file_id === "cctp_demo",
      ),
    ).toMatchObject({ drive_folder_id: null });
    await expect(
      link([{ id: "plan_demo" }, { id: "plan_demo" }]),
    ).rejects.toMatchObject({ status: 400 });
  });
  it("never uses another member's account", async () => {
    backend.access.context.userId = "other_member";
    await expect(
      execute({
        action: "list",
        connectionId,
        location: { kind: "folder", folderId: "root" },
      }),
    ).rejects.toMatchObject({
      status: 404,
      code: "DRIVE_CONNECTION_NOT_FOUND",
    });
    expect((await driveState("project_demo")).connections).toEqual([]);
    expect(google.fetchMock).not.toHaveBeenCalled();
  });
  it("asks to reconnect an account whose grant Google revoked", async () => {
    google.responses.set("refresh_token", 400);
    await expect(
      execute({
        action: "list",
        connectionId,
        location: { kind: "folder", folderId: "root" },
      }),
    ).rejects.toMatchObject({ status: 401, code: "DRIVE_RECONNECT" });
    expect(
      backend.rows("google_drive_connections").get(connectionId),
    ).toMatchObject({ status: "reconnect_required" });
    expect((await driveState("project_demo")).connections[0].status).toBe(
      "reconnect_required",
    );
  });
  // The same Google account connected by another member of this tenant.
  const connectElsewhere = (userId: string) =>
    backend.rows("google_drive_connections").set(`${userId}_connection`, {
      id: `${userId}_connection`,
      tenant_id: "tenant_demo",
      user_id: userId,
      google_account_id: "google_account_demo",
      email: "poc@example.invalid",
      display_name: "Compte fictif",
      status: "active",
    });
  const disconnect = async () =>
    execute({
      action: "disconnect",
      connectionId,
      grantVersion: (await driveState("project_demo")).connections[0]
        .grantVersion,
    });
  it("revokes the Google grant of a removed account and keeps its linked pieces", async () => {
    await link();
    expect(await disconnect()).toEqual({ revoked: true, stillUsed: false });
    expect(google.revoked).toEqual(["fictitious-refresh-token"]);
    expect(backend.rows("google_drive_connections").size).toBe(0);
    expect(backend.rows("affaire_intake_documents").size).toBe(1);
  });
  it("revokes nothing when the account could not be removed", async () => {
    const database = backend.rpc.getMockImplementation()!;
    backend.rpc.mockImplementation(async (name, args) =>
      name === "remove_google_drive_single_connection"
        ? { data: null, error: { code: "XX000" } }
        : database(name, args),
    );
    await expect(disconnect()).rejects.toMatchObject({ code: "DRIVE_CONNECTION_NOT_REMOVED" });
    expect(google.revoked).toEqual([]);
    expect(backend.rows("google_drive_connections").has(connectionId)).toBe(true);
  });
  it("counts a token Google already holds invalid or revoked as revoked", async () => {
    google.answerRevocation({ status: 400, error: "invalid_token" });
    expect(await disconnect()).toEqual({ revoked: true, stillUsed: false });
    expect(backend.rows("google_drive_connections").size).toBe(0);
  });
  it.each([
    ["Google fails", { status: 503 }],
    ["Google refuses the request", { status: 400, error: "invalid_request" }],
    ["Google is unreachable", "unreachable" as const],
  ])("still removes the account, and logs and reports the grant left at Google, when %s", async (_case, answer) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      google.answerRevocation(answer);
      expect(await disconnect()).toEqual({ revoked: false, stillUsed: false });
      expect(backend.rows("google_drive_connections").size).toBe(0);
      expect(logged).toHaveBeenCalledWith(
        "Google Drive grant not revoked",
        expect.objectContaining({ connectionId }),
      );
      expect(JSON.stringify(logged.mock.calls)).not.toContain("fictitious-refresh-token");
    } finally {
      logged.mockRestore();
    }
  });
  it("keeps the Google grant when the same account stays connected elsewhere", async () => {
    // Google revokes a grant for every token of that account: another member's connection would break.
    connectElsewhere("another_member");
    expect(await disconnect()).toEqual({ revoked: false, stillUsed: true });
    expect(google.revoked).toEqual([]);
    expect(backend.rows("google_drive_connections").has(connectionId)).toBe(
      false,
    );
  });
  it.each([
    ["no other connection uses the account", false, { revoked: false, stillUsed: false }],
    ["another member uses the account", true, { revoked: false, stillUsed: true }],
  ])("removes an account whose tokens can no longer be opened, and reports its grant when %s", async (_case, shared, release) => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      if (shared) connectElsewhere("another_member");
      const grantVersion = (await driveState("project_demo")).connections[0].grantVersion;
      vi.stubEnv("MERGEONE_GOOGLE_DRIVE_TOKEN_KEY", Buffer.alloc(32, 8).toString("base64"));
      expect(await execute({ action: "disconnect", connectionId, grantVersion })).toEqual(release);
      expect(google.revoked).toEqual([]);
      expect(backend.rows("google_drive_connections").has(connectionId)).toBe(false);
      expect(logged.mock.calls.length > 0).toBe(!shared);
    } finally {
      logged.mockRestore();
    }
  });
  it("attaches a link whose account was removed to the account chosen again, without a second piece", async () => {
    await link();
    const [document] = [...backend.rows("affaire_intake_documents").values()];
    document.drive_connection_id = null;
    const again = await link();
    expect(again.results).toEqual([
      expect.objectContaining({
        fileId: "plan_demo",
        status: "linked",
        message: "Lien rattaché à ce compte Google.",
      }),
    ]);
    expect(again.uploads).toEqual([]);
    expect(backend.rows("affaire_intake_documents").size).toBe(1);
    expect(document.drive_connection_id).toBe(connectionId);
  });
  it("analyses again a reattached piece whose analysis failed without its account", async () => {
    const first = await link();
    const upload = backend
      .rows("affaire_intake_uploads")
      .get(first.uploads[0])!;
    const [document] = [...backend.rows("affaire_intake_documents").values()];
    Object.assign(upload, { status: "failed", attempt_count: 3 });
    Object.assign(document, {
      drive_connection_id: null,
      classification_status: "failed",
    });
    const again = await link();
    expect(again.results).toEqual([
      expect.objectContaining({
        fileId: "plan_demo",
        status: "linked",
        message: "Lien rattaché à ce compte Google. Analyse relancée.",
      }),
    ]);
    expect(again.uploads).toEqual(first.uploads);
    expect(upload).toMatchObject({
      status: "queued",
      last_error: null,
      attempt_count: 0,
    });
    expect(document.drive_connection_id).toBe(connectionId);
  });
  it("analyses again, after a reconnection, the pieces whose analysis failed with that account", async () => {
    const first = await link([{ id: "plan_demo" }]);
    const other = await link([{ id: "cctp_demo" }]);
    const upload = backend
      .rows("affaire_intake_uploads")
      .get(first.uploads[0])!;
    const untouched = backend
      .rows("affaire_intake_uploads")
      .get(other.uploads[0])!;
    const [plan, cctp] = [...backend.rows("affaire_intake_documents").values()];
    Object.assign(upload, { status: "failed", attempt_count: 1 });
    Object.assign(plan, { classification_status: "failed" });
    Object.assign(untouched, { status: "ready" });
    Object.assign(cctp, { classification_status: "classified" });
    expect(
      await rearmLotsFailedWithConnection(backend.access.context, connectionId),
    ).toEqual(first.uploads);
    expect(upload).toMatchObject({
      status: "queued",
      last_error: null,
      attempt_count: 0,
    });
    expect(untouched).toMatchObject({ status: "ready" });
    // Pieces linked with another account are left alone.
    expect(
      await rearmLotsFailedWithConnection(
        backend.access.context,
        "another_connection",
      ),
    ).toEqual([]);
  });
  it.each(["reserved", "enrolled"] as const)("keeps a %s piece out of historical reconnection", async reason => {
    const first = await link();
    const [document] = [...backend.rows("affaire_intake_documents").values()];
    const lot = backend.rows("affaire_intake_uploads").get(first.uploads[0])!;
    lot.status = "failed";
    Object.assign(document, { classification_status: "failed", issues: reason === "reserved" ? ["Analyse IA en cours."] : [] });
    Object.assign(backend.intake, { active: true, state: reason === "enrolled" ? "required" : "legacy" });
    expect(await rearmLotsFailedWithConnection(backend.access.context, connectionId)).toEqual([]);
    expect(lot.status).toBe("failed");
  });
  it.each([false, true])("reclaims an abandoned individual reservation on OAuth reconnection (rule active: %s)", async active => {
    const first = await link();
    const [document] = [...backend.rows("affaire_intake_documents").values()];
    const lot = backend.rows("affaire_intake_uploads").get(first.uploads[0])!;
    lot.status = "failed";
    Object.assign(document, { classification_status: "failed", issues: ["Analyse IA en cours.", "[Sélection] Pièce 2 sur 4", "Lecture interrompue."],
      updated_at: new Date(Date.now() - 24 * 60 * 60_000).toISOString() });
    Object.assign(backend.intake, { active, state: "required" });
    expect(await rearmLotsFailedWithConnection(backend.access.context, connectionId)).toEqual(active ? [] : first.uploads);
    expect(document.issues).toEqual(["Lecture interrompue."]);
    expect(lot.status).toBe(active ? "failed" : "queued");
  });
  it("reattaches an enrolled link and closes an interrupted recording without scheduling a paid worker", async () => {
    const first = await link();
    const [document] = [...backend.rows("affaire_intake_documents").values()];
    const lot = backend.rows("affaire_intake_uploads").get(first.uploads[0])!;
    Object.assign(document, { classification_status: "failed", drive_connection_id: null });
    Object.assign(lot, { status: "failed", last_error: "Liens Drive en cours d'enregistrement.",
      created_at: new Date(Date.now() - 180_000).toISOString() });
    Object.assign(backend.intake, { active: true, state: "required" });
    const again = await link();
    expect(again.uploads).toEqual([]);
    expect(document.drive_connection_id).toBe(connectionId);
    expect(lot).toMatchObject({ status: "failed", completed_at: expect.any(String) });
  });
  it("analyses again after a reconnection a lot whose failed pieces come past the first 1 000", async () => {
    const lot = (id: string) => ({
      id,
      tenant_id: "tenant_demo",
      project_id: "project_demo",
      status: "failed",
      attempt_count: 3,
    });
    backend.rows("affaire_intake_uploads").set("lot_large", lot("lot_large"));
    backend.rows("affaire_intake_uploads").set("lot_after", lot("lot_after"));
    const piece = (index: number, uploadId: string) =>
      backend.rows("affaire_intake_documents").set(`piece_${index}`, {
        id: `piece_${index}`,
        upload_id: uploadId,
        tenant_id: "tenant_demo",
        drive_connection_id: connectionId,
        classification_status: "failed",
        deleted_at: null,
      });
    for (let index = 0; index < 1000; index += 1) piece(index, "lot_large");
    piece(1000, "lot_after");
    expect(
      await rearmLotsFailedWithConnection(backend.access.context, connectionId),
    ).toEqual(["lot_large", "lot_after"]);
    expect(
      backend.rows("affaire_intake_uploads").get("lot_after"),
    ).toMatchObject({ status: "queued", attempt_count: 0 });
  });
  it("arms again a lot that an interrupted request left being recorded", async () => {
    const first = await link();
    const upload = backend
      .rows("affaire_intake_uploads")
      .get(first.uploads[0])!;
    Object.assign(upload, {
      status: "failed",
      last_error: "Liens Drive en cours d'enregistrement.",
      created_at: new Date(Date.now() - 60_000).toISOString(),
    });
    expect((await link()).uploads).toEqual([]);
    upload.created_at = new Date(Date.now() - 180_000).toISOString();
    const resumed = await link();
    expect(resumed.results[0].status).toBe("already_linked");
    expect(resumed.uploads).toEqual(first.uploads);
    expect(upload).toMatchObject({ status: "queued", last_error: null });
  });
  it("arms again such a lot when the Drive panel opens, since its files can no longer be selected", async () => {
    const first = await link();
    const upload = backend
      .rows("affaire_intake_uploads")
      .get(first.uploads[0])!;
    Object.assign(upload, {
      status: "failed",
      last_error: "Liens Drive en cours d'enregistrement.",
      created_at: new Date(Date.now() - 60_000).toISOString(),
    });
    await driveState("project_demo");
    expect(upload).toMatchObject({ status: "failed" });
    upload.created_at = new Date(Date.now() - 180_000).toISOString();
    expect((await driveState("project_demo")).links).toHaveLength(1);
    expect(upload).toMatchObject({ status: "queued", last_error: null });
  });
  it("renews an access token that Google stopped accepting", async () => {
    const list = () =>
      execute({
        action: "list",
        connectionId,
        location: { kind: "folder", folderId: "folder_demo" },
      });
    await list();
    google.responses.set("folder_demo", 401);
    await expect(list()).rejects.toMatchObject({ status: 401 });
    google.responses.delete("folder_demo");
    await list();
    expect(
      google.tokens.filter((body) => body.grant_type === "refresh_token"),
    ).toHaveLength(2);
  });
  it.each([
    ["the OAuth client id", "MERGEONE_GOOGLE_DRIVE_CLIENT_ID", ""],
    ["the OAuth client secret", "MERGEONE_GOOGLE_DRIVE_CLIENT_SECRET", ""],
    ["a token key of the right length", "MERGEONE_GOOGLE_DRIVE_TOKEN_KEY", Buffer.alloc(16).toString("base64")],
    ["the service role", "SUPABASE_SERVICE_ROLE_KEY", ""],
  ])("stays closed without %s", async (_missing, variable, value) => {
    vi.stubEnv(variable, value);
    await expect(
      execute({
        action: "list",
        connectionId,
        location: { kind: "shared_with_me" },
      }),
    ).rejects.toMatchObject({ status: 503, code: "DRIVE_DISABLED" });
    expect((await driveState("project_demo")).enabled).toBe(false);
    expect(google.fetchMock).not.toHaveBeenCalled();
  });
  it("refuses a stored token sealed for another member or account", async () => {
    const secret = backend
      .rows("google_drive_connection_secrets")
      .get(connectionId)!;
    backend
      .rows("google_drive_connections")
      .get(connectionId)!.google_account_id = "another_account";
    await expect(
      execute({
        action: "list",
        connectionId,
        location: { kind: "shared_with_me" },
      }),
    ).rejects.toThrow("illisible");
    expect(String(secret.refresh_token_ciphertext)).toMatch(/^v1\./);
    expect(google.fetchMock).not.toHaveBeenCalled();
  });
  it("lets the classifier read a linked piece with the linker's account, bounded and unchanged", async () => {
    await link();
    const [document] = [
      ...backend.rows("affaire_intake_documents").values(),
    ] as Array<{
      tenant_id: string;
      mime_type: string | null;
      drive_connection_id: string | null;
      drive_file_id: string | null;
    }>;
    const read = await readLinkedDriveDocument(document);
    expect(read.bytes.toString()).toBe("plans");
    expect(read.file.version).toBe("1");
    await expect(
      readLinkedDriveDocument({ ...document, tenant_id: "another_tenant" }),
    ).rejects.toMatchObject({ code: "DRIVE_CONNECTION_REMOVED" });
    await expect(
      readLinkedDriveDocument({ ...document, drive_connection_id: null }),
    ).rejects.toThrow("a été retiré");
    await expect(
      readLinkedDriveDocument({ ...document, mime_type: "text/csv" }),
    ).rejects.toMatchObject({ status: 409, code: "DRIVE_FORMAT_CHANGED" });
    google.files.get("plan_demo")!.size = "50";
    await expect(readLinkedDriveDocument(document)).rejects.toThrow(
      "incomplète",
    );
  });
  it("asks the linker, not the reader, to reconnect an account Google stopped accepting", async () => {
    await link();
    const [document] = [
      ...backend.rows("affaire_intake_documents").values(),
    ] as Array<{
      tenant_id: string;
      mime_type: string | null;
      drive_connection_id: string | null;
      drive_file_id: string | null;
    }>;
    google.responses.set("plan_demo", 401);
    const failure = await readLinkedDriveFile(document).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ status: 409, code: "DRIVE_EXPIRED" });
    expect((failure as Error).message).toContain(
      "son membre doit reconnecter ce compte",
    );
  });
});
