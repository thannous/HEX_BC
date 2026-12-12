import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readOwnedEntries } from "./item-table-support";
import { describe, expect, nativeTest as test, type NativeUi } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";

// The hand measures of a length poste the reading left uncertain, on a fictional plumbing sheet: no vector reading, so
// no scale of its own. The estimator poses the scale on a printed dimension, traces a run by taps, follows a printed
// pipe, reads the total, retains it through the existing entry, and finds tracés and entry again after a reload.
// Then those of a poste in m² on a fictional floor sheet: the estimator traces a room's outline, reads its area and
// retains it the same way; and fills a closed room by a click, its zone shown before it is saved, a room open by a door
// shown leaking into the next one.

const SHEET = { width: 595, height: 842 } as const;
/** 1 m of the building at 1/50 is 20 mm of paper. */
const POINTS_PER_METRE_AT_50 = 20 / (25.4 / 72);
/** A printed dimension of 5 m at 1/50, a run of 7 m to trace by hand, a pipe of 4 m then 3 m to follow. */
const DIMENSION = { y: 250, from: 100, to: 100 + 5 * POINTS_PER_METRE_AT_50 } as const;
const RUN = { y: 150, from: 100, to: 100 + 7 * POINTS_PER_METRE_AT_50 } as const;
const PIPE = { y: 620, from: 100, corner: 100 + 4 * POINTS_PER_METRE_AT_50, down: 620 - 3 * POINTS_PER_METRE_AT_50 } as const;

/** A fictional room of 4 m by 3 m at 1/50, drawn by its four walls: the surface a poste in m² is measured by. */
const ROOM = { x0: 100, y0: 400, x1: 100 + 4 * POINTS_PER_METRE_AT_50, y1: 400 + 3 * POINTS_PER_METRE_AT_50 } as const;
/**
 * A fictional living room of 3 m by 2 m beside a store room of 2 m by 2 m, under the dimension: the wall between them
 * has a door of 0.9 m, so a click in the living room finds both, 10 m², as « Remplir une zone » shows it.
 */
const OPEN = { x0: 100, x1: 100 + 5 * POINTS_PER_METRE_AT_50, wall: 100 + 3 * POINTS_PER_METRE_AT_50, y0: 60, y1: 60 + 2 * POINTS_PER_METRE_AT_50,
  door: [60 + 0.55 * POINTS_PER_METRE_AT_50, 60 + 1.45 * POINTS_PER_METRE_AT_50] } as const;

/** Nine fictional pages, each with the same sheet: the dimension, the run and the pipe, drawn as a CAD export draws lines. */
async function handMeasurePlanPdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 9; page += 1) {
    const sheet = document.addPage([SHEET.width, SHEET.height]);
    sheet.drawText(`Réseau EF fictif — page ${page}`.normalize("NFD").replace(/[̀-ͯ]/g, ""), { x: 60, y: 790, size: 14, font });
    const line = (x0: number, y0: number, x1: number, y1: number, thickness = 0.7) =>
      sheet.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness, color: rgb(0, 0, 0) });
    line(DIMENSION.from, DIMENSION.y, DIMENSION.to, DIMENSION.y, 0.3);
    line(DIMENSION.from, DIMENSION.y - 6, DIMENSION.from, DIMENSION.y + 6, 0.3);
    line(DIMENSION.to, DIMENSION.y - 6, DIMENSION.to, DIMENSION.y + 6, 0.3);
    sheet.drawText("5,00", { x: (DIMENSION.from + DIMENSION.to) / 2 - 10, y: DIMENSION.y + 6, size: 9, font });
    line(RUN.from, RUN.y, RUN.to, RUN.y, 1.2);
    line(PIPE.from, PIPE.y, PIPE.corner, PIPE.y, 1.2);
    line(PIPE.corner, PIPE.y, PIPE.corner, PIPE.down, 1.2);
  }
  return Buffer.from(await document.save());
}

/** Nine fictional pages of a floor sheet: the printed dimension of 5 m and the room's four walls. */
async function surfacePlanPdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 9; page += 1) {
    const sheet = document.addPage([SHEET.width, SHEET.height]);
    sheet.drawText(`Sol fictif - page ${page}`, { x: 60, y: 790, size: 14, font });
    const line = (x0: number, y0: number, x1: number, y1: number, thickness = 0.7) =>
      sheet.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness, color: rgb(0, 0, 0) });
    line(DIMENSION.from, DIMENSION.y, DIMENSION.to, DIMENSION.y, 0.3);
    line(DIMENSION.from, DIMENSION.y - 6, DIMENSION.from, DIMENSION.y + 6, 0.3);
    line(DIMENSION.to, DIMENSION.y - 6, DIMENSION.to, DIMENSION.y + 6, 0.3);
    sheet.drawText("5,00", { x: (DIMENSION.from + DIMENSION.to) / 2 - 10, y: DIMENSION.y + 6, size: 9, font });
    line(ROOM.x0, ROOM.y0, ROOM.x1, ROOM.y0, 1.2);
    line(ROOM.x1, ROOM.y0, ROOM.x1, ROOM.y1, 1.2);
    line(ROOM.x1, ROOM.y1, ROOM.x0, ROOM.y1, 1.2);
    line(ROOM.x0, ROOM.y1, ROOM.x0, ROOM.y0, 1.2);
  }
  return Buffer.from(await document.save());
}

/** Nine fictional pages of a floor sheet to fill: the dimension, the closed room, and the living room open on the store room. */
async function fillPlanPdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 9; page += 1) {
    const sheet = document.addPage([SHEET.width, SHEET.height]);
    sheet.drawText(`Logement fictif - page ${page}`, { x: 60, y: 790, size: 14, font });
    const line = (x0: number, y0: number, x1: number, y1: number, thickness = 0.7) =>
      sheet.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness, color: rgb(0, 0, 0) });
    line(DIMENSION.from, DIMENSION.y, DIMENSION.to, DIMENSION.y, 0.3);
    line(DIMENSION.from, DIMENSION.y - 6, DIMENSION.from, DIMENSION.y + 6, 0.3);
    line(DIMENSION.to, DIMENSION.y - 6, DIMENSION.to, DIMENSION.y + 6, 0.3);
    sheet.drawText("5,00", { x: (DIMENSION.from + DIMENSION.to) / 2 - 10, y: DIMENSION.y + 6, size: 9, font });
    line(ROOM.x0, ROOM.y0, ROOM.x1, ROOM.y0, 1.2);
    line(ROOM.x1, ROOM.y0, ROOM.x1, ROOM.y1, 1.2);
    line(ROOM.x1, ROOM.y1, ROOM.x0, ROOM.y1, 1.2);
    line(ROOM.x0, ROOM.y1, ROOM.x0, ROOM.y0, 1.2);
    line(OPEN.x0, OPEN.y0, OPEN.x1, OPEN.y0, 1.2);
    line(OPEN.x1, OPEN.y0, OPEN.x1, OPEN.y1, 1.2);
    line(OPEN.x1, OPEN.y1, OPEN.x0, OPEN.y1, 1.2);
    line(OPEN.x0, OPEN.y1, OPEN.x0, OPEN.y0, 1.2);
    line(OPEN.wall, OPEN.y0, OPEN.wall, OPEN.door[0], 1.2);
    line(OPEN.wall, OPEN.door[1], OPEN.wall, OPEN.y1, 1.2);
  }
  return Buffer.from(await document.save());
}

/** A tap of the mouse on a point of the sheet, given in PDF points (y up). The taps of a journey are centimetres apart: none
 *  is the second tap of a double tap, which would end a stroke. */
async function tapSheet(ui: NativeUi, x: number, y: number) {
  const box = await ui.locator('[data-testid="mesures-main-calque"]').boundingBox();
  if (!box) throw new Error("Le plan n’est pas affiché.");
  const at = { x: box.x + (x / SHEET.width) * box.width, y: box.y + (1 - y / SHEET.height) * box.height };
  await ui.mouse.move(at.x, at.y);
  await ui.mouse.down();
  await ui.mouse.up();
}

