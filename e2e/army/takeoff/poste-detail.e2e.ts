import { PDFDocument, StandardFonts } from "pdf-lib";

import { querySql } from "../local/calculation-gate-support";
import { recordEvidence } from "../critical/fixtures";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { countOwnedReviewEvents, readOwnedDecisions, readOwnedEntries, readOwnedRows, seedPublishedItemTable, type SeededAnswer } from "./item-table-support";
import { describe, expect, nativeTest as test } from "./native-ui";
import { map, pipeFixture, PIPE_SHEET } from "./pipe-trace-fixture";
import { openAffaireReview } from "./plan-sheet-actions";
import { fictionalSendPlanPdf, openPosteDetails, seedItemSendAffaire, seedUnansweredPlanRevision } from "./poste-send-support";

// Lot 5, the detail of an item on its plan, opened from the table of items, on the owned stack: an affaire whose plan
// (fictional bytes of nine pages, sealed by their digest) was read against its list and published (item-table-support.ts).
// A member opens a measured item from its line, its plan drawn from the sealed bytes, then an uncertain one and an
// absence; moves with the keyboard without filling the history; accepts an item through the table's command; comes
// back to the table on the item shown, then opens it again and closes it with the browser's back. A second affaire whose
// analysis was sent shows its plan read only; a director of the tenant reads the first one and decides nothing.
// Fictional values; no AI call, no e-mail.

const options = { session: "army", trace: "off" as const, tags: ["critical", "local"], timeout: 240_000 };
const LABELS = ["Lavabo", "Vanne DN32", "Siphon de sol", "Évier"];
const ANSWERS: SeededAnswer[] = ["measured", "uncertain", "not_found", "measured"];
/** How « Détail du poste » lays its panels under 64rem, by the ids it gives them (never by what they say): the post and
 *  its contribution in the end column, every other panel in the start one, in this order. From 64rem every panel is a
 *  window of the end column: the list and the post in one block, the others in a zone of tabs. */
const NARROW_END = ["poste-detail-fenetre-poste", "poste-detail-fenetre-apport"];
const NARROW_START = ["poste-detail-fenetre-postes", "poste-detail-fenetre-ouvrages", "poste-detail-reperes", "poste-detail-mesures-main",
  "poste-detail-fenetre-cadre"];

/** A fictional plan of nine pages, each saying its number. */
async function fictionalPlanPdf(label: string) {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 9; page += 1) document.addPage([595, 842]).drawText(`${label} — page ${page} (fictif)`, { x: 60, y: 760, size: 18, font });
  return Buffer.from(await document.save());
}

