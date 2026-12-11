import { describe, expect, it } from "vitest";

import {
  formatOfferDate, offerLimitBlocks, offerLimitRubric, offerRunningHeader, offerValidUntil,
} from "@/lib/estimates/commercial-document-text";

describe("commercial document text", () => {
  it("adds the validity days to the estimate date in UTC, across a month, a year and a leap day", () => {
    expect(offerValidUntil("2026-12-09", 30)).toBe("2027-01-08");
    expect(offerValidUntil("2026-01-31", 1)).toBe("2026-02-01");
    expect(offerValidUntil("2028-02-28", 1)).toBe("2028-02-29");
    expect(offerValidUntil("2026-03-28", 2)).toBe("2026-03-30");
    expect(offerValidUntil("2026-06-15", 0)).toBe("2026-06-15");
  });

  // Revue de 2283fff9f : Date.UTC lisait 0099 comme 1999 ; une validité immense (acceptée par le contrat) levait RangeError.
  it("keeps years before 100 and returns null when the end date leaves four-digit years", () => {
    expect(offerValidUntil("0099-12-31", 1)).toBe("0100-01-01");
    expect(offerValidUntil("0001-01-01", 0)).toBe("0001-01-01");
    expect(offerValidUntil("9999-12-31", 0)).toBe("9999-12-31");
    expect(offerValidUntil("9999-12-31", 1)).toBeNull();
    expect(offerValidUntil("2026-12-09", 2_147_483_647)).toBeNull();
  });

  it("formats a frozen date without the local time zone, with a four-digit year", () => {
    expect(formatOfferDate("2026-12-09")).toBe("09/12/2026");
    expect(formatOfferDate("0099-12-31")).toBe("31/12/0099");
    expect(formatOfferDate("2026-10-01T12:00:00.000Z")).toBe("01/10/2026");
  });

  it("builds the header line of the pages after the cover", () => {
    expect(offerRunningHeader({ estimateReference: "HEX_D26042CM_V2", versionNumber: 2, dateDevis: "2026-12-09",
      projectName: "Résidence fictive" })).toBe("Offre HEX_D26042CM_V2 – Version 2 – 09/12/2026 – Résidence fictive");
    expect(offerRunningHeader({ estimateReference: null, versionNumber: 1, dateDevis: "2026-11-30",
      projectName: "Maison fictive" })).toBe("Offre – Version 1 – 30/11/2026 – Maison fictive");
    expect(offerRunningHeader({ estimateReference: null, versionNumber: 1, dateDevis: "2026-11-30",
      projectName: "  Maison\nfictive\r\n\tbâtiment B " })).toBe("Offre – Version 1 – 30/11/2026 – Maison fictive bâtiment B");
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

  it("reads a line holding only Conditions, Compris or Non compris as a rubric subtitle, whatever its case and colon", () => {
    expect(offerLimitBlocks("CONDITIONS :\n- Prix ferme\n  compris\nnon   compris:\n- Compte prorata\nNon compris en option\n- Non compris"))
      .toEqual([
        { kind: "heading", text: "Conditions" },
        { kind: "bullet", text: "Prix ferme" },
        { kind: "heading", text: "Compris" },
        { kind: "heading", text: "Non compris" },
        { kind: "bullet", text: "Compte prorata" },
        { kind: "paragraph", text: "Non compris en option" },
        { kind: "bullet", text: "Non compris" },
      ]);
    expect(offerLimitRubric("Non compris :")).toBe("Non compris");
    expect(offerLimitRubric("Conditions générales")).toBeNull();
  });
});