type SheetPointer = { type: "pointerdown" | "pointermove" | "pointerup"; x: number; y: number; pointerType: "pen" | "touch";
  pointerId: number; buttons: number; width?: number };

/**
 * Pointer events of a pen or a finger on the sheet (points in PDF points, y up), dispatched in the page as a tablet sends
 * them: the runner's own input is a mouse, so a pen's and a finger's pointer events are made in the page, where the
 * plan's listeners and the frame's receive them; only their trust differs from an iPad's.
 */
async function onSheet(ui: NativeUi, events: SheetPointer[], { captured = false } = {}) {
  const box = await ui.locator('[data-testid="mesures-main-calque"]').boundingBox();
  if (!box) throw new Error("Le plan n’est pas affiché.");
  const sent = events.map((event) => ({ ...event, x: box.x + (event.x / SHEET.width) * box.width,
    y: box.y + (1 - event.y / SHEET.height) * box.height }));
  await ui.browser.evaluate(({ list, captured }) => {
    // A captured pointer (a finger panning the plan) keeps sending to where it was pressed, wherever it goes.
    const first = captured && list[0] ? document.elementFromPoint(list[0].x, list[0].y) : null;
    for (const event of list) {
      const target = first ?? document.elementFromPoint(event.x, event.y);
      if (!target) throw new Error("Rien sous ce point.");
      target.dispatchEvent(new PointerEvent(event.type, { bubbles: true, cancelable: true, composed: true, pointerId: event.pointerId,
        pointerType: event.pointerType, isPrimary: true, button: 0, buttons: event.buttons, clientX: event.x, clientY: event.y,
        pressure: event.buttons ? 0.5 : 0, width: event.width ?? 1, height: event.width ?? 1 }));
    }
    return true;
  }, { list: sent, captured });
}

/** An Apple Pencil pressed at one point, slid and lifted at another. */
function penOnSheet(ui: NativeUi, from: { x: number; y: number }, to: { x: number; y: number }) {
  return onSheet(ui, [
    { type: "pointerdown", ...from, pointerType: "pen", pointerId: 7, buttons: 1 },
    { type: "pointermove", x: (from.x + to.x) / 2, y: (from.y + to.y) / 2, pointerType: "pen", pointerId: 7, buttons: 1 },
    { type: "pointermove", ...to, pointerType: "pen", pointerId: 7, buttons: 1 },
    { type: "pointerup", ...to, pointerType: "pen", pointerId: 7, buttons: 0 },
  ]);
}

/** Where the sheet sits in the plan's frame (the page's pan), to see that the plan does not move. */
async function sheetPlace(ui: NativeUi) {
  const place = await ui.browser.evaluate(() =>
    document.querySelector<HTMLElement>("[data-testid='poste-detail-plan'] canvas[role='img']")?.parentElement?.style.transform ?? null);
  // Never empty compared with empty: a sheet that cannot be found fails here.
  if (!place) throw new Error("La place de la feuille n’est pas lisible.");
  return place;
}

/** What lies on top at a point of the sheet: the plan itself, the tool's card, or something else over it. */
async function onTopAt(ui: NativeUi, x: number, y: number) {
  const box = await ui.locator('[data-testid="mesures-main-calque"]').boundingBox();
  if (!box) throw new Error("Le plan n’est pas affiché.");
  const at = { x: box.x + (x / SHEET.width) * box.width, y: box.y + (1 - y / SHEET.height) * box.height };
  return ui.browser.evaluate(({ x: px, y: py }) => {
    const hit = document.elementFromPoint(px, py);
    return hit?.closest("[data-testid='mesures-main-trait']") ? "carte" : hit?.closest("[data-testid='mesures-main-calque']") ? "plan" : "autre";
  }, at);
}

/**
 * What a press at a point of the sheet lands on, by the browser's own hit-testing: a tracé's edge, the label of a
 * surface's value, or what lies under the hand measures (named by its test id or its tag: the marks' layer, the page).
 */
async function pressedAt(ui: NativeUi, x: number, y: number) {
  const box = await ui.locator('[data-testid="mesures-main-calque"]').boundingBox();
  if (!box) throw new Error("Le plan n’est pas affiché.");
  const at = { x: box.x + (x / SHEET.width) * box.width, y: box.y + (1 - y / SHEET.height) * box.height };
  return ui.browser.evaluate(({ x: px, y: py }) => {
    const hit = document.elementFromPoint(px, py);
    if (!hit) return "rien";
    if (hit.closest("[data-testid='mesures-main-cible']")) return "bord";
    if (hit.closest("[data-testid='mesures-main-etiquette']")) return "étiquette";
    if (hit.closest("[data-testid='mesures-main-calque']")) return "calque des mesures";
    return `dessous : ${hit.getAttribute("data-testid") ?? hit.tagName.toLowerCase()}`;
  }, at);
}

/**
 * The tools of the plan (its rail at the left from 64rem, its toolbar at the bottom under it) and the buttons of the
 * windows' rail whose middle is not on top where they are drawn: cut off, scrolled away or covered.
 */
const toolsOutOfView = (ui: NativeUi) => ui.browser.evaluate(() => {
  const bars = document.querySelectorAll("[data-testid='poste-detail'] [role='toolbar']");
  return [...bars].flatMap((bar) => [...bar.querySelectorAll<HTMLElement>("button, a")]).filter((tool) => {
    const box = tool.getBoundingClientRect();
    if (!box.width) return false;
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return !(hit && tool.contains(hit));
  }).map((tool) => tool.getAttribute("aria-label") ?? tool.textContent ?? "");
});

/**
 * The parts of the « Poste » window, by test id or slot, that are not wholly in view without scrolling: off the screen,
 * cut by the window's own scroll, or covered (their middle and their foot not on top where they are drawn); and the
 * tools whose word is cut short (« Tr… »).
 */
const posteOutOfView = (ui: NativeUi) => ui.browser.evaluate(() => {
  const posteWindow = document.querySelector("[aria-label='Preuve et décisions du poste']");
  const tools = posteWindow?.querySelector("[data-testid='poste-obtenir']");
  const cut = [...(tools?.querySelectorAll<HTMLElement>("button, button *") ?? [])]
    .filter((element) => element.scrollWidth > element.clientWidth + 1).map((element) => `coupé : ${element.textContent ?? ""}`);
  const parts = { chiffre: posteWindow?.querySelector("[data-slot='key-figure']"), outils: tools };
  return [...cut, ...Object.entries(parts).filter(([, part]) => {
    if (!part) return true;
    const box = part.getBoundingClientRect();
    if (box.top < 0 || box.left < 0 || box.bottom > innerHeight || box.right > innerWidth) return true;
    return [box.y + box.height / 2, box.bottom - 2].some((y) => {
      const hit = document.elementFromPoint(box.x + box.width / 2, y);
      return !(hit && part.contains(hit));
    });
  }).map(([name]) => name)];
});

/** Every tool in view, with the « Poste sélectionné » panel (a window from 64rem) as it is and once closed or opened, then as it was. */
async function expectToolsInView(ui: NativeUi) {
  const toggle = ui.locator('[data-testid="poste-detail"]').getByRole("button", "Poste sélectionné", exact);
  for (let turn = 0; turn < 3; turn += 1) {
    await expect.poll(() => toolsOutOfView(ui)).toEqual([]);
    if (turn < 2) await toggle.click();
  }
}

