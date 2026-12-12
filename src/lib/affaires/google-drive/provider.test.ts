import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DRIVE_MAX_FILE_BYTES, driveFileRejection, type DriveFile } from "./contracts";
import { GoogleDriveReader } from "./provider";
import { fakeDrive } from "./memory.test-utils";
const file: DriveFile = { id: "plan_demo", name: "plan.pdf", mimeType: "application/pdf", size: "5", version: "1", parents: ["folder_demo"] };
const reader = () => new GoogleDriveReader("fictitious", new AbortController().signal);
afterEach(() => vi.unstubAllGlobals());
describe("Drive read-only provider boundaries", () => {
  it.each([
    [401, "DRIVE_EXPIRED"], [403, "DRIVE_FORBIDDEN"], [404, "DRIVE_NOT_FOUND"], [429, "DRIVE_QUOTA"], [500, "DRIVE_UNAVAILABLE"],
  ])("maps Google status %s to a safe actionable error", async (status, code) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ secret: "must-not-escape" }, { status })));
    const failure = await reader().file("plan_demo").catch((error: Error) => error);
    expect(failure).toMatchObject({ code });
    expect(String((failure as Error).message)).not.toContain("must-not-escape");
  });
  it.each([
    [{ mimeType: "application/vnd.google-apps.document" }, "Google Docs"],
    [{ mimeType: "application/vnd.google-apps.shortcut" }, "raccourcis"],
    [{ size: "0" }, "vide"], [{ size: undefined }, "inconnue"],
    [{ size: String(DRIVE_MAX_FILE_BYTES + 1) }, "50 Mo"],
    [{ name: "plan.exe" }, "Format"], [{ capabilities: { canDownload: false } }, "interdit"],
  ])("rejects unsupported metadata %j", (patch, message) => {
    expect(driveFileRejection({ ...file, ...patch })).toContain(message);
  });
  it("accepts a file of a shared drive", () => {
    expect(driveFileRejection({ ...file, driveId: "shared_drive_demo" })).toBeNull();
  });
  it("bounds actual streamed bytes independently of declared metadata", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("too many bytes")));
    await expect(reader().download(file)).rejects.toThrow("Taille réelle");
  });
  it("writes disjoint byte ranges into a single checked media file and verifies its checksum", async () => {
    const bytes = new TextEncoder().encode("_plans_");
    const stream = () => new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(1, 3));
        controller.enqueue(bytes.subarray(3, 6));
        controller.close();
      },
    }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(stream()).mockResolvedValueOnce(Response.json(file))
      .mockResolvedValueOnce(stream()).mockResolvedValueOnce(Response.json(file)));
    const md5Checksum = createHash("md5").update("plans").digest("hex");
    expect(await reader().download({ ...file, md5Checksum })).toEqual(Buffer.from("plans"));
    await expect(reader().download({ ...file, md5Checksum: "0".repeat(32) })).rejects.toMatchObject({ code: "DRIVE_CHANGED" });
  });
  it("rejects an incomplete read", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("bad")));
    await expect(reader().download(file)).rejects.toThrow("incomplète");
  });
  it("reports a stream cut or timed out mid-body as a Drive interruption", async () => {
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new Uint8Array([37, 80]));
      controller.error(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
    } });
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(body)));
    await expect(reader().download(file)).rejects.toMatchObject({ code: "DRIVE_NETWORK", status: 422 });
  });
  it("rejects a file changed while it was being read", async () => {
    const google = fakeDrive(); google.files.get("plan_demo")!.version = "2";
    vi.stubGlobal("fetch", google.fetchMock);
    await expect(reader().download(file)).rejects.toThrow("modifiée pendant");
  });
  it.each(["document", "spreadsheet", "presentation"])(
    "exports a native %s as a PDF without relying on Drive size metadata",
    async (kind) => {
      const native = { id: "native_demo", name: "Pièce", mimeType: `application/vnd.google-apps.${kind}`, version: "12" };
      const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } }))
        .mockResolvedValueOnce(Response.json(native));
      vi.stubGlobal("fetch", fetchMock);
      await expect(reader().exportPdf(native)).resolves.toEqual(Buffer.from("%PDF-1.7"));
      expect(String(fetchMock.mock.calls[0][0])).toBe("https://www.googleapis.com/drive/v3/files/native_demo/export?mimeType=application%2Fpdf");
    },
  );
  it("rejects a native export when its Drive version changes during the read", async () => {
    const native = { id: "native_demo", name: "Pièce", mimeType: "application/vnd.google-apps.document", version: "12" };
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response("%PDF-1.7", { headers: { "Content-Type": "application/pdf" } }))
      .mockResolvedValueOnce(Response.json({ ...native, version: "13" })));
    await expect(reader().exportPdf(native)).rejects.toMatchObject({ code: "DRIVE_CHANGED" });
  });
  it("refuses a PDF export exceeding Google's 10 MB limit during the read", async () => {
    const native = { id: "native_demo", name: "Pièce", mimeType: "application/vnd.google-apps.document", version: "12" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(new Uint8Array(10 * 1024 * 1024 + 1), {
      headers: { "Content-Type": "application/pdf" },
    })));
    await expect(reader().exportPdf(native)).rejects.toMatchObject({ code: "DRIVE_EXPORT_TOO_LARGE" });
  });
  it("uses only Google GETs with the token in a header, never redirects", async () => {
    const google = fakeDrive(); vi.stubGlobal("fetch", google.fetchMock);
    await reader().download(file);
    await reader().list({ kind: "folder", folderId: "folder_demo" });
    for (const [url, options] of google.fetchMock.mock.calls) {
      expect(new URL(String(url)).origin).toBe("https://www.googleapis.com");
      expect(options?.method).toBeUndefined(); expect(options?.redirect).toBe("error");
      expect(String(url)).not.toContain("fictitious");
      expect((options?.headers as Record<string, string>).Authorization).toBe("Bearer fictitious");
    }
  });
  it("lists a shared drive folder within its drive", async () => {
    const google = fakeDrive();
    google.files.set("team_folder", { id: "team_folder", name: "Équipe", mimeType: "application/vnd.google-apps.folder", driveId: "shared_drive_demo" });
    vi.stubGlobal("fetch", google.fetchMock);
    await reader().list({ kind: "folder", folderId: "team_folder" });
    const listing = new URL(String(google.fetchMock.mock.calls.at(-1)![0]));
    expect(Object.fromEntries(["corpora", "driveId", "includeItemsFromAllDrives", "supportsAllDrives"].map((key) => [key, listing.searchParams.get(key)])))
      .toEqual({ corpora: "drive", driveId: "shared_drive_demo", includeItemsFromAllDrives: "true", supportsAllDrives: "true" });
  });
});
