import { describe, expect, it } from "vitest";

import { offerPdfFilename, offerPdfFilenameFromSnapshot } from "@/lib/estimates/offer-pdf-filename";

describe("offer PDF file name", () => {
  it("names the file after the frozen reference, which already carries the version", () => {
    expect(offerPdfFilename({ estimateReference: "HEX_D26042CM_V2", name: "Résidence fictive" })).toBe("HEX_D26042CM_V2.pdf");
  });

  it("falls back to the frozen affaire name, then to the historical placeholder", () => {
    expect(offerPdfFilename({ estimateReference: null, name: "Résidence fictive" })).toBe("Résidence_fictive.pdf");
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
});