/** A finger pressed at a point of the sheet and slid by (dx, dy) screen pixels: once a pen is in use, it pans the plan. */
async function panSheet(ui: NativeUi, from: { x: number; y: number }, dx: number, dy: number) {
  const box = await ui.locator('[data-testid="mesures-main-calque"]').boundingBox();
  if (!box) throw new Error("Le plan n’est pas affiché.");
  // Points of the sheet for screen pixels (y up), the sheet's scale read from its box.
  const sx = SHEET.width / box.width, sy = SHEET.height / box.height;
  const step = (part: number) => ({ x: from.x + dx * part * sx, y: from.y - dy * part * sy });
  // Past the half second after the pen lifted, a finger is a finger, not the palm.
  await ui.browser.evaluate(() => new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 600)));
  await onSheet(ui, [
    { type: "pointerdown", ...from, pointerType: "touch", pointerId: 30, buttons: 1 },
    ...[0.25, 0.5, 0.75, 1].map((part) => ({ type: "pointermove" as const, ...step(part), pointerType: "touch" as const, pointerId: 30, buttons: 1 })),
    { type: "pointerup", ...step(1), pointerType: "touch", pointerId: 30, buttons: 0 },
  ], { captured: true });
}

const exact = { exact: true } as const;
const figure = (text: string) => Number(text.replace(/\s/g, "").replace(",", "."));

