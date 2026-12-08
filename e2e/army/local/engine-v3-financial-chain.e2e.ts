import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "e2e";

import { apiRequest, armyTest, ownEstimate, readEstimate, recordEvidence, saveLineEditsWithShortcut } from "../critical/fixtures";
import {
  checkpoint, fillCell, lockVersion, openV3Editor, prepareV3Draft, releaseVersion, seedLines,
  showStandardColumns, switchToExpertMode, type Envelope,
} from "./engine-v3-editor-support";
import { generatePdf, pdfText, storedPdfBytes } from "./engine-v3-emission-support";

// Independent half-up decimal calculation in cents. PU is rounded before multiplication by Q.
// 2.375 × 3,803 = 9,032 gross. The other two priced lines contribute 4,668 and 150.
// Discount 3.75% = 519, then round down by 31. Net tax bases: 8,673 at 10%, 4,627 at 20%.
armyTest("V3FRA01 fractional quantities reconcile in the editor, its duplicate and the downloaded PDF",
  { session: "army", tags: ["critical", "local", "engine-v3"], timeout: 300_000 }, async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const draft = await prepareV3Draft(ui, army, "V3FRA01");
    const lines = await seedLines(ui, army, draft, "fractional", [
      { title: "Tube posé", quantity: 2, unit_code: "ml", unit_price_ht_cents: 1234, h_mo_per_unit: 0.375,
        k_fo: 1.13625, k_fo_manual: true, k_mo: 1.1, labor_role_id: draft.tuyauteurId, pricing_status: "priced", tax_rate_bp: 1000 },
      { title: "Tube fourni", k_fo: 1.01, k_fo_manual: true, quantity: 3.555, unit_code: "ml", unit_price_ht_cents: 1000, pricing_status: "priced", tax_rate_bp: 2000 },
      { title: "Pose seule", quantity: 0.125, unit_code: "ml", h_mo_per_unit: 0.25, labor_role_id: draft.tuyauteurId, pricing_status: "priced", tax_rate_bp: 2000 },
      { title: "Prestation incluse", quantity: 4.675, unit_code: "ml", pricing_status: "included", tax_rate_bp: 1000 },
    ]);
    await lockVersion(browser, draft.versionId);
    const before = await readEstimate(browser, draft.versionId);
    const settings = await apiRequest(browser, "PATCH", `/api/estimates/${draft.versionId}`, {
      discount_bp: 375, discount_amount_cents: null, rounding_mode: "down", rounding_step_cents: 100,
      expected_content_revision: before.version.content_revision,
    }, { "if-match": before.version.updated_at });
    expect(settings.status).toBe(200);
    await releaseVersion(browser, draft.versionId);

    await switchToExpertMode(ui);
    await openV3Editor(ui, army, draft, "fractional");
    await showStandardColumns(ui);
    await fillCell(ui, "Quantité pour Tube posé", "2,375");
    await saveLineEditsWithShortcut(ui, draft.versionId, "Tube posé", army);

    const version = { totals: [13300, 1792, 15092] as [number, number, number], gross: 13850, applied: 519, commercialRounding: 31 };
    const expectedLines = [
      { quantity: 2.375, pu: 3803, net: 8673, tax: 867 },
      { quantity: 3.555, pu: 1313, net: 4483, tax: 896 },
      { quantity: 0.125, pu: 1200, net: 144, tax: 29 },
      { quantity: 4.675, pu: null, net: 0, tax: 0 },
    ];
    await checkpoint(ui, army, "fractional-saved", draft.versionId, {
      api: { version, lines: Object.fromEntries(lines.map((item, index) => [item.id, expectedLines[index]])) },
      screen: {
        chips: ["Total HT : 133,00 €", "Remise commerciale : -5,19 €", "Arrondi commercial : -0,31 €",
          "TVA 10 % : 8,67 €", "TVA 20 % : 9,25 €", "TVA : 17,92 €", "TTC à payer : 150,92 €"],
        rows: [{ id: lines[0].id, title: "Tube posé", pu: "38,03" },
          { id: lines[1].id, title: "Tube fourni", pu: "13,13" },
          { id: lines[2].id, title: "Pose seule", pu: "12,00" }],
      },
    });

    const copy = await apiRequest<Envelope<{ version_id: string }>>(browser, "POST", `/api/estimates/${draft.versionId}/duplicate`);
    expect([copy.status, copy.body.ok]).toEqual([201, true]);
    const versionId = copy.body.data.version_id;
    expect(versionId).not.toBe(draft.versionId);
    ownEstimate(army, { projectId: draft.projectId, versionId });
    await app.open("/dashboard/affaires");
    const record = (label: string, data: unknown) => recordEvidence(army, label, data);
    await generatePdf(browser, record, "fractional-copy", versionId);
    const frozen = await readEstimate(browser, versionId);
    expect(frozen.project.id).toBe(draft.projectId);
    expect(frozen.version).toMatchObject({ id: versionId, project_id: draft.projectId,
      calc_engine_version: 3, total_ht_cents: 13300, total_tax_cents: 1792, total_ttc_cents: 15092,
      calc_snapshot_content_revision: frozen.version.content_revision });
    expect(frozen.version.calc_snapshot_context).toMatchObject({ cost_subtotal_cents: 10965, tax_breakdown: [
      { rate_bp: 1000, base_cents: 8673, tax_cents: 867 }, { rate_bp: 2000, base_cents: 4627, tax_cents: 925 },
    ] });
    const rows = frozen.items.filter(i => i.item_type === "line").sort((a, b) => a.position - b.position);
    expect(rows.map(i => [i.quantity, i.snapshot_pu_ht_cents, i.line_total_ht_cents, i.line_tax_cents]))
      .toEqual(expectedLines.map(i => [i.quantity, i.pu, i.net, i.tax]));
    const bytes = await storedPdfBytes(browser, versionId);
    const pdf = await pdfText(bytes);
    const evidence = await record("fractional-pdf", { versionId, sourceVersionId: draft.versionId,
      sha256: pdf.sha256, text: pdf.text, snapshot: frozen.version.calc_snapshot_context });
    await writeFile(path.join(path.dirname(evidence.path), `${army.runPrefix}-fractional.pdf`), bytes);
    for (const row of [
      "Tube posé 2,375 ml 38,03 € 90,32 €", "Tube fourni 3,555 ml 13,13 € 46,68 €",
      "Pose seule 0,125 ml 12,00 € 1,50 €", "Prestation incluse 4,675 ml - Inclus",
      "Total HT brut 138,50 €", "Remise commerciale (3,75 %) -5,19 €", "Arrondi commercial -0,31 €",
      "Total HT net 133,00 €", "TVA 10 % sur 86,73 € 8,67 €", "TVA 20 % sur 46,27 € 9,25 €",
      "Total TTC 150,92 €",
    ]) expect(pdf.text).toContain(row);
  });

