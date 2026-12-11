import { createHash, randomUUID } from "node:crypto";
import { beforeEach, expect, it, vi } from "vitest";
import { dceAction, downloadDce } from "./dce-server";
import { createAffaireIntakeUpload } from "./intake-upload-server";
import { requireAffaireAccess } from "./access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

const active = new Set<string>();
vi.mock("@/lib/supabase/read-all", () => ({
  readAllRows: async () => ({ data: [...active].map((id) => ({ id })) }),
}));
const objects = new Map<string, Buffer>();
let tenant = "a",
  owner = "owner";
vi.mock("./access-server", () => ({
  requireAffaireAccess: vi.fn(async (id: string) => ({
    context: { tenantId: tenant, userId: owner },
    project: { id, user_id: owner },
  })),
  readAffaireRow: async () => ({ data: { created_at: "today", user_id: owner } }),
}));
vi.mock("./intake-upload-server", () => ({ createAffaireIntakeUpload: vi.fn() }));
vi.mock("./intake-content-identity", () => ({
  releaseInterruptedAndFindDuplicateIntakeDocument: async () => null,
  INTAKE_DUPLICATE_MESSAGE: "duplicate",
}));
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: vi.fn(() => ({
    storage: {
      from: () => ({
        list: async (prefix: string) => ({
          data: Array.from(objects.keys())
            .filter((k) => k.startsWith(prefix + "/"))
            .map((k) => ({ name: k.slice(prefix.length + 1) })),
        }),
        download: async (path: string) => ({
          data: objects.has(path) ? new Blob([new Uint8Array(objects.get(path)!)]) : null,
        }),
        upload: async (path: string, bytes: Buffer) => {
          if (objects.has(path)) return { error: true };
          objects.set(path, bytes);
          return {};
        },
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
beforeEach(() => {
  objects.clear();
  tenant = "a";
  owner = "owner";
  vi.clearAllMocks();
});

it("checks project write access before any privileged read, including downloads", async () => {
  vi.mocked(requireAffaireAccess).mockRejectedValueOnce(new Error("deny")).mockRejectedValueOnce(new Error("deny"));
  await expect(dceAction("p", { action: "list" })).rejects.toThrow("deny");
  await expect(downloadDce("p", parts[0], 0)).rejects.toThrow("deny");
  expect(requireAffaireAccess).toHaveBeenCalledWith("p", "write");
  expect(createServiceRoleClient).not.toHaveBeenCalled();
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