describe("Mesure à la main d’un poste en longueur", () => {
  test("MAIN01 pose l’échelle, trace un parcours, suit une conduite, retient le total et le retrouve après rechargement",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 }, async ({ ui }) => {
      const { app, army, screen } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "MAIN" });
      const label = "Réseau eau froide";
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-MAIN`, labels: [label], unit: "m",
        plans: [{ name: "plan-reseau-ef.pdf", pdf: await handMeasurePlanPdf(),
          measures: { [label]: { quantity: null, page: null, outcome: "uncertain" } } }] });
      const plan = seeded.plans[0];
      const itemId = seeded.items[label];
      // The detail of the poste on its plan's reading, as the table's link opens it.
      const detailUrl = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${itemId}`
        + `&plan=${plan.fileId}&lecture=${plan.jobId}`;
      await app.open(detailUrl);
      await waitForHydration(ui.browser);
      const detail = ui.locator('[data-testid="poste-detail"]');
      const tools = detail.getByRole("toolbar", "Outils du plan", exact);
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });
      // On a desktop the tools stand in the rail at the left of the plan, « Déplacer le plan » pressed while none is armed;
      // every tool in view, the « Poste sélectionné » window open or closed.
      await expect(tools).toHaveAttribute("aria-orientation", "vertical");
      await expect(tools.getByRole("button", "Déplacer le plan", exact)).toHaveAttribute("aria-pressed", "true");
      await expectToolsInView(ui);

      // The page has no scale of its own: it is posed by hand on the printed dimension. « Mesures à la main » is a
      // window of the rail at the right.
      const windows = detail.getByRole("toolbar", "Fenêtres", exact);
      await windows.getByRole("button", "Mesures à la main", exact).click();
      const panel = detail.getByTestId("mesures-main-panneau");
      // The page's own scale is read as soon as it is shown, before any tracé: this plan has no reading, so none is found.
      await expect(panel.getByTestId("mesures-main-echelle")).toContainText("Sans échelle : Ce plan n’a pas d’échelle lue");
      await panel.getByRole("button", "Poser l’échelle", exact).click();
      await tapSheet(ui, DIMENSION.from, DIMENSION.y);
      await tapSheet(ui, DIMENSION.to, DIMENSION.y);
      // Its real length is typed on the stroke's card, where the dimension was pointed.
      const pointed = detail.getByTestId("mesures-main-trait");
      await pointed.getByLabel("Longueur réelle de la cote").fill("5");
      await pointed.getByRole("button", "Poser l’échelle", exact).click();
      await expect(panel.getByTestId("mesures-main-echelle")).toContainText(/échelle posée à la main · 1\/(49|50)/);
      const scaled = await app.screenshot("mesure-main-echelle");

      // A run traced with the pen: it presses beside each end, slides onto it and lifts there; a tap of the pen on the last
      // point ends the stroke.
      await tools.getByRole("button", "Tracer une longueur", exact).click();
      const stroke = detail.getByTestId("mesures-main-trait");
      await expect(tools.getByRole("button", "Déplacer le plan", exact)).toHaveAttribute("aria-pressed", "false");
      await penOnSheet(ui, { x: RUN.from - 30, y: RUN.y + 20 }, { x: RUN.from, y: RUN.y });
      await expect(stroke).toContainText("1 point");
      await penOnSheet(ui, { x: RUN.to + 25, y: RUN.y - 15 }, { x: RUN.to, y: RUN.y });
      await expect(stroke).toContainText(/2 points · [67],\d\d m/);
      // Take a note mid-run, then finish the same length instead of drawing it again.
      await tools.getByRole("button", "Annoter", exact).click();
      const palette = detail.getByTestId("annotations-palette");
      await palette.getByRole("button", "Texte", exact).click();
      await tapSheet(ui, 430, 550);
      await ui.getByLabel("Texte sur le plan").fill("Vérifier la descente");
      await ui.keyboard.press("Enter");
      await expect(ui.getByTestId("annotations-etat")).toContainText("Enregistré");
      await palette.getByRole("button", "Reprendre le tracé", exact).click();
      await expect(stroke).toContainText(/2 points · [67],\d\d m/);
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(0);
      await penOnSheet(ui, { x: RUN.to, y: RUN.y }, { x: RUN.to, y: RUN.y });
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(1);

      // A printed pipe followed with the mouse: a tap selects its run, a second tap on it takes it.
      await tools.getByRole("button", "Suivre un trait du plan", exact).click();
      await expect(stroke).toContainText("Touchez un trait du plan pour le sélectionner.", { timeout: 30_000 });
      await tapSheet(ui, (PIPE.from + PIPE.corner) / 2, PIPE.y);
      await expect(stroke).toContainText(/Trait sélectionné · [67],\d\d m/);
      await tapSheet(ui, (PIPE.from + PIPE.corner) / 2 + 20, PIPE.y);
      await expect(detail.getByTestId("mesures-main-avis")).toContainText(/Parcours ajouté · [67],\d\d m/);
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(2);
      const traced = await app.screenshot("mesure-main-traces");

      // The same pipe taken again, from its other leg: refused, nothing added, the total unchanged.
      const totalShown = async () => {
        const shown = await ui.browser.evaluate(() =>
          document.querySelector("[data-testid='mesures-main-panneau'] [data-slot='key-figure']")?.textContent ?? null);
        if (!shown) throw new Error("Le total du poste n’est pas affiché.");
        return shown;
      };
      const before = await totalShown();
      await tapSheet(ui, PIPE.corner, (PIPE.y + PIPE.down) / 2);
      await stroke.getByRole("button", "Prendre ce parcours", exact).click();
      await expect(detail.getByTestId("mesures-main-avis")).toContainText("Ce parcours est déjà mesuré pour ce poste.");
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(2);
      await expect(panel.getByTestId("mesures-main-trace").nth(1)).toHaveAttribute("aria-current", "true");
      expect(await totalShown()).toBe(before);

      // The total, retained through the existing entry, every value prefilled and confirmed by the member.
      const retain = panel.getByRole("button", /^Retenir \d+,\d\d m pour ce poste$/);
      await expect(retain).toBeVisible();
      const retainLabel = await ui.browser.evaluate(() => [...document.querySelectorAll("[data-testid='mesures-main-retenir'] button")]
        .map((button) => button.textContent ?? "").find((text) => text.startsWith("Retenir")) ?? "");
      const total = /Retenir (\d+,\d\d) m/.exec(retainLabel)![1];
      expect(figure(total)).toBeGreaterThan(13.5);
      expect(figure(total)).toBeLessThan(14.5);
      await retain.click();
      const dialog = screen.getByRole("dialog");
      await expect(dialog.getByLabel("Quantité", exact)).toHaveValue(total);
      await expect(dialog.getByLabel("Unité", exact)).toHaveValue("m");
      await dialog.getByRole("button", "Continuer", exact).click();
      await expect(dialog.getByLabel("Portée de la saisie")).toHaveValue(plan.fileId);
      await expect(dialog.getByLabel("Source de la quantité")).toHaveValue("documented_calculation");
      await expect(dialog.getByLabel("Note (facultative)")).toHaveValue(/^Mesuré à la main sur le plan : 2 tracés, page \d+, échelle posée à la main \(1\/(49|50)/);
      const entryDialog = await app.screenshot("mesure-main-saisie");
      await dialog.getByRole("button", "Enregistrer", exact).click();
      await expect(detail.getByTestId("poste-detail-decision")).toContainText("saisi");

      // After a reload: the tracés, the hand scale and the entry, which matches them.
      await app.open(detailUrl);
      await waitForHydration(ui.browser);
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });
      await windows.getByRole("button", "Mesures à la main", exact).click();
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(2);
      await expect(panel.getByTestId("mesures-main-echelle")).toContainText("échelle posée à la main");
      await expect(panel).toContainText("La saisie correspond aux tracés.");
      const entries = await readOwnedEntries(seeded.projectId);
      expect(entries).toEqual([expect.objectContaining({ item_id: itemId, quantity: figure(total), unit: "m", category: "documented_calculation" })]);
      expect(entries[0].note).toMatch(/^Mesuré à la main sur le plan : 2 tracés/);
      const stored = await querySql(`select jsonb_build_array(origin, kind) from public.takeoff_plan_traces
        where project_id = '${seeded.projectId}' and item_id = '${itemId}' and removed_at is null order by created_at;`);
      expect(stored.map((row) => JSON.parse(row))).toEqual([["hand", "length"], ["drawing", "length"]]);
      await recordEvidence(army, "MAIN01", { projectId: seeded.projectId, itemId, plan: plan.fileId, total, entries,
        screenshots: [scaled, traced, entryDialog] });
    });

  test("MAIN02 sur une tablette au stylet : le plan ne bouge pas, le stylet pose, la paume et le doigt ne posent rien",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 }, async ({ ui }) => {
      const { app, army } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "MAINTAB" });
      const label = "Réseau eau froide";
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-MAINTAB`, labels: [label], unit: "m",
        plans: [{ name: "plan-reseau-ef.pdf", pdf: await handMeasurePlanPdf(),
          measures: { [label]: { quantity: null, page: null, outcome: "uncertain" } } }] });
      const plan = seeded.plans[0];
      const itemId = seeded.items[label];
      const detailUrl = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${itemId}`
        + `&plan=${plan.fileId}&lecture=${plan.jobId}`;
      // An iPad held upright.
      await ui.browser.setViewport({ width: 820, height: 1180 });
      await app.open(detailUrl);
      await waitForHydration(ui.browser);
      const detail = ui.locator('[data-testid="poste-detail"]');
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });
      const portrait = await app.screenshot("tablette-portrait-poste");

      // The tool turned on from the toolbar, worded: the plan stays where it is under the hand.
      const before = await sheetPlace(ui);
      await detail.getByRole("toolbar", "Outils du plan", exact).getByRole("button", "Tracer une longueur", exact).click();
      const stroke = detail.getByTestId("mesures-main-trait");
      // The page's own scale is read before its first tracé: it has none, so the scale is asked first, and may be declined.
      await expect(stroke).toContainText("Cette page n’a pas d’échelle utilisable : posez-la d’abord sur une cote connue.");
      await stroke.getByRole("button", "Tracer sans échelle", exact).click();
      await expect(stroke).toContainText("Touchez le plan pour poser chaque point");
      expect(await sheetPlace(ui)).toBe(before);

      // The pen lays where it lifts; a palm landing wide beside it while it is down lays nothing, nor a finger after it.
      await onSheet(ui, [
        { type: "pointerdown", x: RUN.from - 30, y: RUN.y + 20, pointerType: "pen", pointerId: 7, buttons: 1 },
        { type: "pointerdown", x: RUN.from + 60, y: RUN.y - 80, pointerType: "touch", pointerId: 20, buttons: 1, width: 60 },
        { type: "pointermove", x: RUN.from, y: RUN.y, pointerType: "pen", pointerId: 7, buttons: 1 },
        { type: "pointerup", x: RUN.from + 70, y: RUN.y - 90, pointerType: "touch", pointerId: 20, buttons: 0, width: 60 },
        { type: "pointerup", x: RUN.from, y: RUN.y, pointerType: "pen", pointerId: 7, buttons: 0 },
      ]);
      await expect(stroke).toContainText("1 point");
      await onSheet(ui, [
        { type: "pointerdown", x: RUN.from + 100, y: RUN.y - 200, pointerType: "touch", pointerId: 21, buttons: 1 },
        { type: "pointerup", x: RUN.from + 100, y: RUN.y - 200, pointerType: "touch", pointerId: 21, buttons: 0 },
      ]);
      await expect(stroke).toContainText("1 point");
      await penOnSheet(ui, { x: RUN.to + 20, y: RUN.y + 20 }, { x: RUN.to, y: RUN.y });
      await expect(stroke).toContainText("2 points");
      const aiming = await app.screenshot("tablette-portrait-trace");
      expect(await sheetPlace(ui)).toBe(before);
      // A pen tap on the last point ends the stroke.
      await penOnSheet(ui, { x: RUN.to, y: RUN.y }, { x: RUN.to, y: RUN.y });
      await expect(detail.getByRole("list", /^Tracés du poste sur le plan : 1$/)).toBeAttached();
      // Every tool of the toolbar in view, the « Poste sélectionné » sheet open or folded.
      await expectToolsInView(ui);

      // Held sideways: the tools and the stroke's controls still at hand.
      await ui.browser.setViewport({ width: 1180, height: 820 });
      await expectToolsInView(ui);
      // The « Poste sélectionné » window open, its tool left: its figure and the ways to obtain the quantity are in view, unscrolled.
      await detail.getByRole("toolbar", "Outils du plan", exact).getByRole("button", "Déplacer le plan", exact).click();
      const posteToggle = detail.getByRole("button", "Poste sélectionné", exact);
      if (await posteToggle.getAttribute("aria-expanded") !== "true") await posteToggle.click();
      await expect(detail.getByRole("region", "Obtenir la quantité", exact)).toBeVisible();
      await expect.poll(() => posteOutOfView(ui)).toEqual([]);
      const posteWindow = await app.screenshot("tablette-paysage-poste");
      await detail.getByRole("toolbar", "Outils du plan", exact).getByRole("button", "Suivre un trait du plan", exact).click();
      // The scale declined on this page is not asked again.
      await expect(stroke).toContainText("Touchez un trait du plan pour le sélectionner.", { timeout: 30_000 });
      // The pen's hover shows what a tap would take.
      await onSheet(ui, [{ type: "pointermove", x: (PIPE.from + PIPE.corner) / 2, y: PIPE.y, pointerType: "pen", pointerId: 7, buttons: 0 }]);
      await penOnSheet(ui, { x: (PIPE.from + PIPE.corner) / 2, y: PIPE.y }, { x: (PIPE.from + PIPE.corner) / 2, y: PIPE.y });
      await expect(stroke).toContainText(/Trait sélectionné/);
      const landscape = await app.screenshot("tablette-paysage-selection");
      await stroke.getByRole("button", "Prendre ce parcours", exact).click();
      await expect(detail.getByTestId("mesures-main-avis")).toContainText("Parcours ajouté");
      const stored = await querySql(`select jsonb_build_array(origin, kind) from public.takeoff_plan_traces
        where project_id = '${seeded.projectId}' and item_id = '${itemId}' and removed_at is null order by created_at;`);
      expect(stored.map((row) => JSON.parse(row))).toEqual([["hand", "length"], ["drawing", "length"]]);

      // A printed line under the tool's card: the plan never moves by itself, so a finger slides it out from under the card
      // and the pen selects it there. From 64rem the card stands beside its tool's button, high in the plan: the line is
      // slid out downward, by a finger laid on the sheet below the card.
      const cardBox = await stroke.boundingBox();
      const calque = await detail.getByTestId("mesures-main-calque").boundingBox();
      if (!cardBox || !calque) throw new Error("La carte ou le plan ne sont pas affichés.");
      const dimension = { x: (DIMENSION.from + DIMENSION.to) / 2, y: DIMENSION.y };
      const dimensionOnScreen = { x: calque.x + (dimension.x / SHEET.width) * calque.width,
        y: calque.y + (1 - dimension.y / SHEET.height) * calque.height };
      const grip = { x: PIPE.corner, y: PIPE.y };
      await panSheet(ui, grip, cardBox.x + cardBox.width / 2 - dimensionOnScreen.x, cardBox.y + cardBox.height / 2 - dimensionOnScreen.y);
      expect(await onTopAt(ui, dimension.x, dimension.y)).toBe("carte");
      // The card in the upper half of the view: the line slides down from under it, held below it; else up, held above it.
      const viewHeight = await ui.browser.evaluate(() => window.innerHeight);
      const down = cardBox.y + cardBox.height / 2 < viewHeight / 2;
      const away = cardBox.height / 2 + 160;
      // The finger lands 120 points of the sheet from the line, clear of the card (a few tens of pixels from its middle to its edge).
      await panSheet(ui, { x: dimension.x, y: dimension.y + (down ? -120 : 120) }, 0, down ? away : -away);
      expect(await onTopAt(ui, dimension.x, dimension.y)).toBe("plan");
      await penOnSheet(ui, dimension, dimension);
      await expect(stroke).toContainText(/Trait sélectionné/);
      const uncovered = await app.screenshot("tablette-paysage-degage");
      await recordEvidence(army, "MAIN02", { projectId: seeded.projectId, itemId, screenshots: [portrait, aiming, posteWindow, landscape, uncovered] });
    });

  test("MAIN05 pose au stylet l’échelle du détail depuis son tracé et retient la longueur sans modifier la vue principale",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 }, async ({ ui }) => {
      const { app, army, screen } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "MAINVUE" });
      const label = "Conduite du détail";
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-MAINVUE`, labels: [label], unit: "m",
        plans: [{ name: "plan-detail.pdf", pdf: await handMeasurePlanPdf(),
          measures: { [label]: { quantity: null, page: null, outcome: "uncertain" } } }] });
      const plan = seeded.plans[0];
      // The centre reads 1/100. The printed dimension and the run sit inside the lower frame, in page coordinates.
      const reading: VectorPageRecord = {
        schema_version: 1, reading_version: 1, mode: "colours", size_pt: [SHEET.width, SHEET.height], rotate: 0,
        location: { level: null, zone: null, source: null },
        scale: { status: "zoned", denominator: null, reason: null, cartouche: null,
          format: { cartouche: null, page_mm: [210, 297], matches: true }, cotes: [], calibration: null, zones: [
            { title: "Plan d’ensemble", bounds_pt: null, denominator: 100, status: "verified", cotes: [] },
            { title: "Détail B", bounds_pt: { x0: 50, x1: 540, y0: 540, y1: 780 }, denominator: 50, status: "no_dimension", cotes: [] },
          ] },
        legend: [], detection: null, groups: [], groups_total: 0, labels: null, surfaces: [],
      };
      await querySql(`insert into public.takeoff_vector_pages(tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading, schema_version)
        select tenant_id, job_id, id, '${plan.fileId}', 'plan-detail.pdf', n, '${JSON.stringify(reading)}'::jsonb, 1
        from public.takeoff_results cross join unnest(array[2, 7]) as pages(n) where job_id = '${plan.jobId}';`);
      await ui.browser.setViewport({ width: 820, height: 1180 });
      await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${seeded.items[label]}&plan=${plan.fileId}&lecture=${plan.jobId}`);
      await waitForHydration(ui.browser);
      const detail = ui.locator('[data-testid="poste-detail"]');
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });
      const tools = detail.getByRole("toolbar", "Outils du plan", exact);
      await tools.getByRole("button", "Tracer une longueur", exact).click();
      const stroke = detail.getByTestId("mesures-main-trait");
      await expect(stroke).toContainText("Touchez le plan pour poser chaque point");
      const pen = (x: number, y: number) => penOnSheet(ui, { x, y }, { x, y });
      await pen(RUN.from, RUN.y);
      await expect(stroke).toContainText("1 point");
      await pen(RUN.to, RUN.y);
      await expect(stroke).toContainText("2 points");
      await pen(RUN.to, RUN.y);
      await expect(detail.getByRole("list", /^Tracés du poste sur le plan : 1$/)).toBeAttached();
      await stroke.getByRole("button", "Quitter l’outil", exact).click();
      const panel = detail.getByTestId("mesures-main-panneau");
      const traceScale = panel.getByRole("button", "Poser l’échelle du tracé 1 dans « Détail B »", exact);
      const quickScale = stroke.getByRole("button", "Poser l’échelle dans « Détail B »", exact);
      const panelScale = panel.getByRole("button", "Poser l’échelle de « Détail B »", exact);
      const screenshots: string[] = [];
      for (const viewport of [{ width: 820, height: 1180 }, { width: 1180, height: 820 }]) {
        await ui.browser.setViewport(viewport);
        const toggle = detail.getByRole("toolbar", viewport.width < 1024 ? "Outils du plan" : "Fenêtres", exact)
          .getByRole("button", "Mesures à la main", exact);
        if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click();
        await expect(panel.getByTestId("mesures-main-echelle")).toContainText("Plan d’ensemble");
        await expect(panel).toContainText("« Détail B » est sans échelle.");
        await expect(traceScale).toBeAttached();
        // With two panes stacked in landscape the table can scroll. Both the stroke and the top of the panel
        // must still offer a full, uncovered 44 px target without scrolling or reopening anything.
        for (const entry of viewport.width === 820 ? [panelScale, quickScale, traceScale] : [panelScale, quickScale]) {
          await expect(entry).toBeVisible();
          await expect.poll(async () => {
            const box = await entry.boundingBox();
            if (!box || box.width < 44 || box.height < 44) return false;
            return ui.browser.evaluate(({ x, y, width, height }) => {
              const center = document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button");
              return Boolean(center?.textContent?.includes("Poser l’échelle") && [-21, 21].every(dy => [-21, 21].every(dx =>
                document.elementFromPoint(x + width / 2 + dx, y + height / 2 + dy)?.closest("button") === center)));
            }, box);
          }).toBe(true);
        }
        screenshots.push(await app.screenshot(`detail-echelle-${viewport.width}`));
      }
      await quickScale.click();
      await expect(stroke).toContainText("Détail B");
      await pen(DIMENSION.from, DIMENSION.y);
      await pen(DIMENSION.to, DIMENSION.y);
      await stroke.getByLabel("Longueur réelle de la cote").fill("5");
      await stroke.getByRole("button", "Poser l’échelle", exact).click();
      await expect(panel).toContainText("Échelle posée dans « Détail B »");
      await expect(panel.getByTestId("mesures-main-echelle")).toContainText("1/100");
      await panel.getByRole("button", /^Retenir [67],\d\d m pour ce poste$/).click();
      const dialog = screen.getByRole("dialog");
      await dialog.getByRole("button", "Continuer", exact).click();
      await dialog.getByRole("button", "Enregistrer", exact).click();
      await expect(detail.getByTestId("poste-detail-decision")).toContainText("saisi");
      const entries = await readOwnedEntries(seeded.projectId);
      expect(entries).toHaveLength(1);
      expect(entries[0].quantity).toBeCloseTo(7, 1);
      await recordEvidence(army, "MAIN05", { projectId: seeded.projectId, entries, screenshots });
    });

});

