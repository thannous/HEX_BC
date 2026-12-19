import { expect } from "e2e";

import { armyTest, readEstimate, recordEvidence } from "../critical/fixtures";
import { captureScreen, createV3Version, openPolicy3, seedLegacyAffaire, signUpCreatorOwner, type Ui } from "./engine-v3-creators-support";
import { eur, lineView, normalized, readConsistent, versionView, waitForDraftLease } from "./engine-v3-editor-support";
import {
  openAndCompare, preparePriceReuseFixture, seedSection, supply, readImposedMarks, readRows, renameReferenceLine, rowCheckbox,
  verifyAppliedPrices,
} from "./engine-v3-price-reuse-support";

// Reprise des prix d'un devis de référence (docs/metier/reprise-des-prix.md), sans IA : l'application ne fait
// aucun appel Decisions ni ChatGPT sans l'activation du serveur ; le rapprochement et l'écriture restent disponibles.
const options = (timeout: number) => ({ session: "army", tags: ["critical", "local", "engine-v3"], timeout }) as const;
const SUMMARY = "Identiques : 3 · À vérifier : 2 · Sans correspondance : 3";

armyTest("PRX01 reference prices are reused on identical articles after review, never on another diameter, unit or a manual price",
  options(480_000), async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    const owner = await signUpCreatorOwner(ui, army);
    const fixture = await preparePriceReuseFixture(ui, army, owner, "PRX01");
    const { T1, T2, T3, T4, T5, T6, T7, T8 } = fixture.lines;
    const { R1, R2, R3, R5, R7 } = fixture.references;
    const dialog = await openAndCompare(ui, army, fixture, "prx01");

    const compared = { summary: normalized(await dialog.getByTestId("price-reuse-summary").textContent()), rows: await readRows(ui) };
    await recordEvidence(army, "prx01-compared", compared);
    expect(compared).toEqual({
      summary: SUMMARY,
      rows: {
        // Identiques sans prix : retenues d'office. T6 porte déjà un prix saisi : jamais écrasée d'office.
        [T1.id]: { status: "identical", checked: true, reference: R1.id, origin: "Identique" },
        [T2.id]: { status: "identical", checked: true, reference: R2.id, origin: "Identique" },
        [T6.id]: { status: "identical", checked: false, reference: R2.id, origin: "Identique" },
        // « RBS » ou « papillon » en plus dans la référence : à confirmer ; le DN32 n'est jamais proposé pour un DN40.
        [T3.id]: { status: "to_review", checked: false, reference: R3.id, origin: "À confirmer" },
        // La pompe de la référence est « compris » (sans prix) ; le calorifuge y est au m², la ligne en ml.
        [T4.id]: { status: "new", checked: null, reference: null, origin: "" },
        [T5.id]: { status: "new", checked: null, reference: null, origin: "" },
        [T7.id]: { status: "to_review", checked: false, reference: R7.id, origin: "À confirmer" },
        [T8.id]: { status: "new", checked: null, reference: null, origin: "" },
      },
    });
    // Même client, même prix : la référence vend à c_FO 1, ce devis calcule à 1,30. Par défaut, le PU vendu est imposé
    // au centime sur chaque ligne reprise, et la comparaison le dit avant l'écriture.
    await expect(dialog.getByRole("checkbox", "Reprendre les PU vendus à l’identique", { exact: true })).toBeChecked();
    const marks = await readImposedMarks(ui);
    await recordEvidence(army, "prx01-imposed-marks", marks);
    expect(marks[T1.id]).toContain(`${eur(2955)} repris au centime (les saisies reprises donneraient ${eur(3338)} ici)`);
    expect(marks[T4.id]).toBeNull();
    // Sans activation serveur, les arbitres IA sont présentés mais inaccessibles : aucun appel facturé possible.
    await expect(dialog.getByLabel("Source d’IA", { exact: true })).toHaveValue("");
    await expect(dialog.getByRole("button", "Départager", { exact: true })).toBeDisabled();
    const unitNote = await browser.evaluate((id) =>
      document.querySelector(`[data-testid="price-reuse-row"][data-line-id="${id}"]`)?.textContent ?? "", T5.id);
    expect(unitNote).toContain("en m2 dans la référence");

    // La référence change après la comparaison : la reprise est refusée sans rien écrire, il faut comparer à nouveau.
    await renameReferenceLine(ui, army, fixture.reference.versionId, R5.id, "Pompe de relevage (fourniture entreprise générale)");
    const referenceBefore = await readEstimate(browser, fixture.reference.versionId);
    await rowCheckbox(dialog, T3.title).check();
    await dialog.getByRole("button", "Appliquer 3 reprises", { exact: true }).tap();
    await expect(dialog.getByText("Le devis de référence a changé depuis la comparaison. Relancez la comparaison.", { exact: true }))
      .toBeVisible({ timeout: 60_000 });
    const refused = await readConsistent(ui, fixture.target.versionId);
    expect([T1, T2, T3].map((line) => lineView(refused.items.find((item) => item.id === line.id)!).prFo)).toEqual([0, 0, 0]);

    await dialog.getByRole("button", "Comparer", { exact: true }).tap();
    await expect(dialog.getByTestId("price-reuse-summary")).toHaveText(SUMMARY, { timeout: 90_000 });
    await rowCheckbox(dialog, T3.title).check();
    await dialog.getByRole("button", "Appliquer 3 reprises", { exact: true }).tap();
    await expect(dialog).toBeHidden({ timeout: 60_000 });
    await verifyAppliedPrices(ui, army, fixture, "prx01", referenceBefore);
  });

