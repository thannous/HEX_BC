import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

import { recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readOwnedEntries } from "./item-table-support";
import { describe, expect, nativeTest as test, type NativeUi } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";

// « Tracer puis choisir » (#1198) on a fictional sheet of no trade, read by an analysis: from the detail of one poste in
// metres, the estimator traces a run and adds it to another poste of the list; traces a line, erases it, brings it back
// and erases it again with Escape, nothing written; then traces the line once more and creates a poste for it, named
// after the label printed beside it, and retains its total on this plan in the same gesture.

const SHEET = { width: 595, height: 842 } as const;
/** 1 m of the building at 1/50 is 20 mm of paper. */
const POINTS_PER_METRE_AT_50 = 20 / (25.4 / 72);
/** A printed dimension of 5 m, a run of 7 m, a line of 6 m with its label (of no trade). */
const DIMENSION = { y: 250, from: 100, to: 100 + 5 * POINTS_PER_METRE_AT_50 } as const;
const RUN = { y: 150, from: 100, to: 100 + 7 * POINTS_PER_METRE_AT_50 } as const;
const LINE = { y: 620, from: 100, to: 100 + 6 * POINTS_PER_METRE_AT_50 } as const;
const LINE_LABEL = "Ligne L1 Ø100";

/** Nine fictional pages, each with the same sheet: the dimension, the run, and the line under its printed label. */
async function tracePickPlanPdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 9; page += 1) {
    const sheet = document.addPage([SHEET.width, SHEET.height]);
    sheet.drawText(`Plan fictif - page ${page}`, { x: 60, y: 790, size: 14, font });
    const line = (x0: number, y0: number, x1: number, y1: number, thickness = 0.7) =>
      sheet.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness, color: rgb(0, 0, 0) });
    line(DIMENSION.from, DIMENSION.y, DIMENSION.to, DIMENSION.y, 0.3);
    line(DIMENSION.from, DIMENSION.y - 6, DIMENSION.from, DIMENSION.y + 6, 0.3);
    line(DIMENSION.to, DIMENSION.y - 6, DIMENSION.to, DIMENSION.y + 6, 0.3);
    sheet.drawText("5,00", { x: (DIMENSION.from + DIMENSION.to) / 2 - 10, y: DIMENSION.y + 6, size: 9, font });
    line(RUN.from, RUN.y, RUN.to, RUN.y, 1.2);
    line(LINE.from, LINE.y, LINE.to, LINE.y, 1.2);
    sheet.drawText(LINE_LABEL, { x: (LINE.from + LINE.to) / 2 - 30, y: LINE.y + 5, size: 8, font });
  }
  return Buffer.from(await document.save());
}

/** A tap of the mouse on a point of the sheet, given in PDF points (y up); taps centimetres apart, never a double tap. */
async function tapSheet(ui: NativeUi, x: number, y: number) {
  const box = await ui.locator('[data-testid="mesures-main-calque"]').boundingBox();
  if (!box) throw new Error("Le plan n’est pas affiché.");
  const at = { x: box.x + (x / SHEET.width) * box.width, y: box.y + (1 - y / SHEET.height) * box.height };
  await ui.mouse.move(at.x, at.y);
  await ui.mouse.down();
  await ui.mouse.up();
}

async function calibrateSheet(ui: NativeUi) {
  const detail = ui.locator('[data-testid="poste-detail"]');
  const windows = detail.getByRole("toolbar", "Fenêtres", exact);
  await windows.getByRole("button", "Mesures à la main", exact).click();
  const panel = detail.getByTestId("mesures-main-panneau");
  await panel.getByRole("button", "Poser l’échelle", exact).click();
  await tapSheet(ui, DIMENSION.from, DIMENSION.y);
  await tapSheet(ui, DIMENSION.to, DIMENSION.y);
  const card = detail.getByTestId("mesures-main-trait");
  await card.getByLabel("Longueur réelle de la cote").fill("5");
  await card.getByRole("button", "Poser l’échelle", exact).click();
  await expect(panel.getByTestId("mesures-main-echelle")).toContainText(/échelle posée à la main · 1\/(49|50)/);
  await windows.getByRole("button", "Mesures à la main", exact).click();
}

