import { describe, expect, it } from "vitest";

import {
  formatOfferDate, offerLimitBlocks, offerRunningHeader, offerValidUntil,
} from "@/lib/estimates/commercial-document-text";

describe("commercial document text", () => {
  it("adds the validity days to the estimate date in UTC, across a month, a year and a leap day", () => {
    expect(offerValidUntil("2026-12-09", 30)).toBe("2027-01-08");
    expect(offerValidUntil("2026-01-31", 1)).toBe("2026-02-01");
    expect(offerValidUntil("2028-02-28", 1)).toBe("2028-02-29");
    expect(offerValidUntil("2026-03-28", 2)).toBe("2026-03-30");
    expect(offerValidUntil("2026-06-15", 0)).toBe("2026-06-15");
  });

  it("formats a frozen date without the local time zone", () => {
    expect(formatOfferDate("2026-12-09")).toBe("09/12/2026");
  });

  it("builds the header line of the pages after the cover", () => {
    expect(offerRunningHeader({ estimateReference: "HEX_D26042CM_V2", versionNumber: 2, dateDevis: "2026-12-09",
      projectName: "Résidence fictive" })).toBe("Offre HEX_D26042CM_V2 – Version 2 – 09/12/2026 – Résidence fictive");
    expect(offerRunningHeader({ estimateReference: null, versionNumber: 1, dateDevis: "2026-11-30",
      projectName: "Maison fictive" })).toBe("Offre – Version 1 – 30/11/2026 – Maison fictive");
  });

  it("turns lines starting with a dash, a bullet or a star into bullets and keeps other lines as paragraphs", () => {
    expect(offerLimitBlocks("Prix pour une seule phase.\n- Percements\r\n  • Raccordement électrique\n\n* Équilibrage\n-\n-sans espace"))
      .toEqual([
        { kind: "paragraph", text: "Prix pour une seule phase." },
        { kind: "bullet", text: "Percements" },
        { kind: "bullet", text: "Raccordement électrique" },
        { kind: "bullet", text: "Équilibrage" },
        { kind: "paragraph", text: "-" },
        { kind: "paragraph", text: "-sans espace" },
      ]);
  });
});
