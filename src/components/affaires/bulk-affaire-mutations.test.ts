import { afterEach, expect, it, vi } from "vitest";
import { archiveAffaires, deleteAffaires } from "./bulk-affaire-mutations";

afterEach(() => vi.unstubAllGlobals());

const operations = [
  { run: archiveAffaires, path: "bulk-archive", field: "archivedIds" },
  { run: deleteAffaires, path: "bulk-delete", field: "deletedIds" },
];

it.each(operations)("$path keeps unsuccessful affaires selected after a partial response", async ({ run, path, field }) => {
  const toast = { warning: vi.fn(() => ""), success: vi.fn(() => ""), error: vi.fn(() => "") };
  const fetch = vi.fn().mockResolvedValue(Response.json({ ok: true, data: {
    [field]: ["first"], failures: [{ projectId: "second", reason: "not_found" }],
  } }));
  vi.stubGlobal("fetch", fetch);
  expect(await run(["first", "second"], toast)).toEqual(["first"]);
  expect(fetch).toHaveBeenCalledWith("/api/affaires/" + path, expect.objectContaining({
    method: "POST", body: JSON.stringify({ projectIds: ["first", "second"] }),
  }));
  expect(toast.warning).toHaveBeenCalledOnce();
  expect(toast.success).not.toHaveBeenCalled();
});

it.each(operations)("$path preserves a refusal for the open confirmation dialog", async ({ run }) => {
  const toast = { warning: vi.fn(() => ""), success: vi.fn(() => ""), error: vi.fn(() => "") };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ error: { message: "Accès refusé" } }, { status: 403 })));
  await expect(run(["first"], toast)).rejects.toThrow("Accès refusé");
  expect(toast.success).not.toHaveBeenCalled();
});
