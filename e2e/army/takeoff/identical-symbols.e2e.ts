import { createCanvas, GlobalFonts } from "@napi-rs/canvas";
import { PDFDocument, rgb } from "pdf-lib";
import { randomUUID } from "node:crypto";

import { apiRequest, recordEvidence } from "../critical/fixtures";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readCountAnswers, setPosteHighlightAside } from "./count-marks-support";
import { describe, expect, nativeTest as test } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";
import { REVIEW_EQUIPMENT, REVIEW_EXAMPLE, REVIEW_LEGEND, SYMBOL_SHEET, symbolSearchPdf } from "./symbol-search-support";

// « Symboles identiques » on the detail of an item, on the owned stack: a fictional vector plan of nine pages whose page 2
// draws six identical valves and a seventh in its legend (symbol-search-support.ts), read against the affaire's list, one
// count mark placed on the second valve. At three screen sizes (a laptop, a tablet held both ways), the estimator presses
// the plan's « Symboles identiques » tool, taps a valve: the six are highlighted and counted, the legend's copy shown
// apart and never counted; the bar visits them and, the plan zoomed on one, says where the others lie beyond its edges.
// A tap beside any symbol, the tool armed, says what to do instead. A click on the mark in « Repères du poste » brings the plan to it,
// zoomed in from the whole sheet. « Affichage », in the bar, shows the plan washed out with the copies in orange by default;
// the dark veil chosen at the first size is still the display at the second (kept on the device), « Rétablir » returns to
// the default; Escape closes the panel, not the tool. A viewing aid: no mark, no quantity, no row is written by it. Each state is captured.
// « Surbrillance du poste », on by default, highlights the poste's marked valve and gives way while the tool is armed; it is
// then turned off for the rest of the journey, kept so on the device. Fictional values; no AI call, no e-mail.

const OPTIONS = { session: "army", trace: "off" as const, tags: ["critical", "local"], timeout: 300_000 };
const LABEL = "Vanne d’arrêt fictive";
const PAGE = REVIEW_EXAMPLE.page;
const ON_PAGE = REVIEW_EQUIPMENT.filter((symbol) => symbol.page === PAGE).length;
const MARKED = REVIEW_EQUIPMENT.filter((symbol) => symbol.page === PAGE)[1];
const SIZES = [[1366, 900], [1180, 820], [820, 1180]] as const;

/** What the affaire holds that a viewing aid must never change: its marks, their commands and journal, its answers. */
const written = (projectId: string) => querySql(`select jsonb_build_array(
  (select count(*) from public.takeoff_count_marks where project_id = '${projectId}'),
  (select count(*) from public.takeoff_count_mark_commands where project_id = '${projectId}'),
  (select count(*) from public.takeoff_count_mark_events where project_id = '${projectId}'),
  (select jsonb_agg(to_jsonb(answer) order by id) from public.takeoff_item_answers answer
    where project_id = '${projectId}'))::text;`);

