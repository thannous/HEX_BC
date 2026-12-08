import { describe, expect, it, vi } from "vitest";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { __securityTesting__, createAffaireIntakeUpload } from "@/lib/affaires/intake-upload-server";

vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));

describe("affaire intake resource budgets", () => {
  it("requires a single CSV before filing a BIM survey as an annex", async () => {
    const from = vi.fn();
    vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { supabase: { from } }, project: {} } as never);
    const form = new FormData();
    form.append("files", new File(["drawing"], "plan.pdf", { type: "application/pdf" }));
    form.append("bimSurvey", "1");
    await expect(createAffaireIntakeUpload("22222222-2222-4222-8222-222222222222", form)).rejects.toMatchObject({ status: 400 });
    expect(from).not.toHaveBeenCalled();
  });
  it.each([
    ["métadonnées illisibles", "{"],
    ["origine manquante", "[]"],
    ...["DCE/autre.pdf", "../plan.pdf", "/DCE/plan.pdf"].map(path => [path, JSON.stringify([
      { source: "dalux_sync", relativePath: path, importId: "11111111-1111-4111-8111-111111111111" },
    ])]),
  ])("rejects a mismatched declared origin before any write (%s)", async (_case, value) => {
    const from = vi.fn();
    vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { supabase: { from } }, project: {} } as never);
    const form = new FormData();
    form.append("files", new File(["drawing"], "plan.pdf"));
    form.append("planOrigins", value);
    await expect(createAffaireIntakeUpload("22222222-2222-4222-8222-222222222222", form)).rejects.toMatchObject({ status: 400 });
    expect(from).not.toHaveBeenCalled();
  });
  it("rejects an excessive file count before creating upload state", () => {
    const files = Array.from(
      { length: 21 },
      (_value, index) => new File(["x"], `piece-${index}.pdf`)
    );

    expect(() =>
      __securityTesting__.validateAffaireIntakeUploadBatch(files)
    ).toThrow(/ne peut pas dépasser 20 fichiers/);
  });

  it("refuses a 21-file upload before it writes any upload state, and lets 20 files through the budget", async () => {
    const from = vi.fn();
    vi.mocked(requireAffaireAccess).mockResolvedValue({
      context: { supabase: { from }, userId: "11111111-1111-4111-8111-111111111111" },
      project: { id: "22222222-2222-4222-8222-222222222222" },
    } as never);
    const formData = new FormData();
    for (let index = 0; index < 21; index += 1) formData.append("files", new File(["x"], `piece-${index}.pdf`));

    await expect(createAffaireIntakeUpload("22222222-2222-4222-8222-222222222222", formData))
      .rejects.toMatchObject({ status: 400, message: expect.stringMatching(/ne peut pas dépasser 20 fichiers/) });
    expect(from).not.toHaveBeenCalled();
    expect(() => __securityTesting__.validateAffaireIntakeUploadBatch(
      Array.from({ length: 20 }, (_value, index) => new File(["x"], `piece-${index}.pdf`)),
    )).not.toThrow();
  });

  it("rejects an excessive cumulative batch while preserving ordinary batches", () => {
    const first = new File(["x"], "lot-a.pdf");
    const second = new File(["x"], "lot-b.pdf");
    Object.defineProperty(first, "size", { value: 60 * 1024 * 1024 });
    Object.defineProperty(second, "size", { value: 50 * 1024 * 1024 });

    expect(() =>
      __securityTesting__.validateAffaireIntakeUploadBatch([first, second])
    ).toThrow(/volume cumule.*depasse 100 Mo/);
    expect(() =>
      __securityTesting__.validateAffaireIntakeUploadBatch([
        new File(["contenu"], "lot-legitime.pdf"),
      ])
    ).not.toThrow();
  });
});