armyTest("PRX03 the editor justifies different sale prices in the same quote and leaves commercial amounts intact",
  options(240_000), async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    const owner = await signUpCreatorOwner(ui, army);
    const anchor = await seedLegacyAffaire(army, owner, `ARMY-PRX03-${army.runPrefix}`);
    await openPolicy3(owner, army, "PRX03");
    const versionId = await createV3Version(ui, army, anchor.projectId, "Distribution fictive", { sale_coefficient_fo: 1 });
    await seedSection(ui, army, versionId, "RDC", [
      supply("Tube PVC DN 40", "ml", 10, 1200, { k_fo: 1.5, k_fo_manual: true }),
      supply("Tube PVC DN 50", "ml", 2, 3300),
      supply("Tube PVC DN 40", "u", 1, 7700),
      supply("Collier DN 40", "u", 5, 400),
    ], "prx03-rdc");
    await seedSection(ui, army, versionId, "R+1", [
      supply("Tube PVC DN40", "ml", 3, 1200, { k_fo: 2, k_fo_manual: true }),
      supply("Tube PVC DN40", "ml", 4, 0, { pricing_status: "included" }),
      supply("Collier DN 40", "u", 8, 400),
    ], "prx03-etage");
    async function commercialState() {
      const state = await readConsistent(ui, versionId);
      return {
        version: versionView(state), revision: state.version.content_revision,
        lines: state.items.filter((item) => item.item_type === "line").sort((a, b) => a.id.localeCompare(b.id)).map(lineView),
      };
    }
    const before = await commercialState();
    expect(before.lines.filter((line) => line.unit === "ml" && line.prFo === 1200).map((line) => line.pu).sort())
      .toEqual([1800, 2400]);
    const dialog = screen.getByRole("dialog", "Écarts de prix", { exact: true });
    async function openControl() {
      await waitForDraftLease(ui);
      await screen.getByRole("button", "Contrôles", { exact: false }).click();
      await screen.getByRole("button", "Écarts de prix", { exact: true }).press("Enter");
      await expect(dialog.getByRole("listitem")).toHaveCount(2);
    }
    await app.open(`/dashboard/estimates/${versionId}/edit`);
    await openControl();
    // TI-855: the control says what it read before any gap. Two groups of two lines among the six priced ones (the
    // DN 50 and the DN 40 sold by the unit stand alone, the « Inclus » line is not priced), one of them with a gap.
    await expect(dialog.getByTestId("estimate-price-gap-summary"))
      .toHaveText(/Rapprochements\s*2\s*Postes comparés\s*4\/6\s*Écarts\s*1/);
    const entries = normalized(await dialog.getByRole("list").textContent());
    expect(entries).toContain("RDC");
    expect(entries).toContain("R+1");
    expect(entries).toContain(eur(1800) + " / ml");
    expect(entries).toContain(eur(2400) + " / ml");
    const reason = "Accès en gaine occupée au R+1.";
    await dialog.getByLabel("Motif de l’écart").fill(reason);
    await dialog.getByRole("button", "Enregistrer le motif", { exact: true }).click();
    await expect(dialog.getByRole("status")).toContainText(reason);
    await browser.reload();
    await openControl();
    await expect(dialog.getByRole("status")).toContainText(reason);
    await captureScreen(ui, army, "prx03-motif-recharge");
    await dialog.getByRole("button", "Fermer", { exact: true }).click();
    // TI-855: the calculations and the send are two states. This draft has no PDF: the panel says so, beside what
    // lifts it, whatever its criteria count.
    const toggleFinalization = async () => {
      await screen.getByRole("button", "Contrôles", { exact: false }).click();
      await screen.getByTestId("estimate-editor-toggle-finalization-button").click();
    };
    await toggleFinalization();
    const delivery = screen.getByTestId("estimate-checklist-delivery");
    await expect(delivery).toHaveAttribute("data-state", "blocked");
    await expect(delivery).toContainText("PDF absent");
    await expect(delivery.getByRole("button", "Générer le PDF", { exact: true })).toBeVisible();
    await expect(screen.getByTestId("estimate-checklist-criteria-count")).toContainText("/5");
    await captureScreen(ui, army, "prx03-finalisation");
    await toggleFinalization();
    await expect(screen.getByTestId("estimate-checklist")).toHaveCount(0);
    await browser.setViewport({ width: 390, height: 844 });
    // TI-855: the narrow screen reads the HT, its tax and the TTC together, as the version stores them.
    const [ht, tax, ttc] = before.version.totals.map(Number);
    const figures = (text: string | null) => normalized(text).replace(/ /g, "");
    await expect.poll(async () => figures(await screen.getByTestId("estimate-mobile-totals").textContent()))
      .toBe(figures(`Total HT${eur(ht)}TVA 20 %${eur(tax)}TTC${eur(ttc)}`));
    await screen.getByTestId("estimate-mobile-display-button").click();
    await screen.getByTestId("estimate-mobile-display-sheet").getByRole("button", "Écarts de prix").click();
    await expect(dialog.getByRole("status")).toContainText(reason);
    expect(normalized(await dialog.getByRole("list").textContent())).toBe(entries);
    await captureScreen(ui, army, "prx03-motif-mobile");
    const after = await commercialState();
    expect(after).toEqual(before);
    await recordEvidence(army, "prx03-controle", { entries, reason, before, after });
  });