describe("Mesure à la main d’un poste en surface", () => {
  test("MAIN03 trace le contour d’une pièce sur un poste en m², lit sa surface, la retient et la retrouve après rechargement",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 }, async ({ ui }) => {
      const { app, army, screen } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "MAINSURF" });
      const label = "Sol souple";
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-MAINSURF`, labels: [label], unit: "m2",
        plans: [{ name: "plan-sol.pdf", pdf: await surfacePlanPdf(),
          measures: { [label]: { quantity: null, page: null, outcome: "uncertain" } } }] });
      const plan = seeded.plans[0];
      const itemId = seeded.items[label];
      const detailUrl = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${itemId}`
        + `&plan=${plan.fileId}&lecture=${plan.jobId}`;
      await app.open(detailUrl);
      await waitForHydration(ui.browser);
      const detail = ui.locator('[data-testid="poste-detail"]');
      const tools = detail.getByRole("toolbar", "Outils du plan", exact);
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });

      // A poste in m² has one gesture, in the rail and in « Obtenir la quantité » of its window: no printed run is a surface.
      await expect(tools.getByRole("button", "Tracer une surface", exact)).toBeVisible();
      await expect(tools.getByRole("button", "Suivre un trait du plan", exact)).toHaveCount(0);
      await expect(tools.getByRole("button", "Tracer une longueur", exact)).toHaveCount(0);
      const way = detail.getByTestId("poste-detail-evidence-panel").getByRole("region", "Obtenir la quantité", exact);
      await expect(way.getByRole("button", "Tracer une surface", exact)).toBeVisible();
      await expect(way).not.toContainText("Suivre un trait");
      await expectToolsInView(ui);

      // The page has no scale of its own: it is posed by hand on the printed dimension.
      const windows = detail.getByRole("toolbar", "Fenêtres", exact);
      await windows.getByRole("button", "Mesures à la main", exact).click();
      const panel = detail.getByTestId("mesures-main-panneau");
      await panel.getByRole("button", "Poser l’échelle", exact).click();
      await tapSheet(ui, DIMENSION.from, DIMENSION.y);
      await tapSheet(ui, DIMENSION.to, DIMENSION.y);
      // Its real length is typed on the stroke's card, where the dimension was pointed.
      const pointed = detail.getByTestId("mesures-main-trait");
      await pointed.getByLabel("Longueur réelle de la cote").fill("5");
      await pointed.getByRole("button", "Poser l’échelle", exact).click();
      await expect(panel.getByTestId("mesures-main-echelle")).toContainText(/échelle posée à la main · 1\/(49|50)/);

      // The room's outline, a corner per tap; its area follows from the third; a tap on the first corner closes it.
      const trace = tools.getByRole("button", "Tracer une surface", exact);
      await trace.click();
      const stroke = detail.getByTestId("mesures-main-trait");
      await expect(stroke).toContainText("Touchez le plan pour poser chaque point du contour");

      // An outline that crosses itself, corner to opposite corner: refused before anything is sent, the stroke kept.
      await tapSheet(ui, ROOM.x0, ROOM.y0);
      await tapSheet(ui, ROOM.x1, ROOM.y1);
      await tapSheet(ui, ROOM.x1, ROOM.y0);
      await tapSheet(ui, ROOM.x0, ROOM.y1);
      await expect(stroke).toContainText("4 points");
      await stroke.getByRole("button", "Terminer", exact).click();
      await expect(detail.getByTestId("mesures-main-avis")).toContainText("Le contour de cette surface se croise : redessinez-le sans le recouper.");
      await expect(stroke).toContainText("4 points");
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(0);
      const crossed = await app.screenshot("mesure-main-surface-croisee");
      await stroke.getByRole("button", "Annuler le tracé", exact).click();
      await expect(stroke).toContainText("Touchez le plan pour poser chaque point du contour");

      await tapSheet(ui, ROOM.x0, ROOM.y0);
      await tapSheet(ui, ROOM.x1, ROOM.y0);
      await expect(stroke).toContainText("2 points");
      await expect(stroke.getByRole("button", "Terminer", exact)).toBeDisabled();
      await tapSheet(ui, ROOM.x1, ROOM.y1);
      await expect(stroke).toContainText(/3 points · [56],\d\d m²/);
      await tapSheet(ui, ROOM.x0, ROOM.y1);
      await expect(stroke).toContainText(/4 points · 1[12],\d\d m²/);
      const outlined = await app.screenshot("mesure-main-surface-contour");
      await tapSheet(ui, ROOM.x0, ROOM.y0);
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(1);
      await expect(panel.getByTestId("mesures-main-trace")).toContainText(/1[12],\d\d m²/);

      // The tool left, the inside of the room is the plan's: a press there lands on what a press on bare paper lands
      // on (the marks' layer, where a mark laid in the room takes its own), never on the surface; it chooses nothing.
      await trace.click();
      await expect(trace).toHaveAttribute("aria-pressed", "false");
      const chosen = detail.getByTestId("mesures-main-trace-choisi");
      const inside = { x: ROOM.x0 + 50, y: ROOM.y0 + 40 };
      const bare = await pressedAt(ui, ROOM.x1 + 80, ROOM.y1 + 60);
      expect(bare).toMatch(/^dessous : /);
      expect(await pressedAt(ui, inside.x, inside.y)).toBe(bare);
      await tapSheet(ui, inside.x, inside.y);
      await expect(chosen).toHaveCount(0);
      // The plan drags from inside the room as from anywhere else, and the drag chooses nothing.
      const placed = await sheetPlace(ui);
      const calque = (await ui.locator('[data-testid="mesures-main-calque"]').boundingBox())!;
      const grip = { x: calque.x + (inside.x / SHEET.width) * calque.width, y: calque.y + (1 - inside.y / SHEET.height) * calque.height };
      await ui.mouse.move(grip.x, grip.y);
      await ui.mouse.down();
      await ui.mouse.move(grip.x + 20, grip.y + 12);
      await ui.mouse.move(grip.x + 40, grip.y + 24);
      await ui.mouse.up();
      expect(await sheetPlace(ui)).not.toBe(placed);
      await expect(chosen).toHaveCount(0);

      // In explicit selection mode the same interior selects the room. A tap outside clears it.
      const select = tools.getByRole("button", "Sélectionner", exact);
      await select.click();
      await expect(select).toHaveAttribute("aria-pressed", "true");
      await tapSheet(ui, inside.x, inside.y);
      await expect(chosen).toContainText(/1[12],\d\d m²/);
      await tapSheet(ui, ROOM.x1 + 80, ROOM.y1 + 60);
      await expect(chosen).toHaveCount(0);
      await select.click();
      await expect(select).toHaveAttribute("aria-pressed", "false");
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(1);

      // A tap on the room's edge chooses its surface: its value and « Retirer » at hand.
      const onEdge = { x: ROOM.x0, y: (ROOM.y0 + ROOM.y1) / 2 + 25 };
      expect(await pressedAt(ui, onEdge.x, onEdge.y)).toBe("bord");
      await tapSheet(ui, onEdge.x, onEdge.y);
      await expect(chosen).toContainText(/1[12],\d\d m²/);
      await expect(chosen.getByRole("button", "Retirer", exact)).toBeVisible();
      const traced = await app.screenshot("mesure-main-surface-choisie");
      await chosen.getByRole("button", "Fermer", exact).click();
      await expect(chosen).toHaveCount(0);
      // So does a tap on the label of its value, at the room's centre.
      const centre = { x: (ROOM.x0 + ROOM.x1) / 2, y: (ROOM.y0 + ROOM.y1) / 2 };
      expect(await pressedAt(ui, centre.x, centre.y)).toBe("étiquette");
      await tapSheet(ui, centre.x, centre.y);
      await expect(chosen).toContainText(/1[12],\d\d m²/);
      await chosen.getByRole("button", "Fermer", exact).click();

      // The area, retained through the existing entry, every value prefilled and confirmed by the member.
      const retain = panel.getByRole("button", /^Retenir \d+,\d\d m2 pour ce poste$/);
      await expect(retain).toBeVisible();
      const retainLabel = await ui.browser.evaluate(() => [...document.querySelectorAll("[data-testid='mesures-main-retenir'] button")]
        .map((button) => button.textContent ?? "").find((text) => text.startsWith("Retenir")) ?? "");
      const total = /Retenir (\d+,\d\d) m2/.exec(retainLabel)![1];
      expect(figure(total)).toBeGreaterThan(11.5);
      expect(figure(total)).toBeLessThan(12.5);
      await retain.click();
      const dialog = screen.getByRole("dialog");
      await expect(dialog.getByLabel("Quantité", exact)).toHaveValue(total);
      await expect(dialog.getByLabel("Unité", exact)).toHaveValue("m2");
      await dialog.getByRole("button", "Continuer", exact).click();
      await expect(dialog.getByLabel("Portée de la saisie")).toHaveValue(plan.fileId);
      await expect(dialog.getByLabel("Source de la quantité")).toHaveValue("documented_calculation");
      await expect(dialog.getByLabel("Note (facultative)")).toHaveValue(/^Mesuré à la main sur le plan : 1 tracé, page \d+, échelle posée à la main \(1\/(49|50)/);
      const entryDialog = await app.screenshot("mesure-main-surface-saisie");
      await dialog.getByRole("button", "Enregistrer", exact).click();
      await expect(detail.getByTestId("poste-detail-decision")).toContainText("saisi");

      // After a reload: the surface, the hand scale and the entry, which matches the total.
      await app.open(detailUrl);
      await waitForHydration(ui.browser);
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });
      await windows.getByRole("button", "Mesures à la main", exact).click();
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(1);
      await expect(panel).toContainText("La saisie correspond aux tracés.");
      const entries = await readOwnedEntries(seeded.projectId);
      expect(entries).toEqual([expect.objectContaining({ item_id: itemId, quantity: figure(total), unit: "m2", category: "documented_calculation" })]);
      expect(entries[0].note).toMatch(/^Mesuré à la main sur le plan : 1 tracé/);
      const stored = await querySql(`select jsonb_build_array(origin, kind) from public.takeoff_plan_traces
        where project_id = '${seeded.projectId}' and item_id = '${itemId}' and removed_at is null order by created_at;`);
      expect(stored.map((row) => JSON.parse(row))).toEqual([["hand", "surface"]]);
      await recordEvidence(army, "MAIN03", { projectId: seeded.projectId, itemId, plan: plan.fileId, total, entries,
        screenshots: [crossed, outlined, traced, entryDialog] });
    });

  test("MAIN04 remplit une pièce fermée d’un clic sur un poste en m², voit avant d’enregistrer une zone qui fuit par une porte",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 }, async ({ ui }) => {
      const { app, army } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "MAINFILL" });
      const label = "Sol souple";
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-MAINFILL`, labels: [label], unit: "m2",
        plans: [{ name: "plan-logement.pdf", pdf: await fillPlanPdf(),
          measures: { [label]: { quantity: null, page: null, outcome: "uncertain" } } }] });
      const plan = seeded.plans[0];
      const itemId = seeded.items[label];
      const detailUrl = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${itemId}`
        + `&plan=${plan.fileId}&lecture=${plan.jobId}`;
      await app.open(detailUrl);
      await waitForHydration(ui.browser);
      const detail = ui.locator('[data-testid="poste-detail"]');
      const tools = detail.getByRole("toolbar", "Outils du plan", exact);
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });

      // A poste in m² fills a zone beside tracing it, in the rail and in « Obtenir la quantité » of its window.
      const fill = tools.getByRole("button", "Remplir une zone", exact);
      await expect(fill).toBeVisible();
      const way = detail.getByTestId("poste-detail-evidence-panel").getByRole("region", "Obtenir la quantité", exact);
      await expect(way.getByRole("button", "Remplir une zone", exact)).toBeVisible();
      await expectToolsInView(ui);

      // The page has no scale of its own: it is posed by hand on the printed dimension.
      const windows = detail.getByRole("toolbar", "Fenêtres", exact);
      await windows.getByRole("button", "Mesures à la main", exact).click();
      const panel = detail.getByTestId("mesures-main-panneau");
      await panel.getByRole("button", "Poser l’échelle", exact).click();
      await tapSheet(ui, DIMENSION.from, DIMENSION.y);
      await tapSheet(ui, DIMENSION.to, DIMENSION.y);
      // Its real length is typed on the stroke's card, where the dimension was pointed.
      const pointed = detail.getByTestId("mesures-main-trait");
      await pointed.getByLabel("Longueur réelle de la cote").fill("5");
      await pointed.getByRole("button", "Poser l’échelle", exact).click();
      await expect(panel.getByTestId("mesures-main-echelle")).toContainText(/échelle posée à la main · 1\/(49|50)/);

      await fill.click();
      const stroke = detail.getByTestId("mesures-main-trait");
      await expect(stroke).toContainText("Touchez l’intérieur d’une pièce fermée", { timeout: 30_000 });
      const zone = detail.getByTestId("mesures-main-zone");
      const storedTraces = async () => (await querySql(`select jsonb_build_array(origin, kind) from public.takeoff_plan_traces
        where project_id = '${seeded.projectId}' and item_id = '${itemId}' and removed_at is null order by created_at;`)).map((row) => JSON.parse(row));

      // A click in the living room: its door opens on the store room, and the zone shown takes both, 10 m², not saved.
      await tapSheet(ui, (OPEN.x0 + OPEN.wall) / 2, (OPEN.y0 + OPEN.y1) / 2);
      await expect(zone).toBeVisible();
      await expect(stroke).toContainText(/Zone détectée · (9|10),\d\d m²/);
      await expect(stroke).toContainText("une porte ouverte ou un mur manquant fait déborder la zone");
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(0);
      expect(await storedTraces()).toEqual([]);
      const leaked = await app.screenshot("mesure-main-zone-fuite");
      await stroke.getByRole("button", "Annuler", exact).click();
      await expect(zone).toHaveCount(0);

      // Bare paper: no zone closes round it; the sentence says so, and the outline traced by hand is offered.
      await tapSheet(ui, 480, 330);
      const notice = detail.getByTestId("mesures-main-avis");
      await expect(notice).toContainText("Aucune zone fermée trouvée autour de ce point");
      await expect(notice.getByRole("button", "Tracer une surface", exact)).toBeVisible();
      await expect(zone).toHaveCount(0);

      // A click in the closed room: its four walls, 12 m², saved by « Enregistrer la zone » as a surface of the drawing.
      await tapSheet(ui, (ROOM.x0 + ROOM.x1) / 2, (ROOM.y0 + ROOM.y1) / 2);
      await expect(stroke).toContainText(/Zone détectée · 1[12],\d\d m²/);
      const found = await app.screenshot("mesure-main-zone-trouvee");
      // Shown, still not saved: only « Enregistrer la zone » writes it.
      expect(await storedTraces()).toEqual([]);
      await stroke.getByRole("button", "Enregistrer la zone", exact).click();
      await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(1);
      await expect(panel.getByTestId("mesures-main-trace")).toContainText(/1[12],\d\d m²/);
      await expect(zone).toHaveCount(0);
      expect(await storedTraces()).toEqual([["drawing", "surface"]]);
      // Stored on the page shown, as the room's four walls: from its top left corner, clockwise, within half a point.
      const shownPage = Number((await panel.textContent())?.match(/Tracés du poste, page (\d+)/)?.[1]);
      const [stored] = (await querySql(`select jsonb_build_object('page', p.page, 'points', t.points) from public.takeoff_plan_traces t
        join public.takeoff_count_pages p on p.id = t.page_id
        where t.project_id = '${seeded.projectId}' and t.item_id = '${itemId}' and t.removed_at is null;`))
        .map((row) => JSON.parse(row) as { page: number; points: Array<{ x: number; y: number }> });
      expect(stored?.page).toBe(shownPage);
      const corner = (x: number, y: number) => ({ x: x / SHEET.width, y: 1 - y / SHEET.height });
      const walls = [corner(ROOM.x0, ROOM.y1), corner(ROOM.x1, ROOM.y1), corner(ROOM.x1, ROOM.y0), corner(ROOM.x0, ROOM.y0)];
      expect(stored?.points).toHaveLength(4);
      stored!.points.forEach((point, index) => {
        expect(Math.abs(point.x - walls[index]!.x) * SHEET.width).toBeLessThan(0.5);
        expect(Math.abs(point.y - walls[index]!.y) * SHEET.height).toBeLessThan(0.5);
      });

      // The same room clicked again is the zone the poste already has: said, and not saved twice.
      await tapSheet(ui, ROOM.x0 + 40, ROOM.y0 + 30);
      await expect(stroke).toContainText("Cette zone est déjà mesurée pour ce poste.");
      await expect(stroke.getByRole("button", "Enregistrer la zone", exact)).toBeDisabled();
      const saved = await app.screenshot("mesure-main-zone-enregistree");
      expect(await storedTraces()).toEqual([["drawing", "surface"]]);
      await recordEvidence(army, "MAIN04", { projectId: seeded.projectId, itemId, plan: plan.fileId, screenshots: [leaked, found, saved] });
    });
});

