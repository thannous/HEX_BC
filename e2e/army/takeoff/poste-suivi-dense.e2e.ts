import { PDFDocument, lineTo, moveTo, rgb, setLineWidth, setStrokingColor, stroke } from "pdf-lib";
import { recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readOwnedEntries } from "./item-table-support";
import { describe, expect, nativeTest as test, type NativeUi } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";

const width = 1440, height = 1100, metre = 72 * 20 / 25.4;
const exact = { exact: true };
const size = { width, height };

async function sheets(ui: NativeUi) {
  const pdf = await PDFDocument.create();
  pdf.setCreationDate(new Date(0));
  pdf.setModificationDate(new Date(0));
  const page = pdf.addPage([width, height]);
  // The mains are in 2 pt pieces and the risers join them at 418 junctions.
  page.pushOperators(setStrokingColor(rgb(0, 0.3, 0.7)), setLineWidth(1.4));
  for (let y = 130; y <= 870; y += 20) {
    for (let x = 160; x < 1260; x += 2) page.pushOperators(moveTo(x, height - y), lineTo(x + 2, height - y));
    page.pushOperators(stroke());
  }
  for (let x = 160; x <= 1260; x += 110) {
    for (let y = 130; y < 870; y += 20) page.pushOperators(moveTo(x, height - y), lineTo(x, height - y - 20));
    page.pushOperators(stroke());
  }
  page.pushOperators(setStrokingColor(rgb(0.7, 0.7, 0.7)), setLineWidth(0.15));
  for (let i = 0; i < 24000; i++) {
    const x = 190 + i % 200 * 5, y = 155 + Math.floor(i / 200) * 5;
    page.pushOperators(moveTo(x, height - y), lineTo(x + 2, height - y - 2));
    if (i % 200 === 199) page.pushOperators(stroke());
  }
  page.drawLine({ start: { x: 400, y: 150 }, end: { x: 400 + 5 * metre, y: 150 }, thickness: 1 });
  page.drawText("5 m", { x: 510, y: 156, size: 12 });
  const image = await ui.browser.evaluate(({ width, height, metre }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(2, 2);
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "black";
    ctx.fillText("5 m", 510, 940);
    ctx.fillRect(400, 949, 5 * metre, 2);
    ctx.fillRect(400, 499, 7 * metre, 2);
    return canvas.toDataURL("image/png").split(",")[1];
  }, { width, height, metre });
  const scan = await pdf.embedPng(Buffer.from(image, "base64"));
  for (let i = 2; i <= 9; i++) pdf.addPage([width, height]).drawImage(scan, { x: 0, y: 0, width, height });
  return Buffer.from(await pdf.save());
}

async function press(ui: NativeUi, x: number, y: number) {
  const box = await ui.locator('[data-testid="mesures-main-surface"]').boundingBox();
  if (!box) throw new Error("Outil absent");
  await ui.mouse.move(box.x + x * box.width / width, box.y + y * box.height / height);
  await ui.mouse.down();
  await ui.mouse.up();
}