const exact = { exact: true } as const;
const traces = (projectId: string) => querySql(`select item_id::text from public.takeoff_plan_traces
  where project_id = '${projectId}' and removed_at is null order by created_at;`);

describe("Tracer puis choisir", () => {
  test("TPC01 trace puis ajoute à un autre poste, efface puis rétablit, crée un poste depuis le tracé et retient son total",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 }, async ({ ui }) => {
      const { app, army, screen } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "TPC" });
      const shown = "Ouvrage linéaire A fictif";
      const other = "Ouvrage linéaire B fictif";
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-TPC`, labels: [shown, other], unit: "m",
        plans: [{ name: "plan-niveau.pdf", pdf: await tracePickPlanPdf(),
          measures: { [shown]: { quantity: null, page: null, outcome: "uncertain" }, [other]: { quantity: null, page: null, outcome: "uncertain" } } }] });
      // The seed lists its postes without the sources the list keeps for them (a later revision carries an item by its
      // source): recorded here, a poste created from the tracé can join the list.
      await querySql(`insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind, accepted_in_revision, accepted_by)
        select tenant_id, project_id, source_key, item_id, 'origin', 1, '${owner.userId}' from public.takeoff_list_revision_entries
        where project_id = '${seeded.projectId}' on conflict do nothing;`);
      const plan = seeded.plans[0];
      const detailUrl = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${seeded.items[shown]}`
        + `&plan=${plan.fileId}&lecture=${plan.jobId}`;
      await app.open(detailUrl);
      await waitForHydration(ui.browser);
      const detail = ui.locator('[data-testid="poste-detail"]');
      const tools = detail.getByRole("toolbar", "Outils du plan", exact);
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });

      // The page's scale posed by hand on the printed dimension, as for any tracé.
      await calibrateSheet(ui);
      const card = detail.getByTestId("mesures-main-trait");

      // 1. The run traced for no poste, then added to the other poste of the list: nothing written before the choice.
      await tools.getByRole("button", "Tracer puis choisir", exact).click();
      await expect(card).toContainText("Tracez sans choisir de poste");
      await tapSheet(ui, RUN.from, RUN.y);
      await tapSheet(ui, RUN.to, RUN.y);
      await card.getByRole("button", "Terminer", exact).click();
      const window = screen.getByRole("dialog", /^Longueur tracée : [67],\d\d m$/);
      await expect(window).toContainText("Rien n’est enregistré avant votre choix.");
      expect(await traces(seeded.projectId)).toEqual([]);
      await expect(window.getByRole("radio", new RegExp(`^${shown}`))).toBeChecked();
      const chosen = await app.screenshot("tracer-choisir-fenetre");
      await window.getByRole("radio", new RegExp(`^${other}`)).check();
      await window.getByRole("button", "Ajouter", exact).click();
      await expect(detail.getByTestId("poste-detail-notice")).toHaveText(`Tracé ajouté à « ${other} ».`);
      expect(await traces(seeded.projectId)).toEqual([seeded.items[other]]);

      // 2. The line traced, erased, brought back, then erased by Escape: nothing written.
      await tapSheet(ui, LINE.from, LINE.y);
      await tapSheet(ui, LINE.to, LINE.y);
      await card.getByRole("button", "Terminer", exact).click();
      await screen.getByRole("dialog", /^Longueur tracée/).getByRole("button", "Effacer", exact).click();
      await expect(detail.getByTestId("tracer-choisir-efface")).toContainText("Tracé effacé.");
      await detail.getByTestId("tracer-choisir-efface").getByRole("button", "Rétablir", exact).click();
      await expect(screen.getByRole("dialog", /^Longueur tracée : [56],\d\d m$/)).toBeVisible();
      await ui.keyboard.press("Escape");
      await expect(screen.getByRole("dialog", /^Longueur tracée/)).toHaveCount(0);
      expect(await traces(seeded.projectId)).toEqual([seeded.items[other]]);

      // 3. The line traced once more, a poste created for it, named after its label, and its total retained here.
      await tapSheet(ui, LINE.from, LINE.y);
      await tapSheet(ui, LINE.to, LINE.y);
      await card.getByRole("button", "Terminer", exact).click();
      const creating = screen.getByRole("dialog", /^Longueur tracée/);
      await creating.getByRole("button", "Créer un poste…", exact).click();
      const name = creating.getByLabel("Désignation du poste", exact);
      await expect(name).toHaveValue(LINE_LABEL);
      await name.fill("Ouvrage créé fictif");
      await expect(creating.getByRole("radio", "m", exact)).toBeChecked();
      await expect(creating.getByTestId("tracer-choisir-retenir")).toHaveText(/^Retenir [56],\d\d m \(1 tracé sur ce plan\)$/);
      const announced = /Retenir (\d+,\d\d) m/.exec(await creating.getByTestId("tracer-choisir-retenir").textContent() ?? "")![1];
      const created = await app.screenshot("tracer-choisir-creer");
      await creating.getByRole("button", "Créer et retenir", exact).click();
      await expect(detail.getByTestId("poste-detail-notice"))
        .toHaveText(`Poste « Ouvrage créé fictif » créé avec ce tracé : ${announced} m retenus sur ce plan.`);
      // The only entry of the affaire is the new poste's, on this plan; its tracé is the second one laid.
      const entries = await readOwnedEntries(seeded.projectId);
      expect(entries).toEqual([expect.objectContaining({ quantity: Number(announced.replace(",", ".")), unit: "m",
        category: "documented_calculation" })]);
      const newId = entries[0].item_id;
      expect(Object.values(seeded.items)).not.toContain(newId);
      expect(await traces(seeded.projectId)).toEqual([seeded.items[other], newId]);
      expect(entries[0].note).toMatch(/^Mesuré à la main sur le plan : 1 tracé/);
      await recordEvidence(army, "TPC01", { projectId: seeded.projectId, plan: plan.fileId, created: newId, announced, entries,
        screenshots: [chosen, created] });
    });
});