// PU imposé (décision du 08/12/2026), valeurs fictives. Tube cuivre : PR 57,08 € × K FO 1,25 = 71,35 € de déboursé
// unitaire, × c_FO 1,30 = PU calculé 92,76 € ; vendu 85,00 € : brut 12,5 × 85,00 = 1 062,50 €, écart -8,4 %. Le raccord
// garde son PU calculé (10,00 € × 1,01 × 1,30 = 13,13 €). Un coefficient de vente changé ensuite ne bouge que le raccord.
armyTest("V3FRA02 an imposed unit price drives the line, the footer, a new version and its PDF, whatever the sale coefficient",
  { session: "army", tags: ["critical", "local", "engine-v3"], timeout: 300_000 }, async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const draft = await prepareV3Draft(ui, army, "V3FRA02");
    const [tube, fitting] = await seedLines(ui, army, draft, "imposed-pu", [
      { title: "Tube cuivre", quantity: 12.5, unit_code: "ml", unit_price_ht_cents: 5708, k_fo: 1.25, k_fo_manual: true,
        pricing_status: "priced", tax_rate_bp: 2000 },
      { title: "Raccord", quantity: 2, unit_code: "u", unit_price_ht_cents: 1000, k_fo: 1.01, k_fo_manual: true,
        pricing_status: "priced", tax_rate_bp: 2000 },
    ]);

    await switchToExpertMode(ui);
    await openV3Editor(ui, army, draft, "imposed-pu");
    await showStandardColumns(ui);
    await fillCell(ui, "Prix de vente unitaire HT pour Tube cuivre", "85");
    await saveLineEditsWithShortcut(ui, draft.versionId, "Tube cuivre", army);
    await checkpoint(ui, army, "imposed-pu-saved", draft.versionId, {
      api: { version: { totals: [108876, 21775, 130651] },
        lines: { [tube.id]: { quantity: 12.5, pu: 8500, net: 106250, tax: 21250 }, [fitting.id]: { quantity: 2, pu: 1313, net: 2626, tax: 525 } } },
      screen: { chips: ["Total HT : 1 088,76 €"],
        rows: [{ id: tube.id, title: "Tube cuivre", pu: "85,00" }, { id: fitting.id, title: "Raccord", pu: "13,13" }] },
    });
    // The cell says the PU is imposed and how far it is from the computed PU; the cost inputs are untouched.
    await expect(screen.getByLabel("Écart avec le PU calculé pour Tube cuivre", { exact: true })).toHaveText(/^-8,4\s%$/u);
    const saved = (await readEstimate(browser, draft.versionId)).items.find((item) => item.id === tube.id)!;
    expect([saved.imposed_pu_ht_cents, saved.unit_price_ht_cents, Number(saved.k_fo)]).toEqual([8500, 5708, 1.25]);

    // A new version keeps the sold price; its sale coefficient then changes the fitting only.
    const copy = await apiRequest<Envelope<{ version_id: string }>>(browser, "POST", `/api/estimates/${draft.versionId}/duplicate`);
    expect([copy.status, copy.body.ok]).toEqual([201, true]);
    const versionId = copy.body.data.version_id;
    ownEstimate(army, { projectId: draft.projectId, versionId });
    await lockVersion(browser, versionId);
    const before = await readEstimate(browser, versionId);
    const settings = await apiRequest(browser, "PATCH", `/api/estimates/${versionId}`, {
      sale_coefficient_fo: 1.5, expected_content_revision: before.version.content_revision,
    }, { "if-match": before.version.updated_at });
    await recordEvidence(army, "imposed-pu-coefficient", { versionId, status: settings.status, body: settings.body });
    expect(settings.status).toBe(200);
    await releaseVersion(browser, versionId);
    const changed = await readEstimate(browser, versionId);
    const byTitle = (title: string) => changed.items.find((item) => item.item_type === "line" && item.title === title)!;
    expect({
      tube: [byTitle("Tube cuivre").imposed_pu_ht_cents, byTitle("Tube cuivre").pu_ht_cents, byTitle("Tube cuivre").line_total_ht_cents],
      fitting: [byTitle("Raccord").imposed_pu_ht_cents, byTitle("Raccord").pu_ht_cents, byTitle("Raccord").line_total_ht_cents],
      totals: [changed.version.total_ht_cents, changed.version.total_tax_cents, changed.version.total_ttc_cents],
    }).toEqual({ tube: [8500, 8500, 106250], fitting: [null, 1515, 3030], totals: [109280, 21856, 131136] });

    await app.open("/dashboard/affaires");
    const record = (label: string, data: unknown) => recordEvidence(army, label, data);
    await generatePdf(browser, record, "imposed-pu-copy", versionId);
    const pdf = await pdfText(await storedPdfBytes(browser, versionId));
    await record("imposed-pu-pdf", { versionId, sha256: pdf.sha256, text: pdf.text });
    for (const row of ["Tube cuivre 12,5 ml 85,00 € 1 062,50 €", "Raccord 2 u 15,15 € 30,30 €", "Total HT net 1 092,80 €"]) {
      expect(pdf.text).toContain(row);
    }
  });
