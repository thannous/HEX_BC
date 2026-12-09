import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/browser-download", () => ({ downloadBlob: vi.fn() }));

import { downloadBlob } from "@/lib/browser-download";
import { downloadEstimatePdf } from "@/lib/estimates/pdf-client";

// A ready job is not a delivered PDF. Keep transport/HTML failures separate from
// success; the real browser journey separately asserts a received PDF download.
describe("PDF download receipt", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it("rejects an HTML login response instead of saving it with a PDF extension", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<!doctype html><title>Connexion</title>")));
    await expect(downloadEstimatePdf("owned-version")).rejects.toThrow("Le fichier reçu n'est pas un PDF valide.");
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it("saves the PDF under the name of the ready status, the same as the e-mail attachment", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("%PDF-1.7 fictive", {
      headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="autre.pdf"' },
    })));
    await downloadEstimatePdf("owned-version", "HEX_D26042CM_V2.pdf");
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "HEX_D26042CM_V2.pdf");
  });
});