describe("Symboles identiques sur le plan", () => {
  test("SYMBOLES-IDENTIQUES01 montre les symboles identiques à celui touché, les parcourt, ramène le plan au repère cliqué, sans rien écrire",
    OPTIONS, async ({ ui }) => {
      const { app, army, browser, screen } = ui;
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SYMID" });
      const name = "Vannes-identiques-fictif.pdf";
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-SYMBOLES-IDENTIQUES`, labels: [LABEL],
        plans: [{ name, measures: { [LABEL]: { quantity: ON_PAGE, page: PAGE } },
          pdf: await symbolSearchPdf("vector", [...REVIEW_EQUIPMENT, REVIEW_LEGEND]) }] });
      const [plan] = seeded.plans;
      const itemId = seeded.items[LABEL];
      const answerId = (await readCountAnswers(seeded.projectId))[itemId];
      const detail = `/dashboard/affaires/${seeded.projectId}/takeoff?poste=${itemId}&plan=${plan.fileId}&page=${PAGE}`;
      await app.open(detail);
      // One mark on the second valve, as the member would have placed it: the list's click brings the plan to it.
      const marked = await apiRequest(browser, "POST", `/api/affaires/${seeded.projectId}/takeoff/count-marks`, {
        intentKey: randomUUID(), revisions: { [answerId]: 0 },
        gestures: [{ op: "add", answer_id: answerId, key: randomUUID(), page: PAGE, x: MARKED.x / SYMBOL_SHEET.width,
          y: MARKED.y / SYMBOL_SHEET.height, geometry: { version: 1, view_box: [0, 0, SYMBOL_SHEET.width, SYMBOL_SHEET.height],
            rotation: 0, user_unit: 1, width: SYMBOL_SHEET.width, height: SYMBOL_SHEET.height } }],
      });
      expect(marked.status).toBe(200);
      const before = await written(seeded.projectId);
      const label = `${name}, page ${PAGE}`;
      const sheet = screen.getByRole("img", label, { exact: true });
      // The tool's name is its words, then its key (S) shown beside them.
      const tool = screen.getByRole("button", /^Symboles identiques/);
      const bar = screen.getByRole("group", "Symboles identiques", { exact: true });
      // What the tool says, read from its one live region (the bar shows the same words).
      const status = ui.locator('[data-testid="symboles-identiques-annonce"]');
      const shots: string[] = [];
      /** A state captured once the sheet is drawn at its scale and the tools' short transitions are over. */
      const capture = async (name: string) => {
        await expect(screen.getByLabel("Rendu du plan", { exact: true })).toHaveCount(0);
        // The finite motions over (transitions, the plan's move, the rings' emphasis); the waiting pulse loops.
        await expect.poll(() => browser.evaluate(() => document.getAnimations().filter((motion) => motion.playState === "running"
          && motion.effect?.getComputedTiming().iterations !== Infinity).length)).toBe(0);
        shots.push(await app.screenshot(name));
      };

      /** Where a point of the sheet is on screen, once the sheet stops moving. */
      const onScreen = (point: { x: number; y: number }) => browser.evaluate(async ({ label, point, size }) => {
        let previous: DOMRect | null = null;
        for (let frame = 0; frame < 600; frame++) {
          await new Promise(requestAnimationFrame);
          // Looked up each frame: a sharper page is drawn on the spare canvas, which then takes the shown one's place.
          const canvas = [...document.querySelectorAll<HTMLCanvasElement>('canvas[role="img"]:not([hidden])')]
            .find((item) => item.getAttribute("aria-label") === label);
          const box = canvas?.getBoundingClientRect() ?? new DOMRect();
          if (previous && box.left === previous.left && box.top === previous.top && box.width === previous.width && box.width > 0) {
            return { x: box.left + box.width * point.x / size.width, y: box.top + box.height * point.y / size.height };
          }
          previous = box;
        }
        throw new Error("La feuille ne s’est pas posée.");
      }, { label, point, size: SYMBOL_SHEET });
      const tap = async (point: { x: number; y: number }) => {
        const at = await onScreen(point);
        await browser.mouse.move(at.x, at.y);
        await browser.mouse.down();
        await browser.mouse.up();
      };
      // The bar never covers the plan's tools (the rail at the left from 64rem, the toolbar at the bottom under it)
      // and never leaves the screen.
      const barClear = () => browser.evaluate(() => {
        const bar = document.querySelector('[role="group"][aria-label="Symboles identiques"]')?.getBoundingClientRect();
        const toolbar = document.querySelector('[role="toolbar"][aria-label="Outils du plan"]')?.getBoundingClientRect();
        if (!bar || !toolbar) return false;
        const apart = bar.bottom <= toolbar.top + 1 || bar.top >= toolbar.bottom - 1 || bar.right <= toolbar.left || bar.left >= toolbar.right;
        return apart && bar.left >= 0 && bar.right <= innerWidth && bar.bottom <= innerHeight;
      });

      for (const [index, [width, height]] of SIZES.entries()) {
        await browser.setViewport({ width, height });
        await app.open(detail);
        await expect(sheet).toBeVisible({ timeout: 30_000 });
        const size = `${width}x${height}`;
        if (index === 0) {
          // « Surbrillance du poste », on by default, shows the poste's marked valve; « Symboles identiques » armed takes
          // its place (one veil at a time), and it comes back when the tool leaves. Then set aside (kept on this device):
          // this journey's taps are read on the sheet fitted.
          const posteBar = screen.getByRole("group", "Surbrillance du poste", { exact: true });
          await expect(ui.locator('[data-testid="surbrillance-poste-annonce"]')).toHaveText(/^1 élément situé dans les pièces/,
            { timeout: 30_000 });
          await expect(ui.locator('[data-testid="surbrillance-poste-element"]')).toHaveCount(1);
          await tool.click();
          await expect(posteBar).toHaveCount(0);
          await expect(ui.locator('[data-testid="surbrillance-poste"]')).toHaveCount(0);
          await tool.click();
          await expect(posteBar).toBeVisible();
          await setPosteHighlightAside(screen);
          await expect(posteBar).toHaveCount(0);
        }

        // Armed from the plan's tools: the bar says what to do.
        await expect(tool).toHaveAttribute("aria-pressed", "false");
        await tool.click();
        await expect(tool).toHaveAttribute("aria-pressed", "true");
        await expect(status).toHaveText("Touchez un symbole sur le plan.");
        await expect.poll(barClear).toBe(true);
        await capture(`symboles-identiques-${size}-arme`);

        // The tap: its spot pulses while the server looks.
        let release!: () => void;
        const held = new Promise<void>((resolve) => { release = resolve; });
        const route = "**/takeoff/count-marks/identical-symbols";
        await browser.route(route, async (request) => { await held; await request.fallback(); });
        await tap({ x: REVIEW_EXAMPLE.x + 6, y: REVIEW_EXAMPLE.y });
        await expect(status).toHaveText("Recherche des symboles identiques…");
        await expect(ui.locator('[data-testid="symboles-identiques-attente"]')).toBeVisible();
        await capture(`symboles-identiques-${size}-recherche`);
        release();
        await browser.unroute(route);

        // The copies, the legend's apart.
        await expect(status).toHaveText(`${ON_PAGE} symboles identiques sur cette feuille · 1 dans la légende, non compté`,
          { timeout: 30_000 });
        await expect(bar).toContainText(`1 / ${ON_PAGE}`);
        await expect(ui.locator('[data-testid="symbole-identique"][data-legend]')).toHaveCount(1);
        await expect(tool).toHaveAttribute("aria-pressed", "true");
        await expect.poll(barClear).toBe(true);
        await capture(`symboles-identiques-${size}-resultat`);

        // « Affichage »: how the copies stand out. The plan washed out, the copies repainted in orange, by default; the
        // choice of the first size (the dark veil) is the display of the second, kept on this device until « Rétablir ».
        const highlight = ui.locator('[data-testid="symboles-identiques-surlignage"]');
        const recoloured = ui.locator('[data-testid="symboles-identiques-couleur"] rect');
        await expect(highlight).toHaveAttribute("data-backdrop", index === 1 ? "veil" : "fade");
        await bar.getByRole("button", "Affichage", { exact: true }).click();
        const display = screen.getByRole("dialog", "Affichage des symboles identiques", { exact: true });
        await expect(display).toBeVisible();
        // The panel stays on the screen, above the bar.
        await expect.poll(async () => {
          const panel = await display.boundingBox();
          return Boolean(panel && panel.y >= 0 && panel.x >= 0 && panel.x + panel.width <= width && panel.y + panel.height <= height);
        }).toBe(true);
        if (index === 0) {
          await expect(recoloured).toHaveCount(ON_PAGE);
          // The colour blends with the plan itself: its layer follows the page's canvas, and nothing isolates it from it.
          expect(await browser.evaluate(() => {
            const layer = document.querySelector('[data-testid="symboles-identiques-couleur"]');
            const slot = layer?.parentElement;
            return Boolean(layer && slot && getComputedStyle(layer).mixBlendMode === "lighten"
              && slot.previousElementSibling?.tagName === "CANVAS" && getComputedStyle(slot).isolation !== "isolate");
          })).toBe(true);
          await display.getByRole("radio", /Voile sombre/).click();
          await expect(highlight).toHaveAttribute("data-backdrop", "veil");
          await expect(recoloured).toHaveCount(0);
        }
        await capture(`symboles-identiques-${size}-affichage`);
        if (index === 1) {
          await display.getByRole("button", "Rétablir", { exact: true }).click();
          await expect(highlight).toHaveAttribute("data-backdrop", "fade");
          await expect(recoloured).toHaveCount(ON_PAGE);
        }
        await browser.keyboard.press("Escape");
        await expect(display).toHaveCount(0);
        await expect(bar).toBeVisible();

        // One copy brought into view: the others lie beyond the edges, each edge saying how many.
        await bar.getByRole("button", "Symbole suivant", { exact: true }).click();
        await expect(bar).toContainText(`2 / ${ON_PAGE}`);
        await expect(screen.getByRole("button", /^\d+ symboles? identiques? (plus haut|à droite|plus bas|à gauche) : montrer le plus proche$/)
          .first()).toBeVisible();
        await capture(`symboles-identiques-${size}-bords`);
        await bar.getByRole("button", "Symbole précédent", { exact: true }).click();
        await bar.getByRole("button", "Symbole précédent", { exact: true }).click();
        await expect(bar).toContainText(`${ON_PAGE} / ${ON_PAGE}`);

        // Pressed again, the tool leaves; nothing is highlighted any more.
        await tool.click();
        await expect(tool).toHaveAttribute("aria-pressed", "false");
        await expect(bar).toHaveCount(0);
        await expect(ui.locator('[data-testid="symbole-identique"]')).toHaveCount(0);

        // A tap beside any symbol, the tool armed: the bar says what to do instead. Escape leaves.
        await screen.getByRole("button", "Ajuster", { exact: true }).click();
        await tool.click();
        await expect(status).toHaveText("Touchez un symbole sur le plan.");
        await tap({ x: 600, y: 440 });
        await expect(status).toHaveText("Aucun symbole reconnu ici. Touchez le centre du symbole ou encadrez-le.", { timeout: 30_000 });
        await expect(bar.getByRole("button", "Encadrer le symbole", { exact: true })).toBeVisible();
        await capture(`symboles-identiques-${size}-rien`);
        await browser.keyboard.press("Escape");
        await expect(bar).toHaveCount(0);

        // The mark clicked in « Repères du poste »: the plan brings it into the free area and outlines it for a moment. It
        // zooms in only when the mark is out of sight (under the panel just opened) or too small; it never zooms out.
        await screen.getByRole("button", "Ajuster", { exact: true }).click();
        const fitted = (await sheet.boundingBox())!.width;
        const panel = screen.getByRole("button", "Repères du poste", { exact: true });
        if (await panel.getAttribute("aria-expanded") !== "true") await panel.click();
        await ui.locator('[data-testid="repere-ligne"]').first().click();
        await expect(ui.locator('[data-testid="plan-brought"]')).toBeVisible();
        await expect.poll(async () => (await sheet.boundingBox())!.width).toBeGreaterThan(fitted * 0.98);
        await expect.poll(() => browser.evaluate(() => {
          const area = document.querySelector("[data-workshop-fit-area]")!.getBoundingClientRect();
          const pin = document.querySelector('[data-testid="repere"]')!.getBoundingClientRect();
          const x = pin.left + pin.width / 2, y = pin.top + pin.height / 2;
          return x > area.left && x < area.right && y > area.top && y < area.bottom;
        })).toBe(true);
        await capture(`symboles-identiques-${size}-repere-ramene`);
      }

      expect(await written(seeded.projectId)).toEqual(before);
      await recordEvidence(army, "SYMBOLES-IDENTIQUES01", { projectId: seeded.projectId, plan: plan.fileId, page: PAGE,
        counted: ON_PAGE, legend: 1, sizes: SIZES, unchanged: before, screenshots: shots });
    });
});

// The same four trades printed as PDF text and as pixels. Two relevant labels per row,
// a similar but incompatible label, and a second copy of the first label inside the legend.
// Seeded quantities deliberately differ from the number of printed labels.
const TRADES = [
  ["Vanne EF DN 20", "VANNE EF DN20", "ROBINET D'ARRET EF DN20", "VANNE ECS DN20"],
  ["Bouche de soufflage", "BOUCHE DE SOUFFLAGE", "BOUCHE SOUFFLAGE", "BOUCHE EXTRACTION"],
  ["Cloison BA13", "CLOISON BA13", "CLOISON EN BA 13", "CLOISON BA18"],
  ["Bloc-porte", "BLOC PORTE", "BLOC-PORTE", "FENETRE"],
] as const;

async function tradeSheets(scanWidth = 1200) {
  const pdf = await PDFDocument.create();
  const width = 1200, height = 720;
  const vector = pdf.addPage([width, height]);
  const image = createCanvas(width * 2, height * 2);
  const pen = image.getContext("2d");
  pen.scale(2, 2);
  pen.fillStyle = "white";
  pen.fillRect(0, 0, width, height);
  pen.fillStyle = "black";
  // Same glyphs and boxes on Linux and macOS, using the font shipped with the PDF reader.
  const font = GlobalFonts.registerFromPath("node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", "ArmyPlan");
  if (!font) throw new Error("Police du plan fictif indisponible.");
  pen.font = "17px ArmyPlan";
  const label = (text: string, x: number, y: number) => {
    vector.drawText(text, { x, y: height - y, size: 17 });
    pen.fillText(text, x, y);
  };
  const rect = (x: number, y: number, w: number, h: number) => {
    vector.drawRectangle({ x, y: height - y - h, width: w, height: h, borderColor: rgb(0, 0, 0), borderWidth: 1 });
    pen.strokeRect(x, y, w, h);
  };
  rect(25, 45, 870, 630);
  rect(924, 45, 252, 265);
  label("LEGENDE", 945, 88);
  TRADES.forEach(([, first, second, other], row) => {
    const y = 131 + row * 150;
    label(first, 65, y);
    label(second, 340, y);
    label(other, 666, y);
    label(first, 945, 133 + row * 46);
    for (const x of [65, 340, 666]) rect(x, y + 20, 130, 23);
  });
  const raster = pdf.addPage([scanWidth, height]);
  raster.drawImage(await pdf.embedPng(image.toBuffer("image/png")), { x: 0, y: 0, width, height });
  return Buffer.from(await pdf.save());
}

describe("Repérage par poste dans la recherche du plan", () => {
  test("POSTE-LIB01 retrouver les libellés de quatre lots sur le dessin et sur son scan sans modifier le métré",
    OPTIONS, async ({ ui }) => {
      const { app, army, browser, screen } = ui;
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "LIB" });
      const name = "Atelier-rdc.pdf";
      const labels = TRADES.map(([label]) => label);
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-LIBELLES`, labels, pages: [1, 2],
        itemUnits: { "Cloison BA13": "m2" },
        plans: [{ name, pageCount: 2, pdf: await tradeSheets(),
          measures: Object.fromEntries(labels.map((label, i) => [label, { quantity: 5 + i, page: 1 }])) }] });
      const before = await written(seeded.projectId);
      const results = [];
      const field = screen.getByRole("searchbox", "Rechercher dans le plan", { exact: true });
      const card = screen.getByRole("region", "Résultats de la recherche dans le plan");
      const lines = ui.locator('[aria-label="Résultats de la recherche dans le plan"] li button');
      for (const [row, [designation]] of TRADES.entries()) {
        await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff?poste=${seeded.items[designation]}&plan=${seeded.plans[0].fileId}&page=1`);
        for (const page of [1, 2]) {
          if (page === 2) await screen.getByRole("button", "Page suivante", { exact: true }).click();
          await expect(screen.getByRole("img", `${name}, page ${page}`, { exact: true })).toBeVisible();
          await expect(screen.getByLabel("Rendu du plan", { exact: true })).toHaveCount(0);
          const start = performance.now();
          await field.click();
          const find = card.getByRole("button", "Repérer ce poste", { exact: true });
          await find.click();
          const source = page === 1 ? "Texte PDF" : "Lecture du scan";
          await expect(card).toContainText("2 mentions à vérifier · " + source, { timeout: 45_000 });
          const ms = performance.now() - start;
          await expect(lines).toHaveCount(2);
          const names = await browser.evaluate(() => Array.from(
            document.querySelectorAll('[aria-label="Résultats de la recherche dans le plan"] li button'), el => el.textContent));
          const centres: { x: number; y: number }[] = [];
          for (let i = 0; i < 2; i++) {
            await lines.nth(i).click();
            await expect(lines.nth(i)).toHaveAttribute("aria-current", "true");
            await expect(ui.locator("[data-plan-search-hit]")).toHaveCount(1);
            // Verify against the drawing, independently from the text matcher, after any pan or zoom.
            const centre = await browser.evaluate(() => {
              const canvas = document.querySelector('canvas[role="img"]:not([hidden])')!.getBoundingClientRect();
              const box = document.querySelector("[data-plan-search-hit]")!.getBoundingClientRect();
              return { x: 1200 * (box.x + box.width / 2 - canvas.x) / canvas.width,
                y: 720 * (box.y + box.height / 2 - canvas.y) / canvas.height };
            });
            centres.push(centre);
          }
          centres.sort((left, right) => left.x - right.x);
          expect(centres[0].x).toBeGreaterThan(65);
          expect(centres[0].x).toBeLessThan(305);
          expect(centres[1].x).toBeGreaterThan(340);
          expect(centres[1].x).toBeLessThan(600);
          for (const centre of centres) expect(Math.abs(centre.y - (123 + row * 150))).toBeLessThan(14);
          if (row === 0) {
            await card.getByRole("button", "Mention précédente").click();
            await expect(lines.first()).toHaveAttribute("aria-current", "true");
            await expect(screen.getByLabel("Rendu du plan", { exact: true })).toHaveCount(0);
            await app.screenshot("POSTE-LIB01-" + page);
          }
          await card.getByRole("button", "Effacer", { exact: true }).click();
          await expect(ui.locator("[data-plan-search-hit]")).toHaveCount(0);
          const again = performance.now();
          await find.click();
          await expect(card).toContainText("2 mentions à vérifier · " + source);
          results.push({ row, page, designation, ms, names, onSheet: 2, centres, againMs: performance.now() - again });
          await browser.keyboard.press("Escape");
          await expect(card).toHaveCount(0);
        }
      }
      expect(await written(seeded.projectId)).toEqual(before);
      await recordEvidence(army, "trade-labels", { results });
    });
});

test("POSTE-RECHERCHE la barre de comptage laisse le résultat de recherche cliquable", OPTIONS, async ({ ui }) => {
  const { app, army, browser, screen } = ui;
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "CHERCHE" });
  const name = "comptage.pdf";
  const document = await PDFDocument.create();
  document.addPage([2384, 1684]).drawText("TESTLECTURE", { x: 31, y: 28, size: 12 });
  const seeded = await seedItemSendAffaire(owner, {
    name: `${army.runPrefix}-RECHERCHE`, labels: ["Lavabo"], pages: [1],
    plans: [{ name, pageCount: 1, measures: { Lavabo: { quantity: 2, page: 1 } }, pdf: Buffer.from(await document.save()) }],
  });
  await browser.setViewport({ width: 1280, height: 800 });
  await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${seeded.plans[0].fileId}`);
  await browser.evaluate(() => { performance.setResourceTimingBufferSize(2000); return true; });
  await screen.getByRole("link", "Détail de « Lavabo » sur le plan", { exact: true }).click();
  await expect(screen.getByRole("img", name + ", page 1", { exact: true })).toBeVisible();
  await expect(screen.getByLabel("Rendu du plan", { exact: true })).toHaveCount(0);
  const frame = screen.getByRole("button", "Encadrer le symbole", { exact: true });
  await expect(frame).toBeVisible();
  const field = screen.getByRole("searchbox", "Rechercher dans le plan", { exact: true });
  await field.fill("testlecture");
  const card = screen.getByRole("region", "Résultats de la recherche dans le plan");
  const result = card.getByRole("button", "TESTLECTURE", { exact: true });
  await result.click();
  await expect(result).toHaveAttribute("aria-current", "true");
  await expect(ui.locator("[data-plan-search-hit]")).toHaveCount(1);
  // The text layer belongs to the single, small attested PDF already on screen.
  const transfers = await browser.evaluate(() => performance.getEntriesByType("resource")
    .filter((entry) => new URL(entry.name).pathname.includes("/vector-plans/")).length);
  expect(transfers).toBe(1);

  await browser.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await frame.click();
  await expect(screen.getByRole("button", "Annuler le rectangle", { exact: true })).toBeVisible();
});