describe("Annotations personnelles du plan", () => {
  test("MAIN06 retrouve l’écriture au stylet et au clavier après rechargement sans créer de quantité",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000 }, async ({ ui }) => {
      const { app, army } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "ANNOT" });
      const label = "Zone technique";
      const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-ANNOT`, labels: [label], unit: "m",
        plans: [{ name: "schema-fictif.pdf", pdf: await handMeasurePlanPdf(),
          measures: { [label]: { quantity: null, page: null, outcome: "uncertain" } } }] });
      const plan = seeded.plans[0];
      const url = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${seeded.items[label]}`
        + `&plan=${plan.fileId}&lecture=${plan.jobId}`;
      await ui.browser.setViewport({ width: 1500, height: 960 });
      await app.open(url);
      await waitForHydration(ui.browser);
      const detail = ui.getByTestId("poste-detail");
      const layer = ui.getByTestId("annotations-feuille");
      const palette = ui.getByTestId("annotations-palette");
      const control = (name: string) => palette.getByRole("button", name, exact);
      const toggle = detail.getByRole("button", "Annoter", exact);
      const marks = ui.locator("[data-annotation]");
      await expect(detail.getByTestId("mesures-main-calque")).toBeVisible({ timeout: 60_000 });
      await toggle.click();
      await expect(layer).toHaveAttribute("data-tool", "ink");
      const before = await sheetPlace(ui);
      // One continuous handwritten loop around the elbow, in PDF points.
      const loop = [[313, 641], [299, 636], [294, 626], [295, 615], [303, 606], [322, 601],
        [342, 603], [354, 611], [358, 624], [352, 635], [340, 641], [322, 643], [309, 639]];
      await onSheet(ui, loop.map(([x, y], i) => ({
        type: !i ? "pointerdown" : i === loop.length - 1 ? "pointerup" : "pointermove",
        x, y, pointerType: "pen", pointerId: 7, buttons: i === loop.length - 1 ? 0 : 1,
      })), { captured: true });
      await expect(marks).toHaveCount(1);
      expect(await sheetPlace(ui)).toBe(before);
      await control("Texte").click();
      await control("Bleu").click();
      await tapSheet(ui, 437, 524);
      const input = ui.getByLabel("Texte sur le plan");
      await input.fill("DN54 à confirmer");
      await ui.keyboard.press("Enter");
      await expect(marks).toHaveCount(2);
      await control("Dupliquer").click();
      await expect(marks).toHaveCount(3);
      await control("Annuler l’annotation").click();
      await expect(marks).toHaveCount(2);
      await control("Rétablir l’annotation").click();
      await expect(marks).toHaveCount(3);
      await control("Supprimer l’annotation").click();
      await control("Flèche").click();
      await penOnSheet(ui, { x: 419, y: 544 }, { x: 353, y: 599 });
      await control("Encadré").click();
      await penOnSheet(ui, { x: 218, y: 279 }, { x: 268, y: 240 });
      await control("Surligneur").click();
      await penOnSheet(ui, { x: 280, y: 250 }, { x: 380, y: 250 });
      await expect(marks).toHaveCount(5);
      await control("Gomme").click();
      await tapSheet(ui, 330, 250);
      await expect(marks).toHaveCount(4);
      await control("Calques personnels").click();
      await control("Tout masquer").click();
      await expect(marks).toHaveCount(0);
      await control("Tout afficher").click();
      await expect(marks).toHaveCount(4);
      await control("Calques personnels").click();
      await control("Note").click();
      await control("Vert").click();
      await tapSheet(ui, 292, 261);
      await ui.getByLabel("Contenu de la note").fill("Échelle vérifiée sur la cote de 5 m ?");
      await ui.keyboard.press("Enter");
      await expect(marks).toHaveCount(5);
      await expect(palette).toContainText("Échelle vérifiée");
      await expect(ui.getByTestId("annotations-etat")).toContainText("Enregistré");
      const desktop = await app.screenshot("annotations-personnelles");
      await ui.browser.setViewport({ width: 820, height: 1180 });
      await app.open(url);
      await waitForHydration(ui.browser);

      await expect(marks).toHaveCount(5, { timeout: 60_000 });
      await expect(layer).toContainText("DN54 à confirmer");
      await tapSheet(ui, 292, 261);
      await expect(ui.getByText("Échelle vérifiée sur la cote de 5 m ?", exact)).toBeVisible();
      await ui.keyboard.press("Escape");
      await toggle.click();
      await expect(control("Texte")).toBeVisible();
      await penOnSheet(ui, { x: 292, y: 261 }, { x: 292, y: 261 });
      await expect(palette).toContainText("Échelle vérifiée sur la cote de 5 m ?");
      await expect(marks).toHaveCount(5);
      const tablet = await app.screenshot("annotations-portrait");
      await control("Sélection d’annotations").click();
      await tapSheet(ui, 292, 261);
      await expect(palette).toContainText("Échelle vérifiée sur la cote de 5 m ?");
      await control("Texte").click();
      await tapSheet(ui, 30, 520);
      await input.fill("NE PAS compter les vannes existantes");
      await ui.keyboard.press("Enter");
      await control("Pivoter de 15°").click();
      await expect(ui.getByTestId("annotations-etat")).toContainText("Enregistré");
      await app.open(url);
      await waitForHydration(ui.browser);
      await expect(marks).toHaveCount(6, { timeout: 60_000 });
      const edge = await ui.getByText("NE PAS compter les vannes existantes", exact).boundingBox();
      const paper = await layer.boundingBox();
      if (!edge || !paper) throw new Error("Consigne ou feuille absente");
      expect(edge.x).toBeGreaterThanOrEqual(paper.x);
      expect(edge.x + edge.width).toBeLessThanOrEqual(paper.x + paper.width);
      const rotated = await app.screenshot("annotations-texte-en-bordure");
      expect(await readOwnedEntries(seeded.projectId)).toEqual([]);
      await recordEvidence(army, "MAIN06", { projectId: seeded.projectId, screenshots: [desktop, tablet, rotated] });
    });
});