describe("Détail du poste", () => {
  test("POSTE-REPERE01 ouvre la preuve depuis le libellé et indique l’absence de repère", options, async ({ ui }) => {
    const { app, screen, browser, army } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "REPERE" });
    const pipe = "Conduite EF";
    const unlocated = "Gaine sans emplacement";
    const notFound = "Robinet non trouvé";
    const samePage = "Deux feuilles témoins";
    const firstPlan = "A-001-fictif.pdf";
    const sheet = await pipeFixture();
    const vectors = sheet.vectors.filter(({ record }) => record.geometry.kind === "network");
    const seeded = await seedItemSendAffaire(owner, {
      name: `${army.runPrefix} Repérage des postes`, labels: [pipe, unlocated, notFound, samePage], unit: "m",
      sectionPaths: { [pipe]: ["Plomberie"], [unlocated]: ["Plomberie"], [notFound]: ["Plomberie"], [samePage]: ["Plomberie"] },
      plans: [
        { name: firstPlan, pdf: await fictionalSendPlanPdf(firstPlan), measures: { [pipe]: { quantity: 3, page: 7 }, [samePage]: { quantity: 2, page: 2 } } },
        { name: PIPE_SHEET.name, pdf: sheet.pdf, revision: PIPE_SHEET.revision,
          measures: { [pipe]: { quantity: 6, page: 2 }, [unlocated]: { quantity: 2, page: 2 }, [samePage]: { quantity: 4, page: 2 } },
          vectorSurfaces: vectors.map(vector => ({ ...vector, itemLabel: pipe })) },
      ],
    });
    const pathname = `/dashboard/affaires/${seeded.projectId}/takeoff`;
    const laterName = "P-201-indice-C.pdf";
    const later = await seedUnansweredPlanRevision(owner, seeded, PIPE_SHEET.name, laterName);
    const published = seeded.plans.find(plan => plan.name === PIPE_SHEET.name)!;
    const [currentPair] = await querySql(`select plan_name || '|' || job_id || '|' || answer_job_id
      from private.takeoff_item_table_pairs ('${owner.tenantId}', '${seeded.projectId}', '${published.fileId}')
      where item_id = '${seeded.items[pipe]}';`);
    expect(currentPair).toBe(`${laterName}|${later.jobId}|${published.jobId}`);
    const table = screen.getByRole("table", "Postes du métré", { exact: true });
    const post = (name: string) => table.getByRole("link", `Détail de « ${name} » sur le plan`, { exact: true });
    /** The line's proof in the affaire's review, from the line's detail (left open by an earlier visit or opened now). */
    const openProof = async (name: string) => {
      const toggle = table.getByRole("button", `Détail du poste « ${name} »`, { exact: true });
      if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
      return table.getByRole("link", "Ouvrir dans la revue de l’affaire", { exact: true });
    };
    const planLabel = `${PIPE_SHEET.name} · page ${PIPE_SHEET.page}`;
    const geometry = ui.locator(`${map} [data-focus]`);
    const back = screen.getByRole("link", "Revenir aux postes", { exact: true });
    const query = () => browser.evaluate(() => Object.fromEntries(new URLSearchParams(location.search)));

    await app.open(`${pathname}?posteSection=Plomberie&posteLimit=25`);
    await expect(table).toBeVisible();

    await (await openProof(pipe)).press("Enter");
    await expect(screen.getByLabel(planLabel, { exact: true })).toBeVisible();
    await expect(screen.getByLabel(`${laterName} · page ${PIPE_SHEET.page}`, { exact: true })).toHaveCount(0);
    await expect(geometry).toHaveCount(1);
    await expect(geometry).toHaveAttribute("data-workshop-geometry", vectors[0]!.vectorId);
    await expect(ui.locator("[data-workshop-frame] canvas:not([hidden])").first()).toBeVisible();
    expect(await query()).toMatchObject({ ligne: seeded.items[pipe], feuille: "2", posteSection: "Plomberie" });
    const located = await app.screenshot("poste-feuille-et-repere");

    await back.press("Enter");
    await expect(post(pipe)).toBeFocused();
    await expect(ui.locator(`[data-testid="poste-${seeded.items[pipe]}"]`)).toHaveAttribute("aria-current", "true");
    expect(await query()).toMatchObject({ posteFocus: seeded.items[pipe], posteSection: "Plomberie", posteLimit: "25" });

    await (await openProof(unlocated)).click();
    await expect(screen.getByLabel(planLabel, { exact: true })).toBeVisible();
    await expect(screen.getByText("Aucun emplacement repéré pour ce poste sur cette feuille.", { exact: true })).toBeVisible();
    await expect(geometry).toHaveCount(0);
    const withoutLocation = await app.screenshot("poste-feuille-sans-repere");

    await browser.back();
    await expect(post(unlocated)).toBeFocused();
    // The return then writes its line into the address, and the table reads that page: the keyboard stays on the line.
    await expect(ui.locator(`[data-testid="poste-${seeded.items[unlocated]}"]`)).toHaveAttribute("aria-current", "true");
    expect(await query()).toMatchObject({ posteFocus: seeded.items[unlocated], posteSection: "Plomberie" });
    await expect(post(unlocated)).toBeFocused();
    await post(notFound).click();
    // The reading's own words for what it did not find sit in « Détails du poste », its « Preuve » tab.
    await openPosteDetails(browser, "Preuve");
    await expect(screen.getByTestId("poste-detail-not-found")).toHaveText("Non trouvé sur les pages cherchées : 2, 7. Aucun repère n’est proposé.");
    await expect(screen.getByRole("img", `${firstPlan}, page 2`, { exact: true })).toBeVisible();
    const withoutObservation = await app.screenshot("poste-sans-observation");
    // The way back is the trail's parent step, « Métrés » (in the status bar from 64rem).
    await screen.getByRole("navigation", "Fil d'Ariane", { exact: true }).getByRole("link", "Métrés", { exact: true }).press("Enter");
    await expect(post(notFound)).toBeFocused();

    await openAffaireReview(screen);
    const choices = screen.getByRole("table", "Quantités par lot et poste", { exact: true }).getByRole("row", /Deux feuilles témoins/);
    // At 1280 px the sheets' column folds: the row's « Vue du plan » names them, then the workshop's tabs choose one.
    const planView = choices.getByRole("button", "Vue du plan", { exact: true });
    await expect(planView).toHaveAttribute("title", `Feuilles : ${firstPlan} · p. 2, ${PIPE_SHEET.name} · p. 2`);
    await planView.press("Enter");
    const sheets = screen.getByRole("tablist", "Feuilles du poste", { exact: true });
    await expect(sheets.getByRole("tab", new RegExp(laterName))).toHaveCount(0);
    await sheets.getByRole("tab", planLabel, { exact: true }).click();
    await expect(screen.getByLabel(planLabel, { exact: true })).toBeVisible();

    await recordEvidence(army, "POSTE-REPERE01", { sheet: PIPE_SHEET, screenshots: [located, withoutLocation, withoutObservation] });
  });

  test("POSTE-DETAIL01 ouvre un poste depuis le tableau sur son plan, décide par la commande du tableau et y revient", options,
    async ({ ui }) => {
      const { app, screen, army } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "PDETAIL" });
      const planPdf = await fictionalPlanPdf(`${army.runPrefix} plan du détail`);
      const seeded = await seedPublishedItemTable(owner, { name: `${army.runPrefix}-POSTE-DETAIL`, labels: LABELS, answers: ANSWERS, planPdf });
      const item = (index: number) => seeded.itemIds[index];
      const detail = ui.locator('[data-testid="poste-detail"]');
      const evidence = screen.getByRole("complementary", "Preuve et décisions du poste", { exact: true });
      const list = screen.getByRole("listbox", "Liste des postes", { exact: true });
      const option = (label: string) => list.getByRole("option", new RegExp(`^${label}`));
      const detailLink = (label: string) => screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true });
      const table = screen.getByRole("table", "Postes du métré", { exact: true });
      const search = async () => new URL(await ui.browser.url()).searchParams;
      // The item's place in the list, said in the names of the end rail's steps (« Poste suivant · 2 sur 4 »).
      const steps = screen.getByRole("toolbar", "Fenêtres", { exact: true }).getByRole("group", "Postes", { exact: true });
      const step = (way: "précédent" | "suivant", place: number) => steps.getByRole("button", `Poste ${way} · ${place} sur 4`, { exact: true });
      const shots: Record<string, string> = {};
      /** The plan's sheet against the region « Plan du poste »: drawn on, within the region, and where (rounded). */
      const sheetInRegion = () => ui.browser.evaluate(() => {
        const region = document.querySelector('[role="region"][aria-label="Plan du poste"]')!.getBoundingClientRect();
        const canvas = document.querySelector<HTMLCanvasElement>('[aria-label="Plan du poste"] canvas[role="img"]:not([hidden])')!;
        const sheet = canvas.getBoundingClientRect();
        const pixels = canvas.width > 0 ? canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data : [];
        const round = (value: number) => Math.round(value);
        return {
          painted: Array.prototype.some.call(pixels, (value: number, index: number) => index % 4 === 3 && value > 0),
          inside: sheet.left >= region.left - 1 && sheet.top >= region.top - 1 && sheet.right <= region.right + 1
            && sheet.bottom <= region.bottom + 1,
          box: [round(sheet.left), round(sheet.top), round(sheet.width), round(sheet.height)],
        };
      });

      const tableAddress = `/dashboard/affaires/${seeded.projectId}/takeoff?posteLimit=25`;
      await app.open(tableAddress);
      await expect(table).toBeVisible();

      // 1. A measured item, from its line: its plan drawn from the bytes the analysis read, its observation's page.
      await detailLink(LABELS[0]).click();
      await expect(detail).toBeVisible();
      expect((await search()).get("poste")).toBe(item(0));
      expect((await search()).get("posteLimit")).toBe("25");
      await expect(evidence.getByRole("heading", LABELS[0], { exact: true })).toBeVisible();
      // The proof of the measure sits in « Détails du poste » (ⓘ in the window's heading), its « Preuve » tab.
      await expect(await openPosteDetails(ui.browser, "Preuve")).toContainText("Mesuré · 1 u");
      await expect(screen.getByRole("img", "plan-1.pdf, page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
      // What is known of the bytes shown sits in its « Résumé », under « Source ».
      await expect(await openPosteDetails(ui.browser, "Résumé")).toContainText("Octets lus par cette analyse, servis et vérifiés (empreinte conforme).");
      shots.measured = await app.screenshot("poste-detail-measured");
      const firstSheet = await sheetInRegion();
      expect(firstSheet.painted && firstSheet.inside).toBe(true);

      // 1b. « Périmètre »: the same poste in its analysis's list, on the same address pushed in place: the plan's canvas
      // stays (never mounted again), the same poste shown. The browser's way back returns to the whole affaire. It stands
      // in the heading of « Liste des postes », a window of the end rail closed at first: opened for it, closed after.
      const perimeter = (name: string) => screen.getByRole("button", `Périmètre : ${name}`, { exact: true });
      const listWindow = screen.getByRole("toolbar", "Fenêtres", { exact: true }).getByRole("button", "Liste des postes", { exact: true });
      await listWindow.click();
      await expect(listWindow).toHaveAttribute("aria-expanded", "true");
      const keptSheet = ui.locator('[aria-label="Plan du poste"] canvas[role="img"][data-army-kept="1"]');
      await expect(perimeter("Toute l’affaire")).toBeVisible();
      await ui.browser.evaluate(() => {
        document.querySelector('[aria-label="Plan du poste"] canvas[role="img"]:not([hidden])')!.setAttribute("data-army-kept", "1");
        return true;
      });
      await perimeter("Toute l’affaire").click();
      await screen.getByRole("menuitemradio", "Cette analyse", { exact: true }).click();
      await expect(perimeter("Cette analyse")).toBeVisible();
      expect(new URL(await ui.browser.url()).pathname).toBe(`/dashboard/affaires/${seeded.projectId}/takeoff`);
      expect((await search()).get("posteAnalyse")).toMatch(/^[0-9a-f-]{36}$/);
      expect((await search()).get("poste")).toBe(item(0));
      await expect(evidence.getByRole("heading", LABELS[0], { exact: true })).toBeVisible();
      await expect(keptSheet).toHaveCount(1);
      shots.analysisPerimeter = await app.screenshot("poste-detail-perimetre-analyse");
      await ui.browser.evaluate(() => { window.history.back(); return true; });
      await expect(perimeter("Toute l’affaire")).toBeVisible();
      expect((await search()).has("posteAnalyse")).toBe(false);
      expect((await search()).get("poste")).toBe(item(0));
      await expect(keptSheet).toHaveCount(1);
      await listWindow.click();

      // From 64rem the plan's tools stand in a rail at its left and the windows in a rail at its right: « Poste sélectionné » alone
      // is open at first, the list « Liste des postes » a window its button opens.
      const planRegion = screen.getByRole("region", "Plan du poste", { exact: true });
      const planTools = screen.getByRole("toolbar", "Outils du plan", { exact: true });
      const windows = screen.getByRole("toolbar", "Fenêtres", { exact: true });
      const postesPanel = windows.getByRole("button", "Liste des postes", { exact: true });
      const planOnly = planTools.getByRole("button", "Plan seul", { exact: true });
      await expect(planTools.getByRole("button", "Déplacer le plan", { exact: true })).toHaveAttribute("aria-pressed", "true");
      await expect(windows.getByRole("button", "Poste sélectionné", { exact: true })).toHaveAttribute("aria-expanded", "true");
      await expect(postesPanel).toHaveAttribute("aria-expanded", "false");
      await expect(list).toHaveCount(0);
      // « Plan seul » gives the plan the whole screen: the windows, their rail and the shell leave, the trail (the way
      // back) and the plan's tools stay. The way back brings each part as it was, the closed « Liste des postes » closed.
      const framed = await planRegion.boundingBox();
      await planOnly.click();
      const showInterface = screen.getByRole("button", "Afficher l’interface", { exact: true });
      // Its name says what a press does: no pressed state beside it.
      await expect(showInterface).toBeVisible();
      await expect(showInterface).not.toHaveAttribute("aria-pressed");
      await expect(evidence).toHaveCount(0);
      await expect(postesPanel).toHaveCount(0);
      // The shell steps aside: its fold (the rail starts folded on the métrés page) and its status band with it.
      await expect(screen.getByRole("button", "Colonnes de gauche", { exact: true })).toHaveCount(0);
      await expect(screen.getByRole("banner", "MergeOne", { exact: true })).toHaveCount(0);
      await expect(planTools).toBeVisible();
      await expect(screen.getByRole("navigation", "Fil d'Ariane", { exact: true }).getByRole("link", "Métrés", { exact: true })).toBeVisible();
      await expect(windows).toHaveCount(0);
      await expect.poll(async () => (await planRegion.boundingBox())!.width).toBeGreaterThan(framed!.width);
      await expect.poll(async () => (await planRegion.boundingBox())!.height).toBeGreaterThan(framed!.height);
      shots.planOnly = await app.screenshot("poste-detail-plan-seul");
      await planRegion.press("m");
      await expect(planOnly).toBeVisible();
      await expect(postesPanel).toHaveAttribute("aria-expanded", "false");
      await expect(evidence.getByRole("heading", LABELS[0], { exact: true })).toBeVisible();
      await expect(screen.getByRole("button", "Colonnes de gauche", { exact: true })).toBeVisible();
      await expect.poll(async () => (await planRegion.boundingBox())!.width).toBe(framed!.width);
      // The list closed, its keys still move between the items from the plan, and the end rail steps the same way.
      await planRegion.press("ArrowDown");
      await expect(step("suivant", 2)).toBeVisible();
      await step("précédent", 2).click();
      await expect(step("précédent", 1)).toBeDisabled();
      await expect(step("suivant", 1)).toBeEnabled();
      await expect(evidence.getByRole("heading", LABELS[0], { exact: true })).toBeVisible();
      await postesPanel.click();
      await expect(postesPanel).toHaveAttribute("aria-expanded", "true");
      await expect(list).toBeVisible();

      // 1b. The workspace crosses 64rem and back (the app's side panel opened on a laptop, a tablet turned): its windows
      // turn into bottom sheets and back, and each panel stays the element it was, with what it holds. Each part of the
      // side slots is marked from the page first, whatever it says, and « Liste des postes » scrolled (given a short
      // height here, its four items fitting).
      const viewport = await ui.browser.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      // What each side slot lays out, in its order (a panel the frame keeps seen through its box, the separator aside),
      // each part by the mark it was given; whether the workspace is narrower than 64rem; the list's scroll.
      const sides = () => ui.browser.evaluate(() => {
        // A zone of the end column (the postes' block, the tabs) lays its windows' boxes in its body.
        const parts = (parent: Element | null): Element[] => [...parent?.children ?? []].flatMap((child) => (
          child.hasAttribute("data-workspace-kept") ? [...child.children] : [child]))
          .flatMap((part) => (part.hasAttribute("data-workspace-group") ? parts(part.querySelector("[data-workspace-group-body]")) : [part]));
        const laid = (side: string) => parts(document.querySelector(`[data-workspace-slot="${side}"]`))
          .filter((part) => part.getAttribute("role") !== "separator").map((part) => (part as HTMLElement).dataset.armyKept ?? "remonté");
        const scroller = document.querySelector<HTMLElement>("[data-army-scroller]");
        return {
          narrow: document.querySelector("[data-workspace]")!.hasAttribute("data-workspace-narrow"),
          start: laid("start"), end: laid("end"),
          scrollTop: scroller?.checkVisibility() ? scroller.scrollTop : null,
        };
      });
      const wide = await sides();
      expect(wide.narrow).toBe(false);
      expect(wide.start).toEqual([]);
      // Each part marked in the order the end column lays it, through its zones, known by its id.
      const named = await ui.browser.evaluate(() => {
        const parts = (parent: Element | null): Element[] => [...parent?.children ?? []].flatMap((child) => (
          child.hasAttribute("data-workspace-kept") ? [...child.children] : [child]))
          .flatMap((part) => (part.hasAttribute("data-workspace-group") ? parts(part.querySelector("[data-workspace-group-body]")) : [part]));
        return parts(document.querySelector('[data-workspace-slot="end"]'))
          .filter((part) => part.getAttribute("role") !== "separator")
          .map((part, index) => {
            (part as HTMLElement).dataset.armyKept = String(index);
            return part.id;
          });
      });
      expect(named.length).toBeGreaterThan(1);
      expect(named.filter((id) => !NARROW_START.includes(id) && !NARROW_END.includes(id))).toEqual([]);
      const marks = named.map((id, index) => ({ id, mark: String(index) }));
      const order = (ids: string[]) => marks.filter(({ id }) => ids.includes(id)).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id))
        .map(({ mark }) => mark);
      const wideLayout = { narrow: false, start: [], end: marks.map(({ mark }) => mark) };
      const narrowLayout = { narrow: true, start: order(NARROW_START), end: order(NARROW_END) };
      // « Liste des postes » scrolled, given a short height here (its four items fitting).
      const scrolled = await ui.browser.evaluate(() => {
        let scroller = document.querySelector<HTMLElement>('#poste-detail-fenetre-postes [role="listbox"]');
        while (scroller && !scroller.matches("[data-workspace-slot]") && !["auto", "scroll"].includes(getComputedStyle(scroller).overflowY)) {
          scroller = scroller.parentElement;
        }
        if (!scroller || scroller.matches("[data-workspace-slot]")) return 0;
        scroller.dataset.armyScroller = "";
        scroller.style.maxBlockSize = "3rem";
        scroller.scrollTop = 24;
        return scroller.scrollTop;
      });
      expect(scrolled).toBeGreaterThan(0);
      expect(await sides()).toEqual({ ...wideLayout, scrollTop: scrolled });
      await ui.browser.setViewport({ width: 820, height: 1180 });
      // Under 64rem the list may be a folded sheet: its scroll is read once it is a window again.
      await expect.poll(async () => ({ ...await sides(), scrollTop: null })).toEqual({ ...narrowLayout, scrollTop: null });
      shots.narrow = await app.screenshot("poste-detail-sous-64rem");
      await ui.browser.setViewport(viewport);
      await expect.poll(sides).toEqual({ ...wideLayout, scrollTop: scrolled });
      await ui.browser.evaluate(() => {
        document.querySelector<HTMLElement>("[data-army-scroller]")?.style.removeProperty("max-block-size");
        return null;
      });
      await expect(list).toBeVisible();

      // 2. The keyboard moves between the items of the frozen order in place: the history does not grow per arrow.
      const historyLength = await ui.browser.evaluate(() => history.length);
      await expect(step("suivant", 1)).toBeVisible();
      await list.press("ArrowDown");
      await expect(step("suivant", 2)).toBeVisible();
      await expect(evidence.getByRole("heading", LABELS[0], { exact: true })).toHaveCount(0);
      expect((await search()).get("poste")).not.toBe(item(0));
      expect(await ui.browser.evaluate(() => history.length)).toBe(historyLength);
      // The next item is read on the same plan and page: the sheet stays painted inside its region, fitted as it was
      // (the frame once went with the item and the plan was drawn for a frame no longer in the page).
      await expect(screen.getByRole("img", "plan-1.pdf, page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
      await expect.poll(sheetInRegion).toEqual(firstSheet);

      // 3. An uncertain item and an absence: the candidate and the unreadable page; the pages searched, no point.
      await option(LABELS[1]).click();
      await expect(evidence.getByRole("heading", LABELS[1], { exact: true })).toBeVisible();
      // The reading's outcome names the plan's tab; the panel leads with what is provisional.
      await expect(screen.getByRole("tablist", "Plans du poste", { exact: true }).getByRole("tab", /· Incertain$/))
        .toHaveAttribute("aria-selected", "true");
      const uncertainProof = await openPosteDetails(ui.browser, "Preuve");
      await expect(uncertainProof).toContainText("Quantité provisoire partielle · 1 u");
      await expect(uncertainProof).toContainText("Pages illisibles : 7");
      shots.uncertain = await app.screenshot("poste-detail-uncertain");
      await option(LABELS[2]).click();
      const notFoundProof = await openPosteDetails(ui.browser, "Preuve");
      await expect(ui.locator('[data-testid="poste-detail-not-found"]')).toContainText("Non trouvé sur les pages cherchées : 2, 7.");
      await expect(notFoundProof.getByRole("table", "Observations", { exact: true })).toHaveCount(0);
      shots.notFound = await app.screenshot("poste-detail-not-found");
      expect(await ui.browser.evaluate(() => history.length)).toBe(historyLength);

      // 4. A decision through the table's confirmation and its one command, stored in the member's name.
      await option(LABELS[3]).click();
      await expect(evidence.getByRole("heading", LABELS[3], { exact: true })).toBeVisible();
      // Asked by its key read from the plan, « Poste sélectionné » open under the member's eyes; Échap there does not leave the screen.
      await planRegion.press("Escape");
      await expect(detail).toBeVisible();
      await planRegion.press("v");
      const confirm = screen.getByRole("dialog");
      await expect(confirm).toContainText("Portée : toute l’affaire");
      await confirm.getByRole("button", "Accepter 1 poste", { exact: true }).click();
      await expect(ui.locator('[data-testid="poste-detail-decision"]')).toContainText("Poste accepté.");
      // The decision taken, the keyboard is back on the plan, where the next key is read.
      await expect(confirm).toHaveCount(0);
      expect(await ui.browser.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null))
        .toBe("Plan du poste");
      // Who decided is said with the proof, in « Détails du poste ».
      await expect(await openPosteDetails(ui.browser, "Preuve")).toContainText(/Accepté\s+par .+, le /);
      expect((await readOwnedDecisions(seeded.projectId)).map(({ item_id, kind, actor_id }) => [item_id, kind, actor_id]))
        .toEqual([[item(3), "accepted", owner.userId]]);
      const rows = new Map((await readOwnedRows(seeded.jobId)).map((value) => [value.id, value]));
      expect(rows.get(seeded.rowIds[3]!)).toMatchObject({ is_verified: true, verified_by: owner.userId });

      // 5. Escape comes back to the table on the item shown, its line in focus and its « Détail » holding the keyboard.
      await list.press("Escape");
      await expect(table).toBeVisible();
      await expect(detail).toHaveCount(0);
      expect((await search()).get("posteFocus")).toBe(item(3));
      expect((await search()).get("posteLimit")).toBe("25");
      await expect(ui.locator(`[data-testid="poste-${item(3)}"]`)).toHaveAttribute("aria-current", "true");
      await expect(detailLink(LABELS[3])).toBeFocused();

      // 6. Opened again from another line (the address still names the item of step 5), the browser's back closes it
      // and gives the keyboard back to the « Détail » it was opened from, not to the line the address named.
      expect((await search()).get("posteFocus")).toBe(item(3));
      await detailLink(LABELS[2]).click();
      await expect(detail).toBeVisible();
      await ui.browser.back();
      await expect(table).toBeVisible();
      await expect(detail).toHaveCount(0);
      await expect(detailLink(LABELS[2])).toBeFocused();
      await expect.poll(async () => (await search()).get("posteFocus")).toBe(item(2));
      await expect(ui.locator(`[data-testid="poste-${item(2)}"]`)).toHaveAttribute("aria-current", "true");
      await expect(detailLink(LABELS[2])).toBeFocused();

      // Restoring focus replaces the table's entry. Forward must still reach the detail we left.
      await ui.browser.forward();
      await expect(evidence.getByRole("heading", LABELS[2], { exact: true })).toBeVisible();
      expect((await search()).get("poste")).toBe(item(2));

      const filteredAddress = `${tableAddress}&postePlan=${seeded.planId}`;
      await app.open(filteredAddress);
      await detailLink(LABELS[2]).click();
      // Nothing measured on this plan: the figure says so, and « Obtenir la quantité » offers the entry with the tools.
      await expect(evidence.getByText("u · rien de mesuré sur ce plan", { exact: true })).toBeVisible();
      const obtain = evidence.getByRole("region", "Obtenir la quantité", { exact: true });
      const eventsBeforeEntry = await countOwnedReviewEvents(seeded.projectId);
      const enterQuantity = async () => {
        await obtain.getByRole("button", "Saisir une quantité", { exact: true }).click();
        const value = screen.getByRole("dialog", "Saisir une quantité", { exact: true });
        await value.getByLabel("Quantité", { exact: true }).fill("2,5");
        await value.getByRole("button", "Continuer", { exact: true }).click();
        return screen.getByRole("dialog");
      };
      let entry = await enterQuantity();
      await expect(entry.getByLabel("Portée de la saisie", { exact: true })).toHaveValue(seeded.planId);
      await expect(entry.getByRole("button", "Enregistrer", { exact: true })).toBeDisabled();
      await entry.getByRole("button", "Annuler", { exact: true }).click();
      await expect(screen.getByRole("dialog")).toHaveCount(0);
      expect(await countOwnedReviewEvents(seeded.projectId)).toBe(eventsBeforeEntry);

      entry = await enterQuantity();
      await entry.getByLabel("Source de la quantité", { exact: true }).selectOption({ value: "site_survey" });
      await expect(entry.getByLabel("Note (facultative)", { exact: true })).toBeVisible();
      await expect(entry.getByText(/La même note est écrite sur chaque poste/)).toHaveCount(0);
      const saveEntry = entry.getByRole("button", "Enregistrer", { exact: true });
      await expect(saveEntry).toBeEnabled();
      expect(await countOwnedReviewEvents(seeded.projectId)).toBe(eventsBeforeEntry);
      const savedEntry = ui.browser.waitForResponse(`**/api/affaires/${seeded.projectId}/takeoff/items/review`);
      await saveEntry.click();
      expect((await savedEntry).status).toBe(200);
      await expect(screen.getByRole("dialog")).toHaveCount(0);
      await expect(ui.locator('[data-testid="poste-detail-decision"]')).toHaveText("Poste saisi.");
      // The figure is the quantity retained; what the reading found stays on its own line.
      await expect(evidence.getByText("u retenues", { exact: true })).toBeVisible();
      await expect(ui.locator('[data-testid="poste-detail-lecture"]')).toContainText("Lecture :");
      expect(await readOwnedEntries(seeded.projectId)).toEqual([
        expect.objectContaining({ item_id: item(2), quantity: 2.5, unit: "u", category: "site_survey" }),
      ]);

      // 7. A plan already sent to the estimate: read in the detail, no decision offered. (The send is another pull
      // request's: the state it leaves on the analysis is written here, its job marked applied.)
      const sent = await seedPublishedItemTable(owner, { name: `${army.runPrefix}-POSTE-ENVOYE`, labels: ["Lavabo envoyé"],
        answers: ["measured"], planPdf });
      await querySql(`begin; set local session_replication_role = replica;
update public.takeoff_jobs set status = 'applied' where id = '${sent.jobId}'; commit;`);
      await app.open(`/dashboard/affaires/${sent.projectId}/takeoff?postePlan=${sent.planId}`);
      await detailLink("Lavabo envoyé").click();
      await expect(ui.locator('[data-testid="poste-detail-sent"]')).toContainText("Plan envoyé au devis");
      await expect(evidence.getByRole("group", "Décider du poste", { exact: true })).toHaveCount(0);
      await expect(evidence.getByRole("textbox", "Quantité retenue", { exact: true })).toHaveCount(0);
      await expect(evidence).toContainText("Aucune décision ne s’applique à ce poste : plan déjà envoyé au devis.");
      await expect(screen.getByRole("img", "plan-1.pdf, page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
      shots.sent = await app.screenshot("poste-detail-sent");

      // 8. A director of the tenant reads the first affaire's items on their plan and decides nothing.
      const reader = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "PDREAD" });
      await querySql(`update public.tenant_memberships set is_default = false where user_id = '${reader.userId}';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values ('${owner.tenantId}', '${reader.userId}', 'director', true);`);
      await app.open(filteredAddress);
      await detailLink(LABELS[2]).click();
      await expect(evidence.getByRole("heading", LABELS[2], { exact: true })).toBeVisible();
      await expect(ui.locator('[data-testid="poste-detail-read-only"]'))
        .toContainText("Lecture seule : un opérateur du métré de l’affaire décide de ce poste.");
      await expect(evidence.getByRole("group", "Décider du poste", { exact: true })).toHaveCount(0);
      await expect(evidence.getByRole("textbox", "Quantité retenue", { exact: true })).toHaveCount(0);
      await planRegion.press("v");
      await expect(ui.locator('[data-testid="poste-detail-notice"]')).toContainText("Un opérateur du métré de l’affaire peut revoir ce poste.");
      await expect(screen.getByRole("dialog")).toHaveCount(0);
      await expect(screen.getByRole("img", "plan-1.pdf, page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
      shots.reader = await app.screenshot("poste-detail-reader");
      expect(await readOwnedDecisions(seeded.projectId)).toHaveLength(1);

      await recordEvidence(army, "POSTE-DETAIL01", { projectId: seeded.projectId, sentProjectId: sent.projectId,
        decisions: await readOwnedDecisions(seeded.projectId), screenshots: shots,
        boundary: "Owned stack; fictional PDF and answers seeded by the database's functions; no AI call, no e-mail. The sent "
          + "plan is a job whose status the seed sets to applied (triggers off for that write), with no send receipt: the send "
          + "itself is another pull request's." });
    });

  test("POSTE-DETAIL02 relit le plan d’un poste par « Réessayer » après deux échecs passagers", options, async ({ ui }) => {
    const { app, screen, army, browser } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PRELIT" });
    const planPdf = await fictionalPlanPdf(`${army.runPrefix} plan relu`);
    const seeded = await seedPublishedItemTable(owner, { name: `${army.runPrefix}-POSTE-RELIRE`, labels: [LABELS[0]],
      answers: ["measured"], planPdf });
    const pane = screen.getByRole("region", "Plan du poste", { exact: true });
    const retry = pane.getByRole("button", "Réessayer", { exact: true });
    // The plan's route answers a server error until « Réessayer » is pressed: its first read and the one the detail
    // makes on its own after a short pause. Every read the page sends is counted.
    const planRoute = /\/takeoff\/item-detail\/plan\?/;
    const reads: string[] = [];
    let failing = true;
    await browser.route(planRoute, async (route) => {
      reads.push(route.request.url);
      if (!failing) return route.fallback();
      await route.fulfill({ status: 500, contentType: "application/json",
        body: JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR", message: "Erreur simulée du serveur (fictive)." } }) });
    });

    await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff?posteLimit=25`);
    await screen.getByRole("link", `Détail de « ${LABELS[0]} » sur le plan`, { exact: true }).click();
    await expect(pane.getByText("Le plan n’a pas pu être chargé. Réessayez.", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(retry).toBeVisible();
    expect(reads).toHaveLength(2);
    const failed = await app.screenshot("poste-detail-plan-reessayer");

    failing = false;
    await retry.click();
    await expect(screen.getByRole("img", "plan-1.pdf, page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(retry).toHaveCount(0);
    // « Réessayer » goes once the plan is read: the keyboard waits on the plan's region.
    await expect(pane).toBeFocused();
    expect(reads).toHaveLength(3);
    expect(new Set(reads.map((url) => new URL(url).searchParams.get("poste")))).toEqual(new Set([seeded.itemIds[0]]));
    const shown = await app.screenshot("poste-detail-plan-relu");
    await browser.unroute(planRoute);

    await recordEvidence(army, "POSTE-DETAIL02", { projectId: seeded.projectId, planReads: reads.length, screenshots: [failed, shown],
      boundary: "Owned stack; fictional PDF and answer seeded by the database's functions; the plan's two failures are "
        + "answers of the browser's route (HTTP 500), the third read reaches the application. No AI call, no e-mail." });
  });

  // TI-852. A phone held sideways (923 × 307, 874 × 402 and 667 × 375 CSS pixels): « Liste des postes » stood in a
  // bottom sheet 16 px tall for rows of 36, and a press at the centre of a row opened the sheet under it. A workspace
  // that wide and that short now keeps the rails and the windows of the wide layout. With three postes then twenty, a
  // press at the centre of each row shown selects that poste and no other window opens or closes; the plan keeps a
  // part of the screen; the list scrolls to its last row; the search, « Plan seul » and a turn of the phone give the
  // page, the poste and the zoom back. A tablet held upright and a desk are the controls. Nothing is decided or measured.
  test("POSTE-PAYSAGE01 sélectionne chaque poste par le centre de sa ligne sur un téléphone en paysage", { ...options, timeout: 600_000 },
    async ({ ui }) => {
      const { app, screen, army } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "PAYSAGE" });
      const planPdf = await fictionalPlanPdf(`${army.runPrefix} plan en paysage`);
      const seed = (count: number) => {
        const labels = Array.from({ length: count }, (_, index) => `Poste fictif ${index + 1}`);
        return seedPublishedItemTable(owner, { name: `${army.runPrefix}-PAYSAGE-${count}`, labels,
          answers: labels.map((_, index): SeededAnswer => (index % 2 ? "uncertain" : "measured")), planPdf });
      };
      const affaires = [{ count: 3, seeded: await seed(3) }, { count: 20, seeded: await seed(20) }];
      const written = async () => Promise.all(affaires.map(async ({ seeded }) => ({
        decisions: await readOwnedDecisions(seeded.projectId), entries: await readOwnedEntries(seeded.projectId),
        rows: await readOwnedRows(seeded.jobId), events: await countOwnedReviewEvents(seeded.projectId) })));
      const before = await written();
      const windows = screen.getByRole("toolbar", "Fenêtres", { exact: true });
      const listWindow = windows.getByRole("button", "Liste des postes", { exact: true });
      const list = screen.getByRole("listbox", "Liste des postes", { exact: true });
      const evidence = screen.getByRole("complementary", "Preuve et décisions du poste", { exact: true });
      const address = (seeded: (typeof affaires)[number]["seeded"], item: number) =>
        `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${seeded.planId}&posteAnalyse=${seeded.jobId}&poste=${seeded.itemIds[item]}`;
      const press = async (x: number, y: number) => {
        await ui.mouse.move(x, y);
        await ui.mouse.down();
        await ui.mouse.up();
      };
      /** The frame as the page lays it: its layout, the top row's parts, the windows shown, the list's rows (each with its
       *  centre and whether that point is the row's), the list's scroll, and how much of the plan's sheet a press reaches. */
      const frame = () => ui.browser.evaluate(({ ids }) => {
        const root = document.querySelector("[data-workspace]")!;
        const shown = (element: Element | null) => element instanceof HTMLElement && element.checkVisibility();
        const rows = [...document.querySelectorAll<HTMLElement>('#poste-detail-fenetre-postes [role="option"]')].map((row) => {
          const box = row.getBoundingClientRect();
          const x = box.left + box.width / 2, y = box.top + box.height / 2;
          const hit = document.elementFromPoint(x, y);
          return { id: row.id.replace("poste-detail-", ""), label: row.querySelector("span")?.textContent ?? row.textContent ?? "", x, y,
            reached: hit !== null && row.contains(hit), selected: row.getAttribute("aria-selected") === "true" };
        });
        let scroller: HTMLElement | null = document.querySelector<HTMLElement>('#poste-detail-fenetre-postes [role="listbox"]');
        while (scroller && !["auto", "scroll"].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
        const region = document.querySelector('[role="region"][aria-label="Plan du poste"]')!;
        const sheet = document.querySelector<HTMLCanvasElement>('[aria-label="Plan du poste"] canvas[role="img"]:not([hidden])')?.getBoundingClientRect();
        // A grid of points over the sheet: those a press gives to the plan, not to a panel, a bar or a button over it.
        let free = 0;
        if (sheet) for (let column = 1; column < 8; column += 1) for (let line = 1; line < 8; line += 1) {
          const hit = document.elementFromPoint(sheet.left + (sheet.width * column) / 8, sheet.top + (sheet.height * line) / 8);
          if (hit && region.contains(hit) && !hit.closest("button, [role=status], [data-workspace-canvas-control]")) free += 1;
        }
        const tops = [...root.querySelectorAll<HTMLElement>("[data-workspace-slot^=top]")].map((slot) => slot.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.height > 0).map((box) => Math.round(box.top));
        return {
          narrow: root.hasAttribute("data-workspace-narrow"), sideways: root.hasAttribute("data-workspace-sideways"),
          planOnly: root.hasAttribute("data-plan-only"),
          rails: [...root.querySelectorAll("[data-workspace-slot^=rail-]")].filter(shown).length,
          topRows: new Set(tops).size, windows: ids.filter((id) => shown(document.getElementById(id))),
          rows, listHeight: scroller?.clientHeight ?? 0, listScroll: scroller?.scrollTop ?? 0, free,
          poste: new URLSearchParams(location.search).get("poste"),
          zoom: [...document.querySelectorAll("button")].find((button) => /Rétablir le zoom/.test(button.getAttribute("aria-label") ?? ""))?.textContent ?? null,
          sheet: sheet ? [sheet.left, sheet.top, sheet.width, sheet.height].map(Math.round) : null,
        };
      }, { ids: [...NARROW_START, ...NARROW_END] });
      /** Presses the centre of each of the first rows the list shows: the poste, its row, its heading; no other window. */
      const pressRows = async (count: number) => {
        const { windows: open, narrow } = await frame();
        // The poste's heading shows where its window is open: beside the list in the wide layout, folded under it as a sheet.
        const headed = !narrow && await windows.getByRole("button", "Poste sélectionné", { exact: true }).getAttribute("aria-expanded") === "true";
        const pressed: Array<{ label: string; x: number; y: number; poste: string | null }> = [];
        // The list opens on the poste of the address, which may be far down: back to its first rows, then each row is
        // pressed once it stands still (two readings at the same place).
        await ui.browser.evaluate(() => {
          let scroller: HTMLElement | null = document.querySelector<HTMLElement>('#poste-detail-fenetre-postes [role="listbox"]');
          while (scroller && !["auto", "scroll"].includes(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
          scroller?.scrollTo({ top: 0, behavior: "instant" });
          return null;
        });
        for (let index = 0; index < count; index += 1) {
          let row = (await frame()).rows[index];
          // The bars under the plan leave and come back with each poste and carry the sheets with them: a press counts
          // only if the row still had its centre under it when the press came, as the page saw it; otherwise the row is
          // read and pressed again.
          let aimed: { centred: boolean; own: boolean } | null = null;
          for (let aim = 0; aim < 5 && !aimed?.centred; aim += 1) {
            await expect.poll(async () => {
              const earlier = row;
              row = (await frame()).rows[index];
              return row.x === earlier.x && row.y === earlier.y;
            }).toBe(true);
            expect(row.reached, `le centre de la ligne ${index + 1} (${Math.round(row.x)}, ${Math.round(row.y)}) est le sien`).toBe(true);
            await ui.browser.evaluate(({ id }) => {
              const page = window as unknown as { rowPress?: { centred: boolean; own: boolean } | null };
              page.rowPress = null;
              addEventListener("pointerdown", (event) => {
                const target = document.getElementById(`poste-detail-${id}`);
                const box = target?.getBoundingClientRect();
                page.rowPress = {
                  centred: Boolean(box) && Math.abs(event.clientX - (box!.left + box!.width / 2)) < 2
                    && Math.abs(event.clientY - (box!.top + box!.height / 2)) < 2,
                  own: event.target instanceof Node && Boolean(target?.contains(event.target)),
                };
              }, { capture: true, once: true });
              return null;
            }, { id: row.id });
            await press(row.x, row.y);
            aimed = await ui.browser.evaluate(() => (window as unknown as { rowPress?: { centred: boolean; own: boolean } | null }).rowPress ?? null);
          }
          expect(aimed, `la ligne ${index + 1} reçoit l’appui fait en son centre`).toEqual({ centred: true, own: true });
          await expect.poll(async () => (await frame()).poste).toBe(row.id);
          await expect.poll(async () => (await frame()).rows[index].selected).toBe(true);
          if (headed) await expect(evidence.getByRole("heading", row.label, { exact: true })).toBeVisible();
          expect((await frame()).windows).toEqual(open);
          pressed.push({ label: row.label, x: Math.round(row.x), y: Math.round(row.y), poste: (await frame()).poste });
        }
        return pressed;
      };
      const shots: Record<string, string> = {};
      const sideways: Record<string, unknown> = {};

      // 1. Sideways, three postes then twenty: the wide layout in one top row, the list a window its rail button opens.
      for (const { count, seeded } of affaires) {
        for (const viewport of [{ width: 923, height: 307 }, { width: 874, height: 402 }, { width: 667, height: 375 }]) {
          const key = `${count}-postes-${viewport.width}x${viewport.height}`;
          await ui.browser.setViewport(viewport);
          await app.open(address(seeded, count - 1));
          await expect(screen.getByRole("img", /^plan-1\.pdf, page \d$/)).toBeVisible({ timeout: 60_000 });
          await expect.poll(async () => { const { narrow, sideways } = await frame(); return { narrow, sideways }; })
            .toEqual({ narrow: false, sideways: true });
          await expect(windows.getByRole("button", "Poste sélectionné", { exact: true })).toHaveAttribute("aria-expanded", "true");
          if (await listWindow.getAttribute("aria-expanded") !== "true") await listWindow.click();
          await expect(list).toBeVisible();
          const laid = await frame();
          expect({ rails: laid.rails, topRows: laid.topRows, rows: laid.rows.length }).toEqual({ rails: 2, topRows: 1, rows: count });
          // More than two rows of the list show, and beside it a press still reaches the plan's sheet: at least a
          // seventh of the 49 points tried on it, under the bars the selected poste lays over the plan.
          expect(laid.listHeight).toBeGreaterThan(72);
          expect(laid.free).toBeGreaterThanOrEqual(7);
          const pressed = await pressRows(3);
          await expect(screen.getByRole("img", /^plan-1\.pdf, page \d$/)).toBeVisible({ timeout: 30_000 });
          shots[key] = await app.screenshot(`poste-paysage-${key}`);
          sideways[key] = { listHeight: laid.listHeight, free: laid.free, pressed };
        }
      }

      // 2. Twenty postes at 874 × 402: the list scrolls to its last row, pressed at its centre like the others.
      await ui.browser.setViewport({ width: 874, height: 402 });
      await ui.browser.evaluate(() => {
        [...document.querySelectorAll('#poste-detail-fenetre-postes [role="option"]')].at(-1)!.scrollIntoView({ block: "nearest" });
        return null;
      });
      await expect.poll(async () => (await frame()).listScroll).toBeGreaterThan(0);
      let last = (await frame()).rows.at(-1)!;
      await expect.poll(async () => {
        const earlier = last;
        last = (await frame()).rows.at(-1)!;
        return last.x === earlier.x && last.y === earlier.y;
      }).toBe(true);
      expect(last.reached).toBe(true);
      await press(last.x, last.y);
      await expect.poll(async () => (await frame()).poste).toBe(last.id);
      await expect(evidence.getByRole("heading", last.label, { exact: true })).toBeVisible();

      // 3. The search is its icon in the one top row: a press opens the field, a query finds each page, and emptied
      // it is the icon again.
      const field = screen.getByRole("searchbox", "Rechercher dans le plan", { exact: true });
      const search = async () => (await ui.locator("[data-plan-search]").boundingBox())!;
      const icon = await search();
      expect(icon.width).toBeLessThanOrEqual(icon.height);
      await press(icon.x + icon.width / 2, icon.y + icon.height / 2);
      await expect(field).toBeFocused();
      await expect.poll(async () => (await search()).width).toBeGreaterThan(icon.width * 2);
      await field.fill("fictif");
      await expect(screen.getByRole("region", "Résultats de la recherche dans le plan")).toContainText("9 résultats", { timeout: 45_000 });
      expect((await frame()).topRows).toBe(1);
      shots.search = await app.screenshot("poste-paysage-recherche");
      // Emptied, a press outside it (here the row already selected) closes its card and leaves the icon.
      await field.fill("");
      const again = (await frame()).rows.at(-1)!;
      expect(again.reached, "la ligne sélectionnée reste atteignable à côté de la carte de recherche").toBe(true);
      await press(again.x, again.y);
      await expect.poll(async () => (await search()).width).toBe(icon.width);
      expect((await frame()).poste).toBe(last.id);

      // 4. Another page, zoomed twice; « Plan seul » and back; the phone turned upright and back: the page, the poste,
      // the zoom and the sheet's place stay, and the list is where it was.
      const planTools = screen.getByRole("toolbar", "Outils du plan", { exact: true });
      await screen.getByRole("button", "Page suivante", { exact: true }).click();
      const page = screen.getByRole("img", /^plan-1\.pdf, page \d$/);
      await expect(page).toBeVisible({ timeout: 30_000 });
      const zoomIn = planTools.getByRole("button", "Zoom avant", { exact: true });
      await zoomIn.click();
      await zoomIn.click();
      await expect.poll(async () => (await frame()).zoom).not.toBe("100 %");
      const kept = async () => {
        const { poste, zoom, sheet } = await frame();
        return { page: await page.getAttribute("aria-label"), poste, zoom, sheet };
      };
      const framed = await kept();
      expect(framed.poste).toBe(last.id);
      await planTools.getByRole("button", "Plan seul", { exact: true }).click();
      await expect(screen.getByRole("button", "Afficher l’interface", { exact: true })).toBeVisible();
      await expect(list).toHaveCount(0);
      expect(await kept()).toMatchObject({ page: framed.page, poste: framed.poste, zoom: framed.zoom });
      shots.planOnly = await app.screenshot("poste-paysage-plan-seul");
      await screen.getByRole("button", "Afficher l’interface", { exact: true }).click();
      await expect(list).toBeVisible();
      await expect.poll(kept).toEqual(framed);
      await ui.browser.setViewport({ width: 402, height: 874 });
      await expect.poll(async () => (await frame()).narrow).toBe(true);
      expect(await kept()).toMatchObject({ page: framed.page, poste: framed.poste, zoom: framed.zoom });
      await ui.browser.setViewport({ width: 874, height: 402 });
      await expect.poll(async () => (await frame()).narrow).toBe(false);
      await expect.poll(kept).toEqual(framed);
      await expect(list).toBeVisible();
      expect((await frame()).rows.find((row) => row.selected)?.id).toBe(last.id);
      shots.turned = await app.screenshot("poste-paysage-retour");

      // 5. The controls. A tablet held upright keeps its bottom sheets and a desk its windows: there too a press at
      // the centre of a row selects it.
      const controls: Record<string, unknown> = {};
      for (const [name, viewport, narrow] of [["tablette", { width: 820, height: 1024 }, true], ["bureau", { width: 1280, height: 800 }, false]] as const) {
        await ui.browser.setViewport(viewport);
        await app.open(address(affaires[1].seeded, 19));
        await expect(screen.getByRole("img", /^plan-1\.pdf, page \d$/)).toBeVisible({ timeout: 60_000 });
        await expect.poll(async () => (await frame()).narrow).toBe(narrow);
        if (narrow) {
          const heading = ui.locator('#poste-detail-fenetre-postes button[aria-controls][aria-expanded]');
          if (await heading.getAttribute("aria-expanded") !== "true") await heading.press("Enter");
        } else if (await listWindow.getAttribute("aria-expanded") !== "true") await listWindow.click();
        await expect(list).toBeVisible();
        controls[name] = await pressRows(3);
        shots[name] = await app.screenshot(`poste-paysage-${name}`);
      }

      // Nothing was decided, measured or reviewed on either affaire.
      expect(await written()).toEqual(before);
      await recordEvidence(army, "POSTE-PAYSAGE01", { projects: affaires.map(({ count, seeded }) => ({ count, projectId: seeded.projectId })),
        sideways, controls, screenshots: shots,
        boundary: "Owned stack; fictional PDF and answers seeded by the database's functions; no AI call, no e-mail. A desktop "
          + "browser at a phone's sizes, pressed with the mouse at each row's centre: no physical device, no on-screen keyboard." });
    });
});
