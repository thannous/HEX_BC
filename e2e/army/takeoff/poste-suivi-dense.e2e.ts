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

async function sheets(ui: NativeUi, grid = false) {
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
  const image = await ui.browser.evaluate(({ width, height, metre, grid }) => {
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(2, 2);
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "black";
    ctx.fillText("5 m", 510, 940);
    if (grid) for (let x = 100; x < 1400; x += 41) ctx.fillRect(x, 180, 2, 650);
    ctx.fillRect(400, 949, 5 * metre, 2);
    ctx.fillRect(400, 499, 7 * metre, 2);
    return canvas.toDataURL("image/png").split(",")[1];
  }, { width, height, metre, grid });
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
          if (key === "preview") Reflect.get(window, "samples").lastPreview = e.data;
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
    expect(hover).toHaveLength(29);
    // A movement within a span, a junction and the next span. Observe the actual
    // polyline, including any blank interval between removing and repainting it.
    const sweep = await browser.evaluate(async ({ width, height }) => {
      const surface = document.querySelector('[data-testid="mesures-main-surface"]')!;
      const box = surface.getBoundingClientRect();
      const selector = "[data-plan-traces] svg:nth-of-type(2) polyline";
      const line = () => document.querySelector<SVGPolylineElement>(selector);
      const log = Reflect.get(window, "samples") as {
        lastPreview: { id: number; points: { x: number; y: number }[] | null };
      };
      const traces = new Map<string, number>();
      const sequence: number[] = [];
      let previous = line(), changes = 0, blanks = 0, updates = 0;
      const frame = () => new Promise<number>(resolve => requestAnimationFrame(() => resolve(performance.now())));
      const elapsed: number[] = [];
      const observer = new MutationObserver(records => {
        const next = line();
        if (next && records.some(record => record.target === next)) updates++;
        if (previous && !next) blanks++;
        if (next && previous !== next) changes++;
        previous = next;
      });
      observer.observe(surface.parentElement!, { subtree: true, childList: true, attributes: true, attributeFilter: ["points"] });
      // Compare the rendered preview with the exact worker answer, including
      // hatching and both faces at junctions. Wait for slower frames as needed.
      for (let i = 0; i < 500; i++) {
        const y = 170 + Math.floor(i / 100) * 100;
        const x = 181 + i % 100;
        const prior = log.lastPreview.id;
        const start = performance.now();
        surface.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse", buttons: 0,
          clientX: box.x + x * box.width / width, clientY: box.y + y * box.height / height }));
        let shown: string | null | undefined;
        let since = 0;
        for (let k = 1; ; k++) {
          const at = await frame();
          const path = line();
          const geometry = path?.getAttribute("points") ?? null;
          if (shown !== geometry) { shown = geometry; since = at - start; }
          const { id, points } = log.lastPreview;
          if (at - start > 5000) throw new Error("Aperçu non résolu au mouvement " + i);
          if (k < 3 || id === prior) continue;
          const svg = path?.ownerSVGElement;
          const matches = !points ? !path : path && svg && points.length === path.points.length &&
            points.every((p, n) => Math.abs(p.x * svg.width.baseVal.value - path.points[n].x) < 0.01 &&
              Math.abs(p.y * svg.height.baseVal.value - path.points[n].y) < 0.01);
          if (!matches) continue;
          const key = JSON.stringify(points);
          if (!traces.has(key)) traces.set(key, traces.size);
          sequence.push(traces.get(key)!);
          elapsed.push(since);
          break;
        }
      }
      observer.disconnect();
      const bytes = new TextEncoder().encode(JSON.stringify(Array.from(traces.keys())));
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
      return { elapsed, changes, blanks, updates, sequence, hash };
    }, size);
    expect(sweep.elapsed).toHaveLength(500);
    // Repeated hits must not tear down the displayed line on every movement.
    expect(sweep.blanks).toBeLessThan(sweep.sequence.length / 2);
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
    await recordEvidence(army, "SUIVI01", { timings, hover, sweep, during, all: JSON.parse(all), total, rows, lengths, vector, raster });
  });
});
test("ZOOM01 revient sur la même zone nette du dessin et du scan à 400 et 800 %", {
  session: "army", trace: "off", tags: ["critical", "local"], timeout: 180_000,
}, async ({ ui }) => {
  const { app, army, browser, screen } = ui;
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "ZOOM" });
  await app.open("/dashboard/affaires");
  const label = "Réseau", name = "Zones.pdf";
  const seeded = await seedItemSendAffaire(owner, { name: army.runPrefix + "-ZOOM", labels: [label], pages: [1, 2], unit: "m",
    plans: [{ name, pdf: await sheets(ui, true), measures: { [label]: { quantity: 7, page: 1 } } }] });
  await browser.setViewport({ width: 1920, height: 1440 });
  const results = [];
  for (const page of [1, 2]) {
    const url = `/dashboard/affaires/${seeded.projectId}/takeoff?poste=${seeded.items[label]}&plan=${seeded.plans[0].fileId}&page=${page}`;
    await app.open(url);
    await waitForHydration(browser);
    await expect(screen.getByRole("img", name + ", page " + page, exact)).toBeVisible({ timeout: 30_000 });
    await expect(screen.getByLabel("Rendu du plan", exact)).toHaveCount(0);
    for (const zoom of [4, 8]) {
      const result = await browser.evaluate(async zoom => {
        const base = () => document.querySelector<HTMLCanvasElement>('[data-testid="poste-detail-plan"] canvas[role="img"]:not([hidden])')!;
        const root = base().parentElement!;
        const tile = () => root.querySelector<HTMLCanvasElement>('canvas[aria-hidden]:not([hidden])');
        const box = root.parentElement!.getBoundingClientRect();
        const cx = Math.round(box.x + box.width / 2), cy = Math.round(box.y + box.height / 2);
        const ratio = zoom === 4 ? 4 : 2;
        const target = base().getBoundingClientRect().width * ratio;
        const gesture = (type: string, id: number, x: number) => base().dispatchEvent(new PointerEvent(type, {
          pointerId: id, isPrimary: id === 10, button: 0, buttons: type === "pointerup" ? 0 : 1,
          pointerType: "touch", clientX: x, clientY: cy, bubbles: true, cancelable: true }));
        const samples = [];
        let peakBytes = 0;
        const tally = () => {
          const bytes = Array.from(root.querySelectorAll("canvas")).reduce((n, c) => n + c.width * c.height * 4, 0);
          peakBytes = Math.max(peakBytes, bytes);
        };
        for (const [step, dx] of [0, 980, -980, 980, -980].entries()) {
          const prior = tile();
          const start = performance.now();
          let renders = 0;
          const ready = new Promise<number>((resolve, reject) => {
            const timeout = AbortSignal.timeout(15_000);
            const fail = () => { observer.disconnect(); reject(Error("Tuile manquante " + zoom + "/" + step + " · " +
              base().getBoundingClientRect().width + "/" + target + " · " + tile()?.style.cssText)); };
            const observer = new MutationObserver(records => {
              tally();
              for (const { target, attributeName } of records) {
                if (attributeName === "width" && target instanceof HTMLCanvasElement &&
                  target.hasAttribute("aria-hidden") && target.width > 0) renders++;
              }
              if (!tile() || tile() === prior) return;
              observer.disconnect();
              timeout.removeEventListener("abort", fail);
              requestAnimationFrame(() => resolve(performance.now() - start));
            });
            observer.observe(root, { subtree: true, attributes: true, attributeFilter: ["hidden", "width", "height"] });
            timeout.addEventListener("abort", fail, { once: true });
          });
          if (step === 0) {
            gesture("pointerdown", 10, cx - 60);
            gesture("pointerdown", 11, cx + 60);
            gesture("pointermove", 10, cx - 60 * ratio);
            gesture("pointermove", 11, cx + 60 * ratio);
            gesture("pointerup", 11, cx + 60 * ratio);
            gesture("pointerup", 10, cx - 60 * ratio);
          } else {
            gesture("pointerdown", 10, cx - dx / 2);
            gesture("pointermove", 10, cx + dx / 2);
            gesture("pointerup", 10, cx + dx / 2);
          }
          const ms = await ready;
          const drawn = tile()!, frame = base().getBoundingClientRect();
          const pixels = drawn.getContext("2d")!.getImageData(0, 0, drawn.width, drawn.height).data;
          const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", pixels)), v => v.toString(16).padStart(2, "0")).join("");
          samples.push({ step, ms, renders, hash, width: frame.width, anchor: [frame.x, frame.y], tile: [drawn.width, drawn.height] });
        }
        return { zoom, samples, target, peakBytes };
      }, zoom);
      for (const sample of result.samples) {
        const initial = result.samples[sample.step % 2];
        expect(sample.width).toBeCloseTo(result.target, 0);
        expect(sample.anchor).toEqual(initial.anchor);
        expect(sample.hash).toBe(initial.hash);
      }
      expect(result.samples.slice(2).map(sample => sample.renders)).toEqual([0, 0, 0]);
      expect(result.samples[0].hash).not.toEqual(result.samples[1].hash);
      expect(result.peakBytes).toBeLessThanOrEqual(4 * (2 * 16_777_216 + 2 * 4_194_304));
      results.push({ page, ...result });
      await app.screenshot("ZOOM01-" + page + "-" + zoom);
    }
  }
  await recordEvidence(army, "ZOOM01", { results });
});