describe("Proposition de conduite", () => {
  test("TPC02 vérifie la preuve, applique puis retient une seule fois le même tronçon, avec ses preuves et son chiffrage",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 }, async ({ ui }) => {
      const { app, army, screen } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "TPC2" });
      const wrong = "EF - Cuivre DN20", actual = "EF - Cuivre DN25", second = "ECS - Cuivre DN32";
      const document = await PDFDocument.load(await tracePickPlanPdf());
      const sheet = document.getPage(1);
      sheet.drawText(actual, { x: 180, y: 460, size: 8 });
      sheet.drawLine({ start: { x: 183, y: 457 }, end: { x: 165, y: 420 }, color: rgb(0,0,0), thickness: 0.6 });
      sheet.drawLine({ start: { x: 80, y: 420 }, end: { x: 400, y: 420 }, color: rgb(0,0.5,1), thickness: 1 });
      sheet.drawText(second, { x: 180, y: 380, size: 8 });
      sheet.drawLine({ start: { x: 183, y: 377 }, end: { x: 165, y: 340 }, color: rgb(0,0,0), thickness: 0.6 });
      sheet.drawLine({ start: { x: 80, y: 340 }, end: { x: 280, y: 340 }, color: rgb(1,0.2,0), thickness: 1 });
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-TPC2`, labels: [actual,wrong,second], unit: "m",
        plans: [{ name: "reseau-fictif.pdf", pdf: Buffer.from(await document.save()),
          measures: Object.fromEntries([actual,wrong,second].map(label => [label, {quantity:null, page:null, outcome:"uncertain" as const}])) }] });
      const plan = seeded.plans[0];
      const url = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${seeded.items[actual]}&plan=${plan.fileId}&lecture=${plan.jobId}&page=2`;
      const open = async () => {
        await app.open(url);
        await waitForHydration(ui.browser);
        await expect(screen.getByTestId("mesures-main-calque")).toBeVisible({timeout:60_000});
      };
      const ask = async () => {
        await screen.getByRole("button","Actions",exact).click();
        await screen.getByRole("menuitem","Proposer un tracé de conduite",exact).click();
      };
      await open();
      await ask();
      await screen.getByLabel("Diamètre nominal recherché (DN)").fill("20");
      await screen.getByRole("button","Chercher le tracé",exact).click();
      const branches = screen.getByLabel("Tronçon à vérifier");
      const branch = branches.getByRole("option", /EF DN25/);
      await branches.selectOption({ value: (await branch.getAttribute("value"))! });
      await expect(screen.getByText("Le PDF indique DN25.", {exact:false})).toBeVisible({timeout:60_000});
      await screen.getByRole("button", "Garder l’écart à vérifier", exact).click();
      await expect(screen.getByRole("button", "Écart gardé sur cet appareil", exact)).toBeDisabled();
      await screen.getByRole("button","Étalonner ici",exact).click();
      await expect(screen.getByText(/d’au moins 1 cm sur la feuille/)).toHaveCount(1);
      // The reader has returned to the full page for the printed dimension.
      await expect.poll(async () => {
        const card = await ui.locator('[data-testid="mesures-main-calque"]').boundingBox();
        if (!card) return false;
        return ui.browser.evaluate((pt) => Boolean(globalThis.document.elementFromPoint(pt.x,pt.y)?.closest('[data-testid="mesures-main-calque"]')),
          { x: card.x + DIMENSION.from / SHEET.width * card.width, y: card.y + (1-DIMENSION.y/SHEET.height)*card.height });
      }).toBe(true);
      await tapSheet(ui, DIMENSION.from, DIMENSION.y);
      await tapSheet(ui, DIMENSION.to, DIMENSION.y);
      const scale = screen.getByTestId("mesures-main-trait");
      await scale.getByLabel("Longueur réelle de la cote").fill("5");
      await scale.getByRole("button","Poser l’échelle",exact).click();
      await expect(screen.getByRole("region","Tracé de conduite proposé",exact)).toContainText("en plan");
      await screen.getByRole("button",/^Repère 1/).click();
      await screen.getByRole("button","Revenir au tronçon",exact).click();
      await screen.getByRole("button","Appliquer au plan",exact).click();
      const dialog = screen.getByRole("dialog", /^Longueur tracée/);
      await expect(dialog.getByRole("radio", /^EF - Cuivre DN25/)).toBeChecked();
      await expect(dialog.getByRole("radio", /^EF - Cuivre DN20/)).toHaveCount(0);
      expect(await traces(seeded.projectId)).toEqual([]);
      await dialog.getByRole("button","Appliquer au plan",exact).click();
      await expect.poll(() => traces(seeded.projectId)).toEqual([seeded.items[actual]]);
      expect(await readOwnedEntries(seeded.projectId)).toEqual([]);
      await open();
      await screen.getByRole("toolbar","Fenêtres",exact).getByRole("button","Mesures à la main",exact).click();
      const panel = screen.getByTestId("mesures-main-panneau");
      await panel.getByRole("button", /^Tracé 1 :/).click();
      await ask();
      await screen.getByRole("button","Revoir les preuves du tracé sélectionné",exact).click();
      await expect(screen.getByRole("button",/^Repère 1/)).toBeVisible({timeout:60_000});
      expect(await traces(seeded.projectId)).toEqual([seeded.items[actual]]);
      const proposal = screen.getByRole("region","Tracé de conduite proposé",exact);
      if (process.env.E2E_ARMY_NATIVE_WEBMCP === "1") {
        const read = await ui.browser.webmcp.callTool("lire_trace_conduite") as { selection: string };
        expect(read).toMatchObject({ page: 2, dn_lu: 25, reseau: "EF", reperes: 1, etat: "applique" });
        await ui.browser.webmcp.callTool("examiner_trace_conduite",{ selection: read.selection, action: "repere", repere: 1 });
        await proposal.getByRole("button","Revenir au tronçon",exact).click();
      }
      await proposal.getByRole("button",/^Retenir ce tracé/).click();
      const existing = screen.getByRole("dialog",/^Longueur tracée/);
      await expect(existing.getByTestId("tracer-choisir-retenir")).toContainText("1 tracé sur ce plan");
      await existing.getByRole("button",/^Retenir le tracé existant/).click();
      await expect.poll(() => readOwnedEntries(seeded.projectId)).toHaveLength(1);
      expect(await traces(seeded.projectId)).toEqual([seeded.items[actual]]);
      const [retained] = await readOwnedEntries(seeded.projectId);
      expect(Number(retained.quantity)).toBeCloseTo(320 / POINTS_PER_METRE_AT_50, 1);
      expect(retained.note).toContain(actual);
      await proposal.getByRole("button","Voir la quantité retenue",exact).click();
      await expect(proposal).toContainText("Quantité retenue sur le poste");
      await proposal.getByRole("button","Préparer le chiffrage",exact).click();
      await proposal.getByLabel("Longueur d’une barre fournisseur (m)").fill("4");
      await expect(proposal.getByRole("region","Brouillon de chiffrage")).toContainText("8,00 m à acheter");
      await screen.getByRole("region","Tracé de conduite proposé",exact).getByRole("button","Fermer",exact).click();
      await ask();
      await screen.getByRole("button", /Revoir l’écart 1 · DN20 demandé, DN25 lu/).click();
      await proposal.getByRole("button", "Délimiter entre A et B", exact).click();
      await expect(proposal).toContainText("Pointez le départ A");
      await tapSheet(ui, 150, 420);
      await expect(proposal).toContainText("Pointez l’arrivée B");
      await tapSheet(ui, 320, 420);
      await expect(proposal).toContainText(/(?:2,9\d|3,0\d) m en plan/);
      expect(await traces(seeded.projectId)).toEqual([seeded.items[actual]]);
      const native = process.env.E2E_ARMY_NATIVE_WEBMCP === "1";
      const scoped = native
        ? await ui.browser.webmcp.callTool("lire_trace_conduite") as { selection: string }
        : null;
      if (native) expect(scoped).toMatchObject({ selection: expect.any(String) });
      await proposal.getByRole("button", "Fermer", exact).click();
      if (scoped) {
        expect(await ui.browser.webmcp.callTool("lire_trace_conduite")).toEqual({ message: "Aucun tronçon sélectionné." });
        expect(await ui.browser.webmcp.callTool("examiner_trace_conduite", { selection: scoped.selection, action: "retention" })).toHaveProperty("erreur");
        await expect(screen.getByRole("dialog", /^Longueur tracée/)).toHaveCount(0);
      }
      await ask();
      await screen.getByLabel("Diamètre nominal recherché (DN)").fill("32");
      await screen.getByRole("button","Chercher le tracé",exact).click();
      await screen.getByRole("button","Retenir au métré",exact).click();
      const confirmation = screen.getByRole("dialog", /^Longueur tracée/);
      await expect(confirmation.getByRole("radio", /^ECS - Cuivre DN32/)).toBeChecked();
      expect((await readOwnedEntries(seeded.projectId)).map(e => e.item_id)).toEqual([seeded.items[actual]]);
      await confirmation.getByRole("button","Ajouter et retenir",exact).click();
      await expect.poll(async () => (await readOwnedEntries(seeded.projectId)).map(e => e.item_id)).toEqual(expect.arrayContaining([seeded.items[actual],seeded.items[second]]));
      const entry = (await readOwnedEntries(seeded.projectId)).find(e => e.item_id === seeded.items[second])!;
      expect(entry.category).toBe("documented_calculation");
      expect(Math.abs(Number(entry.quantity) - 200 / POINTS_PER_METRE_AT_50)).toBeLessThan(0.1);
      expect(entry.note).toContain(second);
      await recordEvidence(army,"TPC02",{ plan: plan.fileId, poste: entry.item_id, quantity: entry.quantity, note: entry.note });

    });
});
