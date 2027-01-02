import { togglePreliminary } from "./preliminary";
import { freezeReference, withBasis } from "./offer-basis";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";

import { COMPANY_INFO } from "@/lib/company-info";
import type { ClientContract1, OfferTermsSnapshot } from "@/lib/estimates/offer-contract";
import { parseClientContract2Snapshot, type ClientContract2 } from "@/lib/estimates/offer-contract-v2";
import type { EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";
import { formatEstimateV3FooterAmount, formatEstimateV3Rate } from "@/lib/estimates/v3-document-presentation";

// PRECODE ONLY: renderer absent, not executed. No auth/DB/server.ts imports,
// mock/getter substitution, fake EstimateItems, prices recalculation or real CGV.
type Props = { templateA?: boolean; contract: ClientContract1 | ClientContract2; layout: EstimatePdfLayoutOptions; terms: OfferTermsSnapshot | null; allowDevelopmentTerms?: boolean; issuedCopy?: boolean };
type RenderAPI = {
  CommercialEstimateDocument: ComponentType<Props>;
  assertNothingClipped: (document: unknown) => void;
  renderCommercialEstimatePdf: (input: Props & { draftMissingQuantities?: ReadonlySet<string> }) => Promise<Buffer>;
};
const mutableCompany = COMPANY_INFO as unknown as ClientContract1["company"];
const originalCompany = structuredClone(mutableCompany);
const companyB: ClientContract1["company"] = {
  name: "CAPTURED COMPANY B", tagline: "CAPTURED TAGLINE B",
  address: { street: "CAPTURED STREET B", postalCode: "11111", city: "CAPTURED CITY B" },
  registeredOffice: { street: "CAPTURED OFFICE B", postalCode: "22222", city: "CAPTURED OFFICE CITY B" },
  phone: { landline: "CAPTURED LANDLINE B", mobile: "CAPTURED MOBILE B" },
  legal: { siret: "CAPTURED SIRET B", vat: "CAPTURED VAT B" },
};
let frozenCompanyB = structuredClone(companyB);
let renderer: RenderAPI;

function captured(): ClientContract1 {
  return {
    schemaVersion: 1,
    version: { id: "44444444-4444-4444-8444-444444444444", tenantId: "22222222-2222-4222-8222-222222222222",
      projectId: "33333333-3333-4333-8333-333333333333", number: 2, contentRevision: 7,
      calcEngineVersion: 1, dateDevis: "2026-10-13", validiteJours: 45, currency: "EUR",
      contractorRole: "principal", taxRateBp: 2000 },
    project: { name: "CAPTURED PROJECT A", reference: "CAPTURED REFERENCE A", estimateReference: "CAPTURED_OFFER_A_V2",
      clientName: "CAPTURED CLIENT A", siteAddress: "CAPTURED SITE A" },
    issuer: { userId: "11111111-1111-4111-8111-111111111111", displayName: "CAPTURED ISSUER A",
      displayRole: "CAPTURED ROLE A", phone: "01 00 00 00 01", email: "captured-issuer@example.invalid" },
    company: structuredClone(frozenCompanyB),
    rows: [{ kind: "line", id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", parentId: null, position: 0, depth: 0,
      title: "CAPTURED LINE A", quantity: 2, unit: "u", unitSaleHtCents: 7500, saleHtCents: 15000 }],
    totals: { saleHtCents: 15000, taxCents: 3000, calculatedTtcCents: 18000, payableTtcCents: 18000, roundingAdjustmentCents: 0 },
    exclusions: "CAPTURED LIMITS A",
  };
}
function layout(): EstimatePdfLayoutOptions {
  return { preset: "client_detailed", detailLevel: "lines", priceMode: "unit_and_total", density: "standard",
    showNumbering: true, showSectionSubtotals: true, conditionsPlacement: "auto", includeTerms: true };
}
function terms(): OfferTermsSnapshot {
  return { templateId: "88888888-8888-4888-8888-888888888888", title: "CAPTURED SYNTHETIC TERMS A",
    body: "TEST FIXTURE ONLY. No genuine legal review. CAPTURED CLAUSE A.", version: 1,
    legalReviewedAt: "2026-10-01T12:00:00.000Z", capturedAt: "2026-10-13T12:00:00.000Z" };
}
const normalized = (value: string) => value.replace(/\s+/g, " ").trim();
function htmlText(value: string): string {
  return normalized(value.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&apos;/g, "'"));
}

