import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/browser-download", () => ({ downloadBlob: vi.fn() }));

import { downloadBlob } from "@/lib/browser-download";
import { downloadEstimatePdf } from "@/lib/estimates/pdf-client";

const SIGNED = "https://storage.example.invalid/storage/v1/object/sign/estimate-documents/t/p/v/" + "a".repeat(64) +
  ".pdf?token=fictive&download=HEX_D26042CM_V2.pdf";

// A ready job is not a delivered PDF. Keep transport/HTML failures separate from
// success; the real browser journey separately asserts a received PDF download.
describe("PDF download receipt", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it("rejects an HTML login response instead of saving it with a PDF extension", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<!doctype html><title>Connexion</title>")));
    await expect(downloadEstimatePdf("owned-version", { downloadUrl: SIGNED })).rejects.toThrow("Le fichier reçu n'est pas un PDF valide.");
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it("refuses a failed signed link instead of saving its body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"error":"InvalidJWT"}', { status: 400 })));
    await expect(downloadEstimatePdf("owned-version", { downloadUrl: SIGNED, downloadFilename: "HEX_D26042CM_V2.pdf" }))
      .rejects.toThrow("Impossible de télécharger le PDF.");
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  // Revue de 2283fff9f : le nom venait du statut A, les octets d'une seconde lecture qui pouvait suivre une publication B.
  it("reads the bytes from the signed link of the status that gives the name", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("%PDF-1.7 fictive", {
      headers: { "content-type": "application/pdf", "content-disposition": 'attachment; filename="autre.pdf"' },
    }));
    vi.stubGlobal("fetch", fetchMock);
    await downloadEstimatePdf("owned-version", { downloadUrl: SIGNED, downloadFilename: "HEX_D26042CM_V2.pdf" });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(SIGNED, { credentials: "same-origin" });
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "HEX_D26042CM_V2.pdf");
  });
});