test("POSTE-OCR01 relire le scan depuis deux postes et retrouver un repère libre sur chaque feuille", OPTIONS, async ({ ui }) => {
  const { app, army, browser, screen } = ui;
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "LECTURE" });
  const name = "Atelier-lecture.pdf";
  // The scanned sheet is too large for one image: one worker reads its three parts.
  const scanWidth = 2000;
  const labels = TRADES.slice(0, 2).map(([label]) => label);
  const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-LECTURE`, labels, pages: [1, 2],
    plans: [{ name, pageCount: 2, pdf: await tradeSheets(scanWidth),
      measures: Object.fromEntries(labels.map((label, i) => [label, { quantity: 5 + i, page: 2 }])) }] });
  const before = await written(seeded.projectId);
  const field = screen.getByRole("searchbox", "Rechercher dans le plan", { exact: true });
  const card = screen.getByRole("region", "Résultats de la recherche dans le plan");
  const table = screen.getByRole("table", "Postes du métré", { exact: true });
  await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff?posteLimit=25`);
  await expect(table).toBeVisible();
  // Count full image transfers, not the PDF worker's unrelated messages. Forward the same buffers.
  await browser.evaluate(() => {
    const post = Worker.prototype.postMessage;
    document.documentElement.dataset.sheetReads = "0";
    Worker.prototype.postMessage = new Proxy(post, {
      apply(target, worker, args) {
        const raster = args[0];
        if (raster?.rgba instanceof Uint8ClampedArray && raster.width && raster.height && raster.zoom) {
          const d = document.documentElement.dataset;
          d.sheetReads = String(Number(d.sheetReads) + 1);
        }
        return Reflect.apply(target, worker, args);
      },
    });
    return true;
  });
  const reads = () => browser.evaluate(() => Number(document.documentElement.dataset.sheetReads));
  const openPoste = async (label: string) => {
    await screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true }).click();
    await expect(screen.getByRole("img", name + ", page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(screen.getByLabel("Rendu du plan", { exact: true })).toHaveCount(0);
  };
  const lookup = async (expected: string) => {
    const start = performance.now();
    await field.click();
    await card.getByRole("button", "Repérer ce poste", { exact: true }).click();
    await expect(card).toContainText("2 mentions à vérifier · Lecture du scan", { timeout: 90_000 });
    await expect(card.getByRole("button", expected, { exact: true })).toBeVisible();
    return performance.now() - start;
  };
  await openPoste(labels[0]);
  const firstMs = await lookup(TRADES[0][1]);
  expect(await reads()).toBe(3);
  const searchStart = performance.now();
  await field.fill("bouche extraction");
  await expect(card).toContainText("Scan à vérifier");
  await expect(card).toContainText("2 résultats sur 2 feuilles");
  const searchMs = performance.now() - searchStart;
  const query = card.getByRole("button", "BOUCHE EXTRACTION", { exact: true });
  await expect(query).toHaveCount(2);
  await query.nth(1).click();
  await expect(query.nth(1)).toHaveAttribute("aria-current", "true");
  await expect(screen.getByRole("img", name + ", page 2", { exact: true })).toBeVisible();
  await expect(ui.locator("[data-plan-search-hit]")).toHaveCount(1);
  await expect(screen.getByLabel("Rendu du plan", { exact: true })).toHaveCount(0);
  const scan = 1;
  const centre = await browser.evaluate((sheet) => {
    const canvas = document.querySelector('canvas[role="img"]:not([hidden])')!.getBoundingClientRect();
    const box = document.querySelector("[data-plan-search-hit]")!.getBoundingClientRect();
    return { x: sheet * (box.x + box.width / 2 - canvas.x) / canvas.width,
      y: 720 * (box.y + box.height / 2 - canvas.y) / canvas.height };
  }, scanWidth);
  expect(centre.x).toBeGreaterThan(666);
  expect(centre.x).toBeLessThan(886);
  expect(Math.abs(centre.y - 273)).toBeLessThan(14);
  await app.screenshot("POSTE-OCR01-recherche");
  await browser.keyboard.press("Escape");
  await screen.getByRole("navigation", "Fil d'Ariane", { exact: true }).getByRole("link", "Métrés", { exact: true }).press("Enter");
  await expect(table).toBeVisible();
  await openPoste(labels[1]);
  const secondMs = await lookup(TRADES[1][1]);
  const transfers = await reads();
  expect(transfers).toBe(3);
  // A new document must also work without any prior search by trade.
  await browser.reload();
  await expect(screen.getByRole("img", name + ", page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(screen.getByLabel("Rendu du plan", { exact: true })).toHaveCount(0);
  await field.fill("bouche extraction");
  const read = card.getByRole("button", "Lire le scan", { exact: true });
  await expect(read).toBeVisible();
  await expect(query).toHaveCount(1);
  await app.screenshot("POSTE-OCR01-lecture");
  await read.click();
  await expect(card).toContainText("Scan à vérifier", { timeout: 90_000 });
  await expect(query).toHaveCount(2);
  await expect(read).toHaveCount(0);
  expect(await written(seeded.projectId)).toEqual(before);
  await recordEvidence(army, "lecture-scan", { firstMs, secondMs, searchMs, transfers, vector: 1, scan, centre });
});

/** A key printed on the plan and in two schedules. The neighbouring BS-10 must never explain BS-1. */
async function keySheets(scan: boolean) {
  const pdf = await PDFDocument.create();
  const font = GlobalFonts.registerFromPath("node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf", "ArmyLegend");
  if (!font) throw new Error("Police du plan fictif indisponible.");
  for (const description of ["BOUCHE SOUFFLAGE", "BLOC PORTE"]) {
    const page = pdf.addPage([1200, 720]);
    const image = createCanvas(2400, 1440);
    const pen = image.getContext("2d");
    pen.scale(2, 2);
    pen.fillStyle = "white";
    pen.fillRect(0, 0, 1200, 720);
    pen.fillStyle = "black";
    pen.font = "20px ArmyLegend";
    const label = (text: string, x: number, y: number) => {
      if (scan) pen.fillText(text, x, y);
      else page.drawText(text, { x, y: 720 - y, size: 20 });
    };
    for (const y of [86, 185, 415, 509, 612]) label("BS-1", 170 + y % 3 * 150, y);
    label("LEGENDE", 690, 250);
    label("BS-1", 690, 295);
    label(description, 750, 295);
    label("BS-10", 690, 338);
    label("CLOISON BA13", 762, 338);
    if (scan) page.drawImage(await pdf.embedPng(image.toBuffer("image/png")), { x: 0, y: 0, width: 1200, height: 720 });
  }
  return Buffer.from(await pdf.save());
}

test("REPERES01 consulte les définitions de deux feuilles sans changer les quantités", OPTIONS, async ({ ui }) => {
  const { app, army, browser, screen } = ui;
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "REPERE" });
  const label = "Bouche de soufflage", exact = { exact: true };
  const results = [];
  for (const scan of [false, true]) {
    const name = scan ? "Numerise.pdf" : "Dessin.pdf";
    const seeded = await seedItemSendAffaire(owner, { name: army.runPrefix + "-" + name, labels: [label], pages: [1, 2],
      plans: [{ name, pageCount: 2, pdf: await keySheets(scan), measures: { [label]: { quantity: 3, page: 1 } } }] });
    const before = await written(seeded.projectId);
    await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff?poste=${seeded.items[label]}&plan=${seeded.plans[0].fileId}&page=1`);
    const field = screen.getByRole("searchbox", "Rechercher dans le plan", exact);
    const card = screen.getByRole("region", "Résultats de la recherche dans le plan");
    const pageReady = async (page: number) => {
      await expect(screen.getByRole("img", name + ", page " + page, exact)).toBeVisible({ timeout: 30_000 });
      await expect(screen.getByLabel("Rendu du plan", exact)).toHaveCount(0);
    };
    await pageReady(1);
    await field.fill("BS-1");
    if (scan) {
      const read = card.getByRole("button", "Lire le scan", exact);
      await read.click();
      await expect(card).toContainText("6 résultats sur 1 feuille", { timeout: 45_000 });
      await screen.getByRole("button", "Page suivante", exact).click();
      await pageReady(2);
      await field.click();
      await read.click();
    }
    await expect(card).toContainText("12 résultats sur 2 feuilles", { timeout: 45_000 });
    await field.press("Enter");
    await pageReady(1);
    await expect(card).toContainText("Résultat 1 / 12");
    const medium = scan ? "scan" : "dessin";
    await app.screenshot("REPERES01-" + medium + "-depart");
    const start = performance.now();
    const steps = 2;
    await card.getByRole("button", "Voir les définitions", exact).click();
    await expect(card).toContainText("BOUCHE SOUFFLAGE");
    await expect(card).not.toContainText("CLOISON BA13");
    await card.getByRole("button", /BLOC PORTE/).click();
    await expect(card.getByRole("button", /BLOC PORTE/)).toHaveAttribute("aria-current", "true");
    await pageReady(2);
    await expect(ui.locator("[data-plan-search-hit]")).toHaveCount(1);
    const ms = performance.now() - start;
    const centre = await browser.evaluate(() => {
      const page = document.querySelector('canvas[role="img"]:not([hidden])')!.getBoundingClientRect();
      const mark = document.querySelector("[data-plan-search-hit]")!.getBoundingClientRect();
      return { x: 1200 * (mark.x + mark.width / 2 - page.x) / page.width,
        y: 720 * (mark.y + mark.height / 2 - page.y) / page.height };
    });
    expect(Math.abs(centre.y - 288)).toBeLessThan(12);
    expect(centre.x).toBeGreaterThan(685);
    expect(centre.x).toBeLessThan(890);
    await app.screenshot("REPERES01-" + medium + "-source");
    await card.getByRole("button", "Revenir à mon repère", exact).click();
    await pageReady(1);
    await expect(card).toContainText("Résultat 1 / 12");
    await expect(ui.locator("[data-plan-search-hit]")).toHaveCount(1);
    expect(await written(seeded.projectId)).toEqual(before);
    results.push({ medium, steps, centre, ms });
  }
  await recordEvidence(army, "REPERES01", { results });
});
