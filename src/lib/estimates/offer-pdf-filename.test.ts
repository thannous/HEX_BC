import { describe, expect, it } from "vitest";

import { offerPdfFilename, offerPdfFilenameFromSnapshot, withDownloadFilename } from "@/lib/estimates/offer-pdf-filename";

describe("offer PDF file name", () => {
  it("names the file after the frozen reference, which already carries the version", () => {
    expect(offerPdfFilename({ estimateReference: "HEX_D26042CM_V2", name: "Résidence fictive" })).toBe("HEX_D26042CM_V2.pdf");
  });

  it("falls back to the frozen affaire name, then to the historical placeholder", () => {
    expect(offerPdfFilename({ estimateReference: null, name: "Résidence fictive" })).toBe("Résidence_fictive.pdf");
    expect(offerPdfFilename({ estimateReference: null, name: "Rénovation l'Atelier & Cie" })).toBe("Rénovation_l'Atelier_&_Cie.pdf");
    expect(offerPdfFilename(null)).toBe("Devis_émis.pdf");
  });

  it("reads the same name from a stored copy, contract 1 or 2, and tolerates a historical document", () => {
    const project = { name: "Résidence fictive", reference: null, estimateReference: "HEX_D26042CM_V2", clientName: null, siteAddress: null };
    expect(offerPdfFilenameFromSnapshot({ schemaVersion: 2, project })).toBe("HEX_D26042CM_V2.pdf");
    expect(offerPdfFilenameFromSnapshot({ schemaVersion: 1, project: { ...project, estimateReference: null } }))
      .toBe("Résidence_fictive.pdf");
    expect(offerPdfFilenameFromSnapshot(null)).toBe("Devis_émis.pdf");
    expect(offerPdfFilenameFromSnapshot({ project: { name: 42 } })).toBe("Devis_émis.pdf");
  });

  // Revue de 2283fff9f : storage-js encodait deux fois le nom (`Devis_%C3%A9mis.pdf` dans Content-Disposition).
  it.each(["Devis_émis.pdf", "Rénovation_l'Atelier_&_Cie.pdf", "A&B.pdf"])(
    "sets the download name %s once on the signed link, keeping its token", (filename) => {
      const signed = withDownloadFilename("https://storage.example.invalid/storage/v1/object/sign/estimate-documents/a/b.pdf?token=fictive.jwt-part_1", filename);
      const url = new URL(signed);
      expect(url.searchParams.get("download")).toBe(filename);
      expect(url.searchParams.get("token")).toBe("fictive.jwt-part_1");
      expect([...url.searchParams.keys()]).toEqual(["token", "download"]);
      expect(url.search).not.toContain("%25");
    });

  it("replaces a download name the link already carries instead of adding a second one", () => {
    const url = new URL(withDownloadFilename("https://storage.example.invalid/sign/b.pdf?token=t&download=old.pdf", "Devis_émis.pdf"));
    expect(url.searchParams.getAll("download")).toEqual(["Devis_émis.pdf"]);
  });
});
