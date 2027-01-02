import { expect, it } from "vitest";

import { sectionIds } from "./selection";
import { exportFilename } from "./filename";

const date = new Date("2026-06-07T22:04:05Z");
const host = "https://example.test/dashboard/profile";

it("keeps the Paris day and distinguishes simultaneous downloads on a local server", () => {
  const name = () => exportFilename({ format: "zip", items: ["assemblies"], extras: [], incomplete: false }, date, "http://localhost:3001");
  expect(name()).toMatch(/^MG1_DEV-3001_Ouvrages-et-compositions_2026-06-08_00h04m05_[a-f0-9]{16}\.zip$/);
  expect(name()).not.toBe(name());
});

it("labels the selection in catalogue order and flags missing quotes without naming the client", () => {
  const name = exportFilename({ format: "zip", items: ["quotes", "articles"], extras: ["pdf"], incomplete: true }, date, host);
  expect(name).toMatch(/^MG1_Articles_Devis_PDF_Incomplet_/);
  expect(exportFilename({ format: "zip", items: sectionIds, extras: ["pdf", "internal"], incomplete: false }, date, host))
    .toMatch(/^MG1_Export-toutes-rubriques_PDF_Sous-details-internes_/);
});

it("keeps the internal warning in a long selection and ignores options outside the selection", () => {
  const name = exportFilename({
    format: "zip", items: sectionIds.filter(key => key !== "labor"), extras: ["pdf", "internal"], incomplete: true,
  }, date, "http://localhost:3001");
  expect(name).toContain("_PDF_Sous-details-internes_Incomplet_");
  expect(name.length).toBeLessThan(255);
  expect(exportFilename({ format: "zip", items: ["summary"], extras: ["internal"], incomplete: false }, date, host))
    .not.toContain("internes");
});

it("describes the Word chapters once, including optional drafts", () => {
  expect(exportFilename({ format: "docx", chapters: ["suppliers", "clients", "clients", "drafts"] }, date, host))
    .toMatch(/^MG1_Trames-Clients-Fournisseurs-Brouillons_.*\.docx$/);
  expect(exportFilename({ format: "docx", chapters: ["drafts"] }, date, host)).toMatch(/^MG1_Brouillons-fournisseurs_/);
});