// PDF.js reads ACTUAL PDF bytes in a terminable worker. Standard fonts are local;
// no URLs/auth/DB, and a timer can really terminate CPU work in this worker.
const PDF_TEXT_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");
(async () => {
  const pdfjs = await import(workerData.moduleUrl);
  const loading = pdfjs.getDocument({ data: new Uint8Array(workerData.bytes),
    standardFontDataUrl: workerData.fonts, useWorkerFetch: false,
    useWasm: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: true });
  try {
    const document = await loading.promise;
    const pages = [];
    for (let page = 1; page <= document.numPages; page++) {
      const sheet = await document.getPage(page);
      const media = sheet.getViewport({ scale: 1 });
      if (Math.abs(media.width - 595.28) > 0.1 || Math.abs(media.height - 841.89) > 0.1) throw new Error("Not A4");
      const content = await sheet.getTextContent({ disableNormalization: true });
      if (workerData.checkFrame) {
        const number = content.items.find(item => item.str?.startsWith("Page " + page + " /"));
        if (!number || Math.abs(number.transform[5] - 21) > 2) throw new Error("Page number outside footer on page " + page);
        const office = content.items.find(item => item.str?.startsWith("Siège social"));
        if (!office || office.transform[5] > 58) throw new Error("Company details outside footer on page " + page);
        const viewport = sheet.getViewport({ scale: 0.5 });
        const target = document.canvasFactory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
        try {
          await sheet.render({ ...target, canvasContext: target.context, viewport }).promise;
          const pixel = y => target.context.getImageData(2, y, 1, 1).data;
          const top = pixel(1), bottom = pixel(target.canvas.height - 2);
          if (!(top[2] > top[0] && bottom[0] > bottom[2])) throw new Error("Incomplete gradient on page " + page);
        } finally { document.canvasFactory.destroy(target); }
      }
      pages.push(content.items.filter(item => typeof item.str === "string").map(item => item.str).join(" "));
    }
    parentPort.postMessage({ pages });
  } finally { await loading.destroy(); }
})().catch(error => parentPort.postMessage({ error: String(error.message) }));
`;

async function pdfText(bytes: Buffer, checkFrame = false): Promise<string[]> {
  const requireFromRepo = createRequire(path.resolve("package.json"));
  const worker = new Worker(PDF_TEXT_WORKER, { eval: true, workerData: {
    checkFrame, bytes: Uint8Array.from(bytes), moduleUrl: pathToFileURL(requireFromRepo.resolve("pdfjs-dist/legacy/build/pdf.mjs")).href,
    fonts: path.resolve("node_modules/pdfjs-dist/standard_fonts").replace(/\\/g, "/") + "/",
  } });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { void worker.terminate(); reject(new Error("PDF_TEXT_WORKER_TIMEOUT")); }, 10_000);
    worker.once("error", (error) => { clearTimeout(timeout); void worker.terminate(); reject(error); });
    worker.once("message", (result: { pages?: string[]; error?: string }) => {
      clearTimeout(timeout); void worker.terminate();
      if (result.error || !result.pages) reject(new Error(result.error ?? "Missing actual PDF text"));
      else resolve(result.pages.map(normalized));
    });
    worker.once("exit", (code) => { if (code !== 0) { clearTimeout(timeout); reject(new Error(`PDF worker exited ${code}`)); } });
  });
}

describe("captured commercial company — real HTML/PDF integration before renderer code", () => {
  beforeAll(async () => {
    // Capture real configuration B, then restore actual current A BEFORE renderer
    // import: cached or live current-company defaults must both fail the witness.
    Object.assign(mutableCompany, structuredClone(companyB));
    try { frozenCompanyB = structuredClone(mutableCompany); }
    finally { Object.assign(mutableCompany, structuredClone(originalCompany)); }
    // Written out: `vitest --changed` does not follow a computed path, and a pull request on the document would skip this file.
    const actual = {
      ...await import("@/components/estimate-document/CommercialEstimateDocument"),
      ...await import("@/components/estimate-document/CommercialEstimateHtml"),
    } as RenderAPI;
    renderer = {
      CommercialEstimateDocument: props => createElement(actual.CommercialEstimateDocument, { templateA: true, ...props }),
      renderCommercialEstimatePdf: props => actual.renderCommercialEstimatePdf({ templateA: true, ...props }),
      assertNothingClipped: actual.assertNothingClipped,
    };
  });

  it("renders captured company B with actual current company configuration A, preserving net PDF footer", async () => {
    const input: Props = { contract: captured(), layout: layout(), terms: terms() };
    const before = structuredClone(input);
    Object.assign(mutableCompany, structuredClone(originalCompany));
    try {
      const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)));
      const bytes = await renderer.renderCommercialEstimatePdf(input);
      expect(bytes.subarray(0, 4).toString()).toBe("%PDF");
      const pdf = normalized((await pdfText(bytes)).join(" "));
      for (const actual of [html, pdf]) {
        for (const expected of [frozenCompanyB.address.street, frozenCompanyB.phone.landline, frozenCompanyB.phone.mobile,
          frozenCompanyB.registeredOffice.street, frozenCompanyB.legal.siret, frozenCompanyB.legal.vat,
          input.contract.issuer.displayName, input.contract.project.clientName!, input.contract.project.siteAddress!]) {
          expect(actual).toContain(normalized(expected));
        }
        for (const current of [originalCompany.address.street, originalCompany.registeredOffice.street, originalCompany.legal.siret, originalCompany.legal.vat]) {
          expect(actual).not.toContain(current);
        }
        expect(actual).not.toMatch(/établissement principal/iu);
        expect(actual).toMatch(/150,00\s*€/); expect(actual).toMatch(/30,00\s*€/); expect(actual).toMatch(/180,00\s*€/);
        expect(actual).not.toContain("Remise");
      }
      expect(input).toEqual(before);
    } finally { Object.assign(mutableCompany, structuredClone(originalCompany)); }
  });

  it.each([false, true])("prints only the captured company contact above the main title (preliminary %s)", async (preliminary) => {
    const contract = captured();
    if (preliminary) contract.exclusions = togglePreliminary(contract.exclusions);
    const input = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)));
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    for (const text of [html, pages[0]!]) {
      const header = text.split(preliminary ? /préchiffrage/iu : /proposition commerciale/iu)[0]!;
      expect(header).toContain("CAPTURED STREET B 11111 CAPTURED CITY B");
      expect(header).toContain("Tél. CAPTURED LANDLINE B, Mob. CAPTURED MOBILE B");
      expect(header).not.toContain("Établissement principal");
    }
    expect(pages.slice(1).join(" ")).not.toContain("Tél. CAPTURED LANDLINE B");
    expect(pages[0]!.match(/préchiffrage/giu) ?? []).toHaveLength(preliminary ? 1 : 0);
  });

  it("uses the registered address if the company has no site or landline", async () => {
    const contract = captured();
    contract.company.logo = "";
    contract.company.address = { street: "", postalCode: "", city: "" };
    contract.company.phone.landline = "";
    const input = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const [cover] = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expect(cover).toContain("CAPTURED OFFICE B 22222 CAPTURED OFFICE CITY B Mob. CAPTURED MOBILE B");
    expect(cover).not.toContain("Tél.");
  });

  it("keeps captured legal chrome on actual continuation/conditions/terms PDF pages", async () => {
    const input: Props = { contract: captured(), layout: { ...layout(), conditionsPlacement: "new_page" }, terms: terms() };
    input.terms!.body = Array.from({ length: 10 }, (_, index) => `Clause ${index + 1} - CAPTURED TERMS A. Synthetic text only, no genuine approval.`).join("\n\n");
    Object.assign(mutableCompany, structuredClone(originalCompany));
    try {
      const bytes = await renderer.renderCommercialEstimatePdf(input);
      const pages = await pdfText(bytes, true);
      expect(pages).toHaveLength(4);
      for (const page of pages) {
        expect(page).toContain(frozenCompanyB.legal.siret); expect(page).toContain(frozenCompanyB.legal.vat);
        expect(page).not.toContain(originalCompany.legal.siret); expect(page).not.toContain(originalCompany.legal.vat);
      }
      expect(pages.join(" ")).toContain("CAPTURED LIMITS A");
      expect(pages.join(" ")).toContain("CAPTURED TERMS A");
    } finally { Object.assign(mutableCompany, structuredClone(originalCompany)); }
  });

  it("keeps the project number stable and prints the nonbinding notice without asking for a signature", async () => {
    const contract = captured();
    contract.project.estimateReference = "ABC-DEV-2604-31_V2";
    contract.project.reference = null;
    const old = renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, { contract, layout: layout(), terms: terms() }));
    expect(old).not.toMatch(/Référence projet|Référence interne/u);
    contract.project.reference = "ABC-DEV-2604-31";
    contract.exclusions = togglePreliminary(withBasis(["Plan A · réf. aabbccddeeff"], "Hors terrassement"));
    const input: Props = { contract, layout: layout(), terms: terms() };
    const html = renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input));
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input), true);
    expect(pages).toHaveLength(3);
    for (const text of [html, ...pages]) {
      expect(text).toMatch(/préchiffrage/iu);
      expect(text).toContain("Document non contractuel");
      expect(text).not.toMatch(/signature|validité|valable jusqu'au|émission|27\/11\/2026|annexe|CGV|CAPTURED CLAUSE A|CAPTURED SYNTHETIC TERMS/iu);
    }
    for (const cover of [htmlText(html), pages[0]]) {
      expect(cover).toContain("Date d'établissement 13/10/2026");
      expect(cover.match(/13\/10\/2026/g)).toHaveLength(1);
    }
    for (const text of [html, pages.join(" ")]) {
      expect(text).not.toContain("PRÉCHIFFRAGE SANS VALEUR CONTRACTUELLE");
      expect(text).toContain("ne nous engage pas");
      expect(text).toContain("ABC-DEV-2604-31_V2");
      expect(text).not.toContain("Référence projet");
      expect(text).toContain("Hors terrassement");
      expect(text).not.toContain("Bon pour accord du client");
    }
    expect(htmlText(html)).toContain("Informations de l'offre Date d'établissement 13/10/2026 Référence interne : ABC-DEV-2604-31 ");
    expect(html).not.toContain("Proposition commerciale");
    expect(pages[0]).toContain("PRÉCHIFFRAGE CAPTURED PROJECT A");
    expect(pages[0]).not.toContain("PROPOSITION COMMERCIALE");
    expect(pages[0]).toContain("Référence ABC-DEV-2604-31_V2 Référence interne ABC-DEV-2604-31 Version 2");
    const other = { ...input, templateA: false };
    const standardPages = await pdfText(await renderer.renderCommercialEstimatePdf(other));
    expect(standardPages[0]).toContain("PROPOSITION COMMERCIALE - PRÉCHIFFRAGE");
    expect(standardPages[0]).toContain("Date d'émission 13/10/2026");
    expect(standardPages[0]).not.toContain("Date d'établissement");
    expect(standardPages[0]).toContain("PRÉCHIFFRAGE SANS VALEUR CONTRACTUELLE");
    expect(standardPages[0]).toContain("Référence projet : ABC-DEV-2604-31");
    expect(standardPages.at(-1)).toContain("CAPTURED CLAUSE A");
    expect(standardPages.join(" ")).not.toContain("Bon pour accord");
    expect(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, other))).toContain("CAPTURED CLAUSE A");
    const issued = renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, { ...input, issuedCopy: true }));
    expect(issued).toContain("CAPTURED CLAUSE A");
    expect(issued).not.toContain("Bon pour accord");
    expect(pages[0]).toContain("une étude plus complète avant de vous remettre un devis ferme");
    expect(pages.join(" ")).not.toMatch(/signature|valable jusqu'au/iu);
  });

  it("sépare les références figées et les précisions dans le devis et le PDF", async () => {
    const contract = captured();
    contract.exclusions = withBasis(["Plan 71002 P03.pdf · réf. aabbccddeeff"], "Hors travaux annexes");
    const input: Props = { contract, layout: layout(), terms: terms() };
    const html = renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input));
    const pdf = (await pdfText(await renderer.renderCommercialEstimatePdf(input))).join(" ");
    for (const content of [html,pdf]) {
      expect(content).toContain("Documents de référence du chiffrage");
      expect(content).toContain("Plan 71002 P03.pdf");
      expect(content).toContain("Hors travaux annexes");
      expect(content.indexOf("Plan 71002")).toBeLessThan(content.indexOf("Hors travaux annexes"));
    }
  });

  it.each([false, true])("garde les noms longs, indices et dates de la copie émise (trame A %s)", async templateA => {
    const contract = captured();
    const name = "L’école_–_" + "W".repeat(220) + ".pdf";
    const line = freezeReference({ name, date: "2026-02-13", revision: "C04", marker: "aabbccddeeff" });
    contract.exclusions = withBasis([line], "Hors annexe");
    const input = { contract, templateA, issuedCopy: true, layout: { ...layout(), includeTerms: false }, terms: null };
    const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)));
    const pdf = (await pdfText(await renderer.renderCommercialEstimatePdf(input))).join(" ");
    for (const content of [html, pdf]) {
      const printed = content.replace(/\s/gu, "");
      expect(printed).toContain(name + ",indiceC04du13/02/2026");
      expect(printed.split(name)).toHaveLength(2);
      expect(content).not.toContain("aabbccddeeff");
      expect(content).toContain("Hors annexe");
    }
  });

  it("pagine les sources avant les prix et garde les taux HT explicites avec les précisions", async () => {
    const contract = captured();
    const names = Array.from({ length: 95 }, (_, i) => `Plan-${i}.pdf · réf. aabbccddeeff`);
    contract.exclusions = withBasis(names, [
      "Résumé : Pose de grilles", "Historique : Offre initiale", "Généralités", "Accès libre",
      "Travaux supplémentaires", "Pose | 48 € HT/h", "Option | 60 € TTC", "Délai d’exécution : Deux jours",
    ].join("\n"));
    const input = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expectChromeOnEveryPage(pages);
    const table = pages.findIndex(page => page.includes("CAPTURED LINE A"));
    expect(table).toBeGreaterThan(1);
    for (const name of names) expect(pages.slice(0, table).join(" ")).toContain(name);
    expect(pages[0]).toContain("Pose de grilles Offre initiale");
    expect(pages[0]).toContain("Voir le détail avant le tableau des prix.");
    expect(pages[0]).not.toContain("Plan-0.pdf");
    const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)));
    for (const content of [html, pages.at(-1)!]) {
      expect(content).toContain("Intervention Taux HT Pose 48 € HT/h");
      expect(content).toContain("Option | 60 € TTC");
      expect(content).toContain("Délai d'exécution Deux jours");
    }
  });

  // Devis PDF 2026-12-09: a cover, the quote table from page 2 under a header line, the « Conditions, précisions et
  // accord » page on its own page, then the CGV; « Page x / n » on every page. Only the frozen copy is read.
  it("lays out cover, table, conditions and accord, then the CGV, with a header line and page numbers", async () => {
    const contract = captured();
    contract.rows = [
      { kind: "section", id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", parentId: null, position: 0, depth: 0, number: "1",
        title: "CAPTURED LOT A", saleHtCents: 15000 },
      { ...captured().rows[0]!, parentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", depth: 1 } as ClientContract1["rows"][number],
    ];
    contract.exclusions = "CAPTURED PARAGRAPH A\n- CAPTURED BULLET A\n• CAPTURED BULLET B";
    for (const placement of ["auto", "new_page"] as const) {
      const input: Props = { contract, layout: { ...layout(), conditionsPlacement: placement }, terms: terms() };
      const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
      expect(pages).toHaveLength(4);
      pages.forEach((page, index) => expect(page).toContain(`Page ${index + 1} / 4`));
      const [cover, table, conditions, cgv] = pages as [string, string, string, string];
      expect(cover).toContain("PROPOSITION COMMERCIALE CAPTURED PROJECT A");
      expect(cover).toContain("Référence devis CAPTURED_OFFER_A_V2");
      expect(cover).toContain("Version 2 Date d'établissement 13/10/2026");
      expect(cover.match(/13\/10\/2026/g)).toHaveLength(1);
      expect(cover).not.toMatch(/date d.émission/i);
      // 2026-10-13 + 45 days, in UTC; the version's VAT rate right below (review of 2283fff9f).
      expect(cover).toContain("Valable jusqu'au 27/11/2026 TVA 20 %");
      // Section titles, never page positions (review of 2283fff9f).
      expect(cover).toContain("Conditions Voir « Conditions, précisions & accord »");
      expect(cover).toContain("Montant Voir « Récapitulatif financier »");
      expect(cover).not.toMatch(/dernière page|Voir page/u);
      expect(cover).not.toContain("CAPTURED LINE A");
      const header = "Offre CAPTURED_OFFER_A_V2 - Version 2 - 13/10/2026 - CAPTURED PROJECT A";
      expect(cover).not.toContain(header);
      for (const page of [table, conditions, cgv]) expect(page).toContain(header);
      expect(table).toContain("Désignation");
      expect(table).toContain("CAPTURED LOT A");
      expect(table).toContain("CAPTURED LINE A");
      expect(table).not.toContain("Récapitulatif financier");
      expect(conditions).toContain("CONDITIONS, PRÉCISIONS & ACCORD");
      expect(conditions).toContain("CAPTURED PARAGRAPH A - CAPTURED BULLET A - CAPTURED BULLET B");
      expect(conditions).not.toMatch(/[•-] [•-] CAPTURED BULLET/u);
      expect(conditions).toContain("Récapitulatif financier");
      expect(conditions).toMatch(/TVA 20 % 30,00\s*€/);
      expect(conditions).toMatch(/180,00\s*€/);
      expect(conditions).toContain("Bon pour accord du client");
      expect(conditions).toContain("Nom / Société");
      expect(conditions).toContain("Cachet et signature");
      expect(cgv).toContain("CAPTURED SYNTHETIC TERMS A");
    }
  });

  it("shows optional subtotals only in the price table, keeping the same financial summary", async () => {
    const contract = captured();
    const line = captured().rows[0]!;
    const lotA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const lotB = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    contract.rows = [
      { kind: "section", id: lotA, parentId: null, position: 0, depth: 0, number: "1", title: "CAPTURED LOT A", saleHtCents: 15000 },
      { ...line, parentId: lotA, depth: 1 },
      { kind: "section", id: lotB, parentId: null, position: 1, depth: 0, number: "2", title: "CAPTURED LOT B", saleHtCents: 4000 },
      { ...line, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", parentId: lotB, depth: 1, title: "CAPTURED LINE B", quantity: 1,
        unitSaleHtCents: 4000, saleHtCents: 4000 },
    ] as ClientContract1["rows"];
    contract.totals = { saleHtCents: 19000, taxCents: 3800, calculatedTtcCents: 22800, payableTtcCents: 22800, roundingAdjustmentCents: 0 };
    contract.exclusions = "Conditions\n- CAPTURED CONDITION\nNON COMPRIS :\n- CAPTURED EXCLUSION (Hors lot)";
    const render = async (options: Partial<EstimatePdfLayoutOptions>) => pdfText(await renderer.renderCommercialEstimatePdf({
      contract, layout: { ...layout(), includeTerms: false, ...options }, terms: null }));

    const [, table, conditions] = await render({}) as [string, string, string];
    // The rubric's title row carries no amount: its subtotal follows its last row.
    expect(table).toMatch(/1 CAPTURED LOT A CAPTURED LINE A 2 u 75,00\s*€ 150,00\s*€ Sous-total 1 CAPTURED LOT A 150,00\s*€ 2 CAPTURED LOT B/u);
    expect(table).toMatch(/CAPTURED LINE B 1 u 40,00\s*€ 40,00\s*€ Sous-total 2 CAPTURED LOT B 40,00\s*€/u);
    expect(conditions).toContain("Conditions - CAPTURED CONDITION Non compris - CAPTURED EXCLUSION (Hors lot)");
    expect(conditions).not.toContain("NON COMPRIS");
    expect(conditions).toContain("Récapitulatif financier");
    expect(conditions).not.toMatch(/Récapitulatif par rubrique|CAPTURED LOT|Sous-total/u);
    const standard = await pdfText(await renderer.renderCommercialEstimatePdf({
      templateA: false, contract, layout: { ...layout(), includeTerms: false }, terms: null,
    }));
    expect(standard[0]).not.toContain("Tél. CAPTURED LANDLINE B");
    expect(standard.at(-1)).toMatch(/Récapitulatif par rubrique 1 CAPTURED LOT A 150,00\s*€ 2 CAPTURED LOT B 40,00\s*€ Récapitulatif financier/u);
    expect(standard[1]).toBe(table);
    expect(standard.at(-1)).toContain("Merci d'approuver ce devis");
    expect(conditions).toContain("Pour accepter ce devis");
    expect((await render({ showSectionSubtotals: false })).at(-1)).toBe(conditions);

    // Without rubric amounts, or detailed at the first level only, neither subtotal rows nor the recap.
    for (const options of [{ showSectionSubtotals: false }, { detailLevel: 1 as const }]) {
      const text = (await render(options)).join(" ");
      expect(text, JSON.stringify(options)).not.toContain("Sous-total");
      expect(text, JSON.stringify(options)).not.toContain("Récapitulatif par rubrique");
    }
    // The first level only: each rubric title keeps its own amount.
    expect((await render({ detailLevel: 1 }))[1]).toMatch(/1 CAPTURED LOT A 150,00\s*€ 2 CAPTURED LOT B 40,00\s*€/u);
  });

  it("prints the reverse-charge notice under the summary and « Autoliquidation » as the cover's VAT", async () => {
    const contract = captured();
    contract.version.contractorRole = "subcontractor";
    contract.totals = { saleHtCents: 15000, taxCents: 0, calculatedTtcCents: 15000, payableTtcCents: 15000, roundingAdjustmentCents: 0 };
    contract.exclusions = null;
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expect(pages).toHaveLength(3);
    expect(pages[0]).toContain("TVA Autoliquidation");
    expect(pages[0]).toContain("Conditions Voir « Conditions, précisions & accord »");
    expect(pages[2]).toContain("Autoliquidation - TVA due par le preneur");
    const indicative = { ...input, contract: { ...contract, exclusions: togglePreliminary("Quantités transmises") } };
    const updated = await pdfText(await renderer.renderCommercialEstimatePdf(indicative));
    expect(updated).toHaveLength(3);
    const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, indicative)));
    for (const summary of [updated[2], html]) {
      expect(summary).toContain("TVA : Autoliquidation");
      expect(summary).not.toContain("TVA due par le preneur");
    }
    expect(pages[2]).not.toContain("Précisions et limites de prestation");
  });

  it("preserves the blank and zero quantity cells in an engine 1 draft PDF", async () => {
    const contract = captured();
    const line = contract.rows[0]!;
    if (line.kind !== "line") throw new Error("Expected the fixture line");
    const blank = { ...line, position: 1, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", title: "Blank", quantity: 0, saleHtCents: 0 };
    contract.rows.push(blank, { ...blank, position: 2, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", title: "Zero" });
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf({
      templateA: true, contract, layout: { ...layout(), includeTerms: false }, terms: null, draftMissingQuantities: new Set([blank.id]),
    }));
    expect(pages[1]).toContain("Blank - u");
    expect(pages[1]).toContain("Zero 0 u");
    expect(pages[1]).toContain("CAPTURED LINE A 2 u");
  });

  it("labels a wholly included V3 kit on the client page and PDF without exposing its components", async () => {
    const base = captured();
    const kit = { kind: "section", id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", parentId: null, depth: 0,
      number: "1", position: 0, title: "Fixation complète", saleHtCents: 0, kitMetier: true };
    const child = { ...kit, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", parentId: kit.id, depth: 1,
      number: "1.1", title: "Sous-ensemble interne" };
    const line = { kind: "line", id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", parentId: child.id, position: 0, depth: 2,
      title: "Accessoire interne", saleHtCents: 0, quantity: 1, unitCode: null, unitLabel: null, pricingStatus: "included",
      taxRateBp: 2000, unitSaleHtCents: null };
    const contract = parseClientContract2Snapshot({
      schemaVersion: 2, version: { ...base.version, calcEngineVersion: 3 }, project: base.project, issuer: base.issuer,
      company: base.company, exclusions: null, rows: [kit, child, line],
      totals: { grossHtCents: 0, commercialDiscountCents: 0, discountIntent: { kind: "none" }, commercialRoundingCents: 0,
        netHtCents: 0, taxByRate: [], taxCents: 0, payableTtcCents: 0, reverseCharge: false },
    });
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)));
    const pdf = (await pdfText(await renderer.renderCommercialEstimatePdf(input))).join(" ");
    for (const text of [html, pdf]) {
      expect(text).toContain("Fixation complète Inclus");
      expect(text).not.toContain(child.title);
      expect(text).not.toContain(line.title);
    }
    const mixed = parseClientContract2Snapshot({ ...contract, rows: [kit, child, line,
      { ...line, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", position: 1, pricingStatus: "for_memory" }] });
    const other = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, { ...input, contract: mixed })));
    expect(other).toContain("Fixation complète 0,00 €");
  });

  // Review of 2283fff9f, finding 1 (V3M02): a contract 2 whose only line is included has an empty VAT summary; the
  // cover still prints the version's rate under the validity, as the critical journey reads it.
  it("prints the version's VAT rate on the cover of a contract 2 without a priced line", async () => {
    const base = captured();
    const contract = parseClientContract2Snapshot({
      schemaVersion: 2, version: { ...base.version, calcEngineVersion: 3 }, project: base.project, issuer: base.issuer,
      company: base.company, exclusions: null,
      rows: [{ kind: "line", id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", parentId: null, position: 0, depth: 0,
        title: "CAPTURED INCLUDED LINE", saleHtCents: 0, quantity: 1, unitCode: "u", unitLabel: "u", pricingStatus: "included",
        taxRateBp: 2000, unitSaleHtCents: null }],
      totals: { grossHtCents: 0, commercialDiscountCents: 0, discountIntent: { kind: "none" }, commercialRoundingCents: 0,
        netHtCents: 0, taxByRate: [], taxCents: 0, payableTtcCents: 0, reverseCharge: false },
    });
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const text = normalized((await pdfText(await renderer.renderCommercialEstimatePdf(input)))
      .join("\n"));
    expect(text).toMatch(/Valable jusqu'au \d{2}\/\d{2}\/\d{4} TVA 20 %/u);

    const line = contract.rows[0]!;
    const make = (quantity: number | null) => ({ ...contract, rows: [
      { ...line, quantity, title: "Blank" },
      { ...line, quantity: 0, title: "Zero", id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", position: 1 },
    ] });
    expect(() => parseClientContract2Snapshot(make(null))).toThrow();
    const draft = await renderer.renderCommercialEstimatePdf({
      ...input, templateA: true, contract: parseClientContract2Snapshot(make(0)), draftMissingQuantities: new Set([line.id]),
    });
    const pages = await pdfText(draft);
    expect(pages[1]).toContain("Blank - u - Inclus");
    expect(pages[1]).toContain("Zero 0 u - Inclus");
  });

  // Review of 2283fff9f, finding 3: a 4 961-character bullet (under the 5 000 limit) overflowed A4 with `wrap={false}`.
  it("continues a long precision bullet on the next page with the footer and page number on every page", async () => {
    const contract = captured();
    // Capitals: wide enough for the bullet alone to exceed an A4 page.
    const words = Array.from({ length: 700 }, (_, index) => `MESURE${index}`).join(" ");
    const bullet = `${words} CAPTUREDLASTWORD`.slice(-4_955);
    expect(bullet.length).toBeLessThan(5_000);
    contract.exclusions = `CAPTURED PARAGRAPH A\n- ${bullet}\n- CAPTURED SHORT BULLET`;
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expect(pages.length).toBeGreaterThanOrEqual(4);
    pages.forEach((page, index) => {
      expect(page).toContain(`Page ${index + 1} / ${pages.length}`);
      expect(page).toContain(frozenCompanyB.legal.siret);
      expect(page).toContain(frozenCompanyB.registeredOffice.street);
    });
    const text = pages.join(" ");
    expect(pages.filter(page => page.includes("CONDITIONS, PRÉCISIONS & ACCORD"))).toHaveLength(1);
    expect(pages.at(-1)).toContain("à la suite du tableau des prix");
    expect(text).toContain("CAPTUREDLASTWORD");
    expect(text).toContain("CAPTURED SHORT BULLET");
    expect(text).toContain("Bon pour accord du client");
  });

  // Round 2 of the review: a bullet mark in absolute position stayed alone at a page bottom when its text moved on.
  it("never leaves a bullet mark alone at the bottom of a page", async () => {
    const bullets = Array.from({ length: 65 }, (_, index) =>
      `- CAPTURED BULLET ${index + 1} : prestation exclue de la présente offre, à la charge du maître d'ouvrage ou d'un autre corps d'état.`);
    // Leading paragraphs move the page break to a different point of a bullet each time.
    for (let paragraphs = 0; paragraphs <= 3; paragraphs += 1) {
      const contract = captured();
      contract.exclusions = [...Array.from({ length: paragraphs }, (_, index) => `CAPTURED PARAGRAPH ${index + 1}`), ...bullets].join("\n");
      const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
      const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
      expect(pages.filter((page) => page.includes("CAPTURED BULLET")).length).toBeGreaterThan(1);
      expect(pages.join(" ").match(/CAPTURED BULLET \d+/gu)).toHaveLength(bullets.length);
      for (const page of pages) {
        expect(page, "Pas de tiret isolé en fin de page").not.toMatch(/ -$/u);
        expect(page.match(/CAPTURED BULLET \d+/gu)?.length ?? 0, `${paragraphs} paragraphs`).toBe(page.match(/- CAPTURED BULLET \d+ /gu)?.length ?? 0);
      }
    }
  });

  it("simplifies previous standard titles on screen and paper without changing a captured text or its review", async () => {
    for (const title of ["Projet de CGV - Travaux B2B", "Conditions générales de vente - Travaux B2B"]) {
      const input = { contract: captured(), layout: layout(), terms: { ...terms(), title } };
      const before = structuredClone(input);
      const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)));
      const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
      for (const text of [html, pages.at(-1)!]) {
        expect(text).toContain("Conditions générales de vente");
        expect(text).not.toMatch(/projet de cgv|travaux b2b/iu);
        expect(text).toContain("CAPTURED CLAUSE A");
        expect(text).toContain("01/10/2026");
      }
      expect(input).toEqual(before);
    }
  });

  it.each([true, false])("measures the real A4 terms preview including its footer (template A %s)", async templateA => {
    const { renderTermsPreview } = await import("@/components/estimate-document/CommercialEstimateDocument");
    const input = { company: captured().company, templateA, title: "Conditions générales de vente",
      label: "Version des conditions : 3 du 01/10/2026", body: "1. ESSAIS - Texte témoin." };
    const pages = await pdfText(await renderTermsPreview(input), true);
    expect(pages).toHaveLength(1);
    for (const text of [input.label, "1. ESSAIS", "Texte témoin.", "Page 1 / 1"]) expect(pages[0]).toContain(text);
    expect(pages[0]).not.toMatch(/maquette|juridique|à valider/iu);
    await expect(renderTermsPreview({ ...input, body: "Ligne de texte.\n".repeat(110) })).rejects.toThrow(/dépassent une page/);
  });

  it("refuses a CGV annex that would require a second A4, without changing the captured clauses", async () => {
    const input: Props = { contract: captured(), layout: layout(), terms: terms() };
    const body = Array.from({ length: 60 }, (_, i) => `Clause ${i + 1} - CAPTURED TERMS A. Synthetic text only.`).join("\n\n");
    input.terms!.body = body;
    await expect(renderer.renderCommercialEstimatePdf(input)).rejects.toThrow("Les CGV dépassent une page A4");
    expect(input.terms!.body).toBe(body);
    const other = await pdfText(await renderer.renderCommercialEstimatePdf({ ...input, templateA: false }));
    expect(other.filter(p => p.includes("Clause ")).length).toBeGreaterThan(1);
    expect(other.at(-1)).toContain("Clause 60");
  });

  it.each([true, false])("normalizes punctuation only on display and keeps the original texts (template A %s)", async templateA => {
    const input: Props = { templateA, contract: captured(), layout: layout(), terms: terms() };
    input.contract.project.clientName = "L’atelier · client";
    input.contract.company.name = "L’entreprise — services";
    const line = input.contract.rows[0]!;
    if (line.kind === "line" && "unit" in line) line.unit = "N · m";
    input.contract.exclusions = "Résumé : L’ouvrage – accès\n- L’entreprise — protections";
    input.contract.rows[0]!.title = "L’installation — pose";
    input.terms!.body = "L’accord – texte fictif";
    const before = structuredClone(input);
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)));
    for (const visible of [pages.join(" "), html]) {
      expect(visible).toContain("L'atelier, client");
      expect(visible).toContain("L'entreprise - services");
      expect(visible).toContain("N · m");
      expect(visible.replaceAll("N · m", "")).not.toMatch(/[·‘’ʼ‐‑‒–—―]|\b(?:IA|AI|ChatGPT|OpenAI|Codex)\b/iu);
      expect(visible).toContain("L'installation - pose");
      expect(visible).toContain("L'accord - texte fictif");
    }
    expect(input).toEqual(before);
  });

  // Review of 2283fff9f, finding 4: the recap and the accord stay on one page, even after many short precisions.
  it("keeps the financial summary and the accord box on the same page", async () => {
    const contract = captured();
    contract.exclusions = Array.from({ length: 22 }, (_, index) => `- CAPTURED PRECISION ${index + 1} : prestation exclue de l'offre.`).join("\n");
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    // The cover names the summary too: look for the summary's own table.
    const recap = pages.findIndex((page) => page.includes("Récapitulatif financier Total HT"));
    expect(recap).toBeGreaterThan(1);
    expect(pages[recap]).toContain("Bon pour accord du client");
    expect(pages[recap]).toContain("Cachet et signature");
  });

  // Review of 2283fff9f, finding 6: a section title never ends a page without its first child row.
  it("keeps a section row on the page of its first child", async () => {
    let pushed = 0;
    for (let fillers = 18; fillers <= 30; fillers += 1) {
      const contract = captured();
      const filler = captured().rows[0]!;
      contract.rows = [
        ...Array.from({ length: fillers }, (_, index) => ({ ...filler, id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, "0")}`,
          position: index, title: `CAPTURED FILLER ${index + 1}` })),
        { kind: "section", id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", parentId: null, position: fillers, depth: 0, number: "9",
          title: "CAPTURED LATE SECTION", saleHtCents: 15000 },
        { ...filler, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", parentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", depth: 1,
          title: "CAPTURED LATE CHILD" },
      ] as ClientContract1["rows"];
      const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
      const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
      const section = pages.findIndex((page, index) => index > 0 && page.includes("CAPTURED LATE SECTION"));
      expect(pages[section], `${fillers} filler rows`).toContain("CAPTURED LATE CHILD");
      if (!pages[section]!.includes(`CAPTURED FILLER ${fillers} `)) pushed += 1;
    }
    // At least one filler count put the section on the last row of a page: it moved with its child.
    expect(pushed).toBeGreaterThan(0);
  });

  it("never opens a page with a rubric subtotal alone", async () => {
    let pushed = 0;
    for (let fillers = 22; fillers <= 32; fillers += 1) {
      const contract = captured();
      const filler = captured().rows[0]!;
      const lot = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      contract.rows = [
        { kind: "section", id: lot, parentId: null, position: 0, depth: 0, number: "1", title: "CAPTURED LOT", saleHtCents: 15000 },
        ...Array.from({ length: fillers }, (_, index) => ({ ...filler, id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, "0")}`,
          parentId: lot, depth: 1, position: index, title: `CAPTURED FILLER ${index + 1}` })),
      ] as ClientContract1["rows"];
      const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
      const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
      const subtotal = pages.findIndex((page) => page.includes("Sous-total 1 CAPTURED LOT"));
      expect(pages[subtotal], `${fillers} filler rows`).toContain(`CAPTURED FILLER ${fillers} `);
      if (subtotal > 1) pushed += 1;
    }
    // At least one filler count put the subtotal at the top of a new page: the last row moved with it.
    expect(pushed).toBeGreaterThan(0);
  });

  // Review of 366bef7e0: a block taller than a page was placed alone and clipped (last line, footer and page number lost).
  function expectChromeOnEveryPage(pages: string[]) {
    expect(pages.length).toBeGreaterThan(1);
    pages.forEach((page, index) => {
      expect(page, `page ${index + 1}`).toContain(`Page ${index + 1} / ${pages.length}`);
      expect(page, `page ${index + 1}`).toContain(frozenCompanyB.legal.siret);
    });
  }
  const lines = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`);

  // Review of the rubric subtotals, finding 2: regressions of the bottom padding moved into the cells. 41 lines after 6
  // rows fit with the row's bottom padding hanging over the page edge (the engine cut that padding alone); 53 lines is
  // the first round's case. Best effort only for a row taller than half a page: one that ends flush with a page bottom
  // still lets its subtotal open the next page (see `tableBlocks`).
  it("keeps the last lines of a long breaking designation with the rubric subtotal in the reviewed cases", async () => {
    for (const [count, fillerCount] of [[36, 0], [41, 6], [46, 20], [53, 0], [53, 6], [56, 0], [60, 20]] as const) {
      const contract = captured();
      const filler = captured().rows[0]!;
      const lot = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      contract.rows = [
        { kind: "section", id: lot, parentId: null, position: 0, depth: 0, number: "1", title: "CAPTURED LOT", saleHtCents: 15000 },
        ...Array.from({ length: fillerCount }, (_, index) => ({ ...filler, id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, "0")}`,
          parentId: lot, depth: 1, position: index, title: `CAPTURED FILLER ${index + 1}` })),
        { ...filler, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", parentId: lot, depth: 1, position: fillerCount,
          title: lines("LAST", count).join("\n") },
      ] as ClientContract1["rows"];
      const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
      const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
      expectChromeOnEveryPage(pages);
      const subtotal = pages.findIndex((page) => page.includes("Sous-total 1 CAPTURED LOT"));
      expect(pages[subtotal], `${count} lines after ${fillerCount} rows`).toContain(`LAST-${count} `);
    }
  });

  // Review of the limits subtitles, finding 3: a run of empty rubrics (subtitles only) paginates like plain text.
  it("paginates a run of consecutive limits subtitles without blowing up", async () => {
    const contract = captured();
    contract.exclusions = [...Array.from({ length: 80 }, (_, index) => ["Conditions", "Compris", "Non compris"][index % 3]), "- CAPTURED LAST BULLET"].join("\n");
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expectChromeOnEveryPage(pages);
    expect(pages.length).toBeLessThanOrEqual(6);
    const text = pages.join(" ");
    expect(text).toMatch(/(?<!Non )Compris - CAPTURED LAST BULLET/u);
    expect(text).toContain("Bon pour accord du client");
  });

  it("keeps long rubric titles in the body without overflowing the fixed sheets", async () => {
    const contract = captured();
    const line = captured().rows[0]!;
    const ids = ["cccccccc-cccc-4ccc-8ccc-cccccccccccc", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "ffffffff-ffff-4fff-8fff-ffffffffffff"];
    contract.rows = [
      { kind: "section", id: ids[0], parentId: null, position: 0, depth: 0, number: "1", title: lines("RECAP", 79).join("\n"), saleHtCents: 15000 },
      { ...line, parentId: ids[0], depth: 1 },
      { kind: "section", id: ids[1], parentId: null, position: 1, depth: 0, number: "2", title: "CAPTURED EMPTY LOT", saleHtCents: 0 },
      { kind: "section", id: ids[2], parentId: null, position: 2, depth: 0, number: "3", title: "CAPTURED LOT C", saleHtCents: 4000 },
      { ...line, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", parentId: ids[2], depth: 1, title: "CAPTURED LINE C", quantity: 1,
        unitSaleHtCents: 4000, saleHtCents: 4000 },
    ] as ClientContract1["rows"];
    contract.totals = { saleHtCents: 19000, taxCents: 3800, calculatedTtcCents: 22800, payableTtcCents: 22800, roundingAdjustmentCents: 0 };
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expectChromeOnEveryPage(pages);
    const detail = pages.slice(1, -1).join(" ");
    for (const entry of lines("RECAP", 79)) expect(detail.split(" ")).toContain(entry);
    expect(detail).toMatch(/Sous-total 3 CAPTURED LOT C 40,00\s*€/u);
    expect(pages.at(-1)).not.toMatch(/RECAP|CAPTURED LOT C|CAPTURED EMPTY LOT|Sous-total/);
    expect(pages.join(" ")).not.toContain("Récapitulatif par rubrique");
  });

  it("splits 35-line section and child titles, and a row taller than a page, without losing a line", async () => {
    const contract = captured();
    const filler = captured().rows[0]!;
    contract.rows = [
      { kind: "section", id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", parentId: null, position: 0, depth: 0, number: "1",
        title: lines("SECTION", 35).join("\n"), saleHtCents: 30000 },
      { ...filler, parentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", depth: 1, title: lines("CHILD", 35).join("\n") },
      { ...filler, id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", parentId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", position: 1,
        depth: 1, title: lines("LONG", 90).join("\n") },
    ] as ClientContract1["rows"];
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expectChromeOnEveryPage(pages);
    const words = new Set(pages.join(" ").split(" "));
    for (const line of [...lines("SECTION", 35), ...lines("CHILD", 35), ...lines("LONG", 90)]) expect(words).toContain(line);
  });

  // #1642: past about 16,000 pt of table, positions rounded to float32 made the engine take stacked rows for columns, lay
  // the whole table over one page and lose the rest, without an error.
  it.each([["the company's template", true], ["the standard template", false]] as const)("prints every row of a quote of 61 pages, with %s", async (_, templateA) => {
    const contract = captured();
    const filler = captured().rows[0]!;
    const lots = 50, perLot = 20;
    contract.rows = Array.from({ length: lots }, (_, lot) => {
      const id = `cccccccc-cccc-4ccc-8ccc-${String(lot).padStart(12, "0")}`;
      return [
        { kind: "section", id, parentId: null, position: lot, depth: 0, number: String(lot + 1), title: `CAPTURED LOT ${lot + 1}`, saleHtCents: perLot * 15000 },
        ...Array.from({ length: perLot }, (_, index) => ({ ...filler, id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(lot * perLot + index).padStart(12, "0")}`,
          parentId: id, depth: 1, position: index, title: `ROW-${lot * perLot + index + 1} ${"CAPTURED DESIGNATION ".repeat(index % 6)}` })),
      ];
    }).flat() as ClientContract1["rows"];
    contract.totals = { saleHtCents: 15000000, taxCents: 3000000, calculatedTtcCents: 18000000, payableTtcCents: 18000000, roundingAdjustmentCents: 0 };
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null, templateA };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expect(pages.length).toBeGreaterThan(55);
    expectChromeOnEveryPage(pages);
    const printed = pages.join(" ").match(/(?<= )ROW-\d+(?= )/gu) ?? [];
    expect(printed).toEqual(Array.from({ length: lots * perLot }, (_, index) => `ROW-${index + 1}`));
  });

  it("refuses a document whose content runs off a page, instead of printing it incomplete", () => {
    const page = (height: number) => ({ type: "PAGE", children: [
      { type: "VIEW", style: { position: "absolute" }, box: { top: 0, height: 5000 } },
      { type: "VIEW", box: { top: 44, height: 700 }, children: [{ type: "VIEW", box: { top: 20, height } }] },
    ] });
    expect(() => renderer.assertNothingClipped({ type: "DOCUMENT", children: [page(680), page(777)] })).not.toThrow();
    expect(() => renderer.assertNothingClipped({ type: "DOCUMENT", children: [page(680), page(52501)] })).toThrow(/des lignes manqueraient/u);
    expect(() => renderer.assertNothingClipped(undefined)).toThrow(/layout/u);
  });

  function manyRates(count: number): ClientContract2 {
    const base = captured();
    const rates = Array.from({ length: count }, (_, index) => 100 + index * 7);
    const taxCents = rates.reduce((sum, rateBp) => sum + rateBp, 0);
    return parseClientContract2Snapshot({
      schemaVersion: 2, version: { ...base.version, calcEngineVersion: 3 }, project: base.project, issuer: base.issuer,
      company: base.company, exclusions: null,
      rows: rates.map((taxRateBp, index) => ({ kind: "line", id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, "0")}`,
        parentId: null, position: index, depth: 0, title: `CAPTURED RATE LINE ${index + 1}`, saleHtCents: 10000, quantity: 1,
        unitCode: "u", unitLabel: "u", pricingStatus: "priced", taxRateBp, unitSaleHtCents: 10000 })),
      // A 100,00 € base per rate: its VAT in cents equals the rate in basis points.
      totals: { grossHtCents: count * 10000, commercialDiscountCents: 0, discountIntent: { kind: "none" }, commercialRoundingCents: 0,
        netHtCents: count * 10000, taxByRate: rates.map((rateBp) => ({ rateBp, baseHtCents: 10000, taxCents: rateBp })), taxCents,
        payableTtcCents: count * 10000 + taxCents, reverseCharge: false },
    });
  }

  it.each([true, false])("préfixe les désignations du portail et du PDF sans modifier les montants (trame A %s)", async templateA => {
    const base = manyRates(3);
    const priced = base.rows[0]!;
    const note = { ...priced, unitSaleHtCents: null, saleHtCents: 0 };
    const contract = parseClientContract2Snapshot({ ...base, rows: [
      { ...priced, title: "Compteur, pose seule, fourniture client", poseOnly: true },
      { ...base.rows[1], title: "Socle béton hors lot" },
      { ...base.rows[2], title: "FOURNITURE SEULE - Tube acier P235TR1 DN150" },
      { ...note, position: 3, id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "PM - Réservation", pricingStatus: "for_memory", poseOnly: true },
      { ...note, position: 4, id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", title: "Hors lot : Grutage", pricingStatus: "out_of_scope" },
    ] });
    const input = { templateA, contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)));
    const pdf = (await pdfText(await renderer.renderCommercialEstimatePdf(input))).join(" ");
    for (const text of [html, pdf]) {
      expect(text).toContain("POSE SEULE Compteur, fourniture client 1 u 100,00 € 100,00 €");
      expect(text).toContain("Socle béton hors lot 1 u 100,00 € 100,00 €");
      expect(text).toContain("FOURNITURE SEULE Tube acier P235TR1 DN150 1 u 100,00 € 100,00 €");
      expect(text.match(/FOURNITURE SEULE/g)).toHaveLength(1);
      expect(text).toContain("POUR MÉMOIRE Réservation 1 u - HORS LOT Grutage 1 u -");
      expect(text.match(/POSE SEULE|POUR MÉMOIRE|HORS LOT/g)).toEqual(["POSE SEULE", "POUR MÉMOIRE", "HORS LOT"]);
    }
    expect(contract.rows[0].title).toBe("Compteur, pose seule, fourniture client");
  });

  it("présente les deux montants et la mention d’autoliquidation du préchiffrage A sans déduction", async () => {
    const contract = manyRates(1);
    contract.exclusions = togglePreliminary("Limites");
    contract.version.contractorRole = "subcontractor";
    const totals = contract.totals;
    totals.reverseCharge = true;
    totals.taxByRate[0]!.taxCents = totals.taxCents = 0;
    totals.payableTtcCents = totals.netHtCents;
    const input = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input), true);
    expect(pages).toHaveLength(3);
    expect(pages[0]).toMatch(/Montant HT 100,00\s*€/u);
    for (const text of [pages[2]!, htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input)))]) {
      expect(text).toMatch(/Total HT 100,00\s*€ TVA : Autoliquidation Total TTC 100,00\s*€/u);
      expect(text).not.toMatch(/Total HT brut|Total HT net|TVA 0 %/u);
      expect(text.match(/TVA : Autoliquidation/gu)).toHaveLength(1);
    }
    const issued = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, { ...input, issuedCopy: true })));
    expect(issued).toContain("Total HT brut");
    expect(issued).toContain("Autoliquidation - TVA due par le preneur");
    expect(issued).not.toContain("Total TTC");
    const other = await pdfText(await renderer.renderCommercialEstimatePdf({ ...input, templateA: false }));
    expect(other.at(-1)).toContain("Total HT brut");
    expect(other.at(-1)).not.toContain("Total TTC");
    for (const deduction of ["commercialDiscountCents", "commercialRoundingCents"] as const) {
      totals.commercialDiscountCents = totals.commercialRoundingCents = 0;
      totals[deduction] = 100;
      totals.discountIntent = { kind: deduction === "commercialDiscountCents" ? "amount" : "none" };
      totals.payableTtcCents = totals.netHtCents = totals.taxByRate[0]!.baseHtCents = 9900;
      const adjusted = await pdfText(await renderer.renderCommercialEstimatePdf(input));
      expect(adjusted[0]).toMatch(/Montant HT 99,00\s*€/u);
      expect(adjusted.at(-1)).toContain(deduction === "commercialDiscountCents" ? "Remise commerciale" : "Arrondi commercial");
      expect(adjusted.at(-1)).toContain("Total HT net");
    }
    const ordinary = manyRates(1);
    ordinary.exclusions = contract.exclusions;
    const standard = await pdfText(await renderer.renderCommercialEstimatePdf({ ...input, contract: ordinary }));
    expect(standard.at(-1)).toContain("TVA 1 %");
    expect(standard.at(-1)).toMatch(/Total TTC 101,00\s*€/u);
  });

  for (const count of [15, 64, 150]) {
    it(`prints every row of a ${count}-rate financial summary, the totals and the accord`, async () => {
      const contract = manyRates(count);
      const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
      const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
      expectChromeOnEveryPage(pages);
      const text = pages.join(" ");
      expect(pages[0]).toContain("Voir le détail de la TVA par taux");
      expect(pages.at(-1)).toContain("Le détail de la TVA par taux figure");
      for (const { rateBp } of contract.totals.taxByRate) {
        expect(text).toMatch(new RegExp(`TVA ${formatEstimateV3Rate(rateBp)} % sur 100,00\\s*€`, "u"));
      }
      const total = (cents: number) => formatEstimateV3FooterAmount({ cents, deduction: false }, "EUR", "-").replace(/\s/gu, "\\s*");
      expect(text).toMatch(new RegExp(`Total TVA ${total(contract.totals.taxCents)}`, "u"));
      expect(text).toMatch(new RegExp(`Total TTC ${total(contract.totals.payableTtcCents)}`, "u"));
      expect(pages.filter(page => page.includes("CONDITIONS, PRÉCISIONS & ACCORD"))).toHaveLength(1);
      // The end of the card (Total TVA, Total TTC) stays with the accord.
      expect(pages.find((page) => page.includes("Cachet et signature"))).toMatch(/Total TVA .* Total TTC .* Bon pour accord du client/u);
    });
  }

  it("identifies the reference list after the single preliminary cover, even before the quote table", async () => {
    const contract = captured();
    const references = Array.from({ length: 101 }, (_, i) => `Plan de chantier ${i} · réf. abcd01234567`);
    contract.exclusions = togglePreliminary(withBasis(references, "Hors peinture"));
    const input = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input), true);
    expect(pages.findIndex(page => page.includes("Désignation"))).toBeGreaterThan(1);
    for (const page of pages.slice(1)) {
      expect(page).toContain("Préchiffrage CAPTURED_OFFER_A_V2 - Version 2 - Document non contractuel");
      expect(page).not.toContain("13/10/2026");
    }
    for (const reference of references) expect(pages.join(" ")).toContain(reference);
  });

  it("moves a 58-line site address into the detail document without losing lines", async () => {
    const contract = captured();
    contract.project.siteAddress = lines("ADR", 58).join("\n");
    expect(contract.project.siteAddress.length).toBeLessThan(1_000);
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expectChromeOnEveryPage(pages);
    expect(pages[0]).toContain("Voir le détail avant le tableau des prix.");
    expect(pages[0]).not.toContain("ADR-");
    expect(new Set(pages.slice(1).join(" ").split(" "))).toContain("ADR-58");
  });

  it("uses the captured date once on template A and preserves the historical HTML date elsewhere", () => {
    const contract = captured();
    contract.version.dateDevis = "0099-01-20";
    const render = (templateA: boolean) => htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument,
      { templateA, issuedCopy: true, contract, layout: layout(), terms: terms() })));
    const capturedHtml = render(true);
    expect(capturedHtml).toContain("Informations de l'offre Date d'établissement 20/01/0099");
    expect(capturedHtml.match(/20\/01\/0099/g)).toHaveLength(1);
    expect(capturedHtml).not.toContain("Le 20/01/");
    const html = render(false);
    const historical = new Intl.DateTimeFormat("fr-FR", { day: "2-digit", month: "2-digit", year: "numeric", timeZone: "UTC" });
    expect(html).toContain(`Le ${historical.format(new Date("0099-01-20"))}`);
    expect(html).not.toContain("20/01/0099");
  });

  // Review of 2283fff9f, finding 7: a multi-line affaire name stays on one header line; the cover keeps it whole.
  it("puts a multi-line affaire name on one clamped header line and keeps it whole on the cover", async () => {
    const contract = captured();
    contract.project.name = `CAPTURED PROJECT A\nBâtiment B — ${"réhabilitation lourde des logements ".repeat(6)}CAPTUREDNAMETAIL`;
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expect(pages[0]).toContain("CAPTUREDNAMETAIL");
    for (const page of pages.slice(1)) {
      expect(page).toContain("Offre CAPTURED_OFFER_A_V2 - Version 2 - 13/10/2026 - CAPTURED PROJECT A Bâtiment B");
      expect(page).not.toContain("CAPTUREDNAMETAIL");
    }
  });

  // Review of 2283fff9f, finding 9: a validity the contract accepts but no calendar date can hold prints in days.
  it("prints the validity in days when its end date is out of range", async () => {
    const contract = captured();
    contract.version.validiteJours = 2_147_483_647;
    const input: Props = { contract, layout: { ...layout(), includeTerms: false }, terms: null };
    const pages = await pdfText(await renderer.renderCommercialEstimatePdf(input));
    expect(pages[0]).toContain("Validité 2147483647 jours TVA 20 %");
    expect(pages[0]).not.toContain("Valable jusqu'au");
  });

  it("refuses missing captured company or incomplete included terms before rendering", async () => {
    const missingCompany = { contract: { ...captured(), company: null }, layout: layout(), terms: terms() };
    const missingTerms = { contract: captured(), layout: layout(), terms: null };
    for (const invalid of [missingCompany, missingTerms]) {
      expect(() => renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, invalid as unknown as Props))).toThrow();
      await expect(renderer.renderCommercialEstimatePdf({ ...invalid } as unknown as Props)).rejects.toThrow();
    }
  });

  it("keeps draft terms behind the explicit trusted development context", async () => {
    const draft: Props = { contract: captured(), layout: layout(), terms: {
      ...terms(), legalReviewedAt: null, isDraft: true,
    } };
    expect(() => renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, draft))).toThrow();
    await expect(renderer.renderCommercialEstimatePdf({ ...draft })).rejects.toThrow();
    const local: Props = { ...draft, allowDevelopmentTerms: true };
    expect(htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, local))))
      .toContain("CAPTURED SYNTHETIC TERMS A");
    const bytes = await renderer.renderCommercialEstimatePdf({ ...local });
    expect((await pdfText(bytes)).join(" ")).toContain("CAPTURED SYNTHETIC TERMS A");
  });

  // TI-768: the interlocutor frozen in the copy is printed under the client's name, each line only when filled.
  it("prints the captured interlocutor under the client, in HTML and in the PDF", async () => {
    const contract = captured();
    contract.project.clientContact = { name: "Camille Fictive", jobTitle: "Conductrice de travaux", phone: "06 00 00 00 09",
      email: "camille.fictive@example.invalid" };
    const input: Props = { contract, layout: layout(), terms: terms() };
    const html = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument, input))).replace(/&#x27;/g, "'");
    const pdf = normalized((await pdfText(await renderer.renderCommercialEstimatePdf(input)))
      .join(" "));
    for (const actual of [html, pdf]) {
      expect(actual).toContain("CAPTURED CLIENT A À l'attention de Camille Fictive Conductrice de travaux Tél. 06 00 00 00 09 camille.fictive@example.invalid");
    }

    const partial = captured();
    partial.project.clientContact = { name: "Camille Fictive", jobTitle: null, phone: null, email: null };
    const partialHtml = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument,
      { contract: partial, layout: layout(), terms: terms() }))).replace(/&#x27;/g, "'");
    expect(partialHtml).toContain("CAPTURED CLIENT A À l'attention de Camille Fictive Informations de l'offre Date d'établissement 13/10/2026 Référence interne : CAPTURED REFERENCE A");
    expect(partialHtml).toContain("Tél. CAPTURED LANDLINE B");
    expect(partialHtml.slice(partialHtml.indexOf("CAPTURED CLIENT A"))).not.toContain("Tél.");

    const withoutContact = htmlText(renderToStaticMarkup(createElement(renderer.CommercialEstimateDocument,
      { contract: captured(), layout: layout(), terms: terms() })));
    expect(withoutContact).not.toContain("attention de");
  });
});