describe("Métré sur deux feuilles", () => {
  test("SUIVI01 suit un réseau dense, trace sur un scan et vérifie le total enregistré", {
    session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SUIVI" });
    await app.open("/dashboard/affaires");
    const label = "Eau froide";
    const seeded = await seedItemSendAffaire(owner, { name: army.runPrefix + "-SUIVI", labels: [label], unit: "m",
      plans: [{ name: "reseau-ef.pdf", pdf: await sheets(ui), measures: { [label]: { quantity: null, page: null, outcome: "uncertain" } } }] });
    const [plan] = seeded.plans;
    const item = seeded.items[label];
    const url = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${item}&plan=${plan.fileId}&lecture=${plan.jobId}&page=1`;
    await browser.setViewport({ width: 1920, height: 1280 });
    await browser.addInitScript(() => {
      const tasks: number[] = [];
      const workers: string[] = [];
      const counts: Record<string, number> = {};
      Object.assign(window, { samples: { tasks, workers, counts } });
      window.Worker = new Proxy(window.Worker, { construct(target, args) {
        const worker = Reflect.construct(target, args) as Worker;
        const name = args[1]?.name ?? String(args[0]).split("/").pop()?.split("?")[0];
        workers.push(name);
        worker.addEventListener("message", e => {
          const key = e.data?.type ?? e.data?.action ?? "answer";
          counts[key] = (counts[key] ?? 0) + 1;
        });
        return worker;
      } });
      new PerformanceObserver(list => { for (const e of list.getEntries()) tasks.push(e.duration); }).observe({ type: "longtask" });
    });
    await app.open(url);
    await waitForHydration(browser);
    const detail = ui.locator('[data-testid="poste-detail"]');
    const tools = detail.getByRole("toolbar", "Outils du plan", exact);
    const windowButton = detail.getByRole("toolbar", "Fenêtres", exact).getByRole("button", "Mesures à la main", exact);
    const panel = detail.getByTestId("mesures-main-panneau");
    const layer = detail.getByTestId("mesures-main-calque");
    const card = detail.getByTestId("mesures-main-trait");
    const follow = tools.getByRole("button", "Suivre un trait du plan", exact);
    const measure = tools.getByRole("button", "Tracer une longueur", exact);
    // Capture the first animation frame at which the requested result has reached the DOM.
    const timings: Record<string, number[]> = {};
    const begin = async (fragment: string) => browser.evaluate(fragment => {
      const t = performance.now();
      const last = { at: t };
      const mark = () => { last.at = performance.now(); };
      window.addEventListener("pointerup", mark, true);
      const observer = new MutationObserver(() => {
        if (!Array.from(document.querySelectorAll('[data-testid="mesures-main-trait"]')).some(node => node.textContent?.includes(fragment))) return;
        observer.disconnect();
        window.removeEventListener("pointerup", mark, true);
        const start = last.at;
        requestAnimationFrame(() => { Reflect.set(window, "elapsed", performance.now() - start); });
      });
      Reflect.set(window, "elapsed", null);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      return true;
    }, fragment);
    const end = async (key: string) => {
      const elapsed = await browser.evaluate(() => new Promise<number>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(Reflect.get(window, "elapsed"))))));
      expect(elapsed).toBeGreaterThan(0);
      (timings[key] ??= []).push(elapsed);
    };
    const check = async (scan: boolean) => {
      await expect(layer).toBeVisible({ timeout: 60_000 });
      await begin(scan ? "aucun trait dessiné" : "Touchez un trait");
      if (await follow.getAttribute("aria-pressed") !== "true") await follow.click();
      await expect(card).toContainText(scan ? "aucun trait dessiné" : "Touchez un trait", { timeout: 30_000 });
      await end(scan ? "scan" : "vector");
    };
    const scale = async () => {
      await expect(panel.getByTestId("mesures-main-echelle")).toContainText("Sans échelle");
      await panel.getByRole("button", "Poser l’échelle", exact).click();
      await press(ui, 400, 950);
      await press(ui, 400 + 5 * metre, 950);
      await card.getByLabel("Longueur réelle de la cote").fill("5");
      await card.getByRole("button", "Poser l’échelle", exact).click();
      await expect(panel.getByTestId("mesures-main-echelle")).toContainText(/échelle posée à la main · 1\/(49|50)/);
    };
    const turn = async (scan: boolean) => {
      if (await follow.getAttribute("aria-pressed") === "true") await follow.click();
      await detail.getByRole("button", scan ? "Page suivante" : "Page précédente", exact).click();
      await expect(detail.getByLabel("Page affichée")).toHaveValue(scan ? "2" : "1");
      await expect(layer).toBeVisible({ timeout: 30_000 });
    };
    await expect(layer).toBeVisible({ timeout: 60_000 });
    await windowButton.click();
    await scale();
    await check(false);
    await browser.evaluate(() => { (window as unknown as { samples: { tasks: number[] } }).samples.tasks.length = 0; return true; });
    const hover = await browser.evaluate(async ({ width, height }) => {
      const surface = document.querySelector('[data-testid="mesures-main-surface"]')!;
      const box = surface.getBoundingClientRect();
      const elapsed: number[] = [];
      for (let y = 170; y <= 730; y += 20) {
        const start = performance.now();
        const ready = new Promise<void>(resolve => {
          const observer = new MutationObserver(() => {
            const line = document.querySelector<SVGPolylineElement>("[data-plan-traces] svg:nth-of-type(2) polyline");
            if (!line || Math.abs(line.points[0].y / box.height * height - y) > 1) return;
            observer.disconnect();
            requestAnimationFrame(() => resolve());
          });
          observer.observe(surface.parentElement!, { subtree: true, childList: true, attributes: true });
        });
        surface.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", buttons: 0,
          clientX: box.x + 185 * box.width / width, clientY: box.y + y * box.height / height }));
        await ready;
        elapsed.push(performance.now() - start);
      }
      return elapsed;
    }, size);
    for (let pass = 0; pass < 8; pass++) {
      if (pass) await card.getByRole("button", "Revenir au trait", exact).click();
      else await press(ui, 160, 130);
      await expect(card).toContainText("Trait sélectionné");
      await begin("Chemin entre les deux points");
      await press(ui, 1260, 870);
      await expect(card).toContainText("Chemin entre les deux points", { timeout: 15_000 });
      await expect(card).toContainText(/32,4[56] m/);
      await end("path");
    }
    const vector = await app.screenshot("chemin-dense");
    const during = JSON.parse(await browser.evaluate(() => JSON.stringify(Reflect.get(window, "samples"))));
    // A silently blocked worker or eight recomputations of the same path must fail this journey.
    expect(during.workers).toContain("mergeone-suivi");
    expect(during.counts.preview).toBeGreaterThanOrEqual(hover.length);
    expect(during.counts.path).toBe(1);
    await card.getByRole("button", "Prendre ce chemin", exact).click();
    await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(1);
    await turn(true);
    await scale();
    await check(true);
    await expect(detail.getByTestId("mesures-main-selection")).toHaveCount(0);
    const raster = await app.screenshot("scan-sans-vecteur");
    await measure.click();
    await press(ui, 400, 500);
    await expect(card).toContainText("1 point");
    await press(ui, 400 + 7 * metre, 500);
    await card.getByRole("button", "Terminer", exact).click();
    await expect(panel.getByTestId("mesures-main-trace")).toHaveCount(1);
    await expect(panel.getByTestId("mesures-main-trace")).toContainText("7,00 m");
    for (let i = 0; i < 7; i++) {
      await turn(false);
      await check(false);
      await turn(true);
      await check(true);
    }
    const retain = panel.getByRole("button", /^Retenir 39,4[56] m pour ce poste$/);
    await retain.click();
    const dialog = screen.getByRole("dialog");
    const total = await dialog.getByLabel("Quantité", exact).inputValue();
    await dialog.getByRole("button", "Continuer", exact).click();
    await dialog.getByRole("button", "Enregistrer", exact).click();
    await expect(detail.getByTestId("poste-detail-decision")).toContainText("saisi");
    const all = await browser.evaluate(() => JSON.stringify(Reflect.get(window, "samples")));
    await app.open(url);
    await waitForHydration(browser);
    await expect(layer).toBeVisible({ timeout: 60_000 });
    await windowButton.click();
    await expect(panel).toContainText("La saisie correspond aux tracés.");
    const entries = await readOwnedEntries(seeded.projectId);
    expect(entries).toEqual([expect.objectContaining({ item_id: item, quantity: Number(total.replace(",", ".")), unit: "m" })]);
    const rows = (await querySql(`select jsonb_build_object('page', p.page, 'origin', t.origin, 'points', t.points) from public.takeoff_plan_traces t
      join public.takeoff_count_pages p on p.id = t.page_id
      where t.project_id = '${seeded.projectId}' and t.item_id = '${item}' and t.removed_at is null order by p.page;`))
      .map(row => JSON.parse(row) as { page: number; origin: string; points: { x: number; y: number }[] });
    expect(rows.map(r => [r.page, r.origin])).toEqual([[1, "drawing"], [2, "hand"]]);
    const lengths = rows.map(r => r.points.slice(1).reduce((sum, p, k) =>
      sum + Math.hypot((p.x - r.points[k].x) * width, (p.y - r.points[k].y) * height), 0));
    expect(lengths[0]).toBeCloseTo(1840, 3);
    expect(lengths[1]).toBeCloseTo(7 * metre, 1);
    await recordEvidence(army, "SUIVI01", { timings, hover, during, all: JSON.parse(all), total, rows, lengths, vector, raster });
  });
});