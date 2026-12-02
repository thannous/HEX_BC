import type { PipeTraceReceipt } from "@/lib/takeoff/pipe-trace-contracts";
import { apiRequest, ownEstimate, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest as test, type NativeUi } from "./native-ui";
import { countOwnedReceipts, readOwnedLines, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";
import { pipeFixture, PIPE_SHEET, zonedPipeFixture } from "./pipe-trace-fixture";
import { VECTOR_PLAN } from "./vector-plan-fixture";

const map = 'svg[aria-label="Géométrie mesurée"]';
const selected = map + " [data-pipe-trace-segment]";

async function clickTrunk({ browser }: NativeUi) {
  const centre = await browser.evaluate(selector => {
    const lines = [...document.querySelectorAll<SVGLineElement>(selector + " g[data-network] line")];
    const trunk = lines.find(line => Math.abs(line.y1.baseVal.value - line.y2.baseVal.value) < 0.1);
    if (!trunk) throw new Error("Tronc horizontal absent du dessin.");
    trunk.scrollIntoView({ block: "nearest", inline: "nearest" });
    const matrix = trunk.getScreenCTM();
    if (!matrix) throw new Error("Le plan n’est pas à l’écran.");
    const point = trunk.getPointAtLength(trunk.getTotalLength() / 2).matrixTransform(matrix);
    return { x: point.x, y: point.y };
  }, map);
  await browser.mouse.move(centre.x, centre.y);
  await browser.mouse.down();
  await browser.mouse.up();
}

/** Independent known geometry: read the actual highlighted line lengths in page coordinates. */
async function highlightedMetres({ browser }: NativeUi) {
  return browser.evaluate(({ selector, sheetPt, denominator }) => {
    const highlight = [...document.querySelectorAll<SVGGeometryElement>(selector)];
    const svg = highlight[0]?.ownerSVGElement;
    if (!svg || !svg.width.baseVal.value) return null;
    const points = highlight.reduce((sum, line) => sum + line.getTotalLength(), 0) * sheetPt / svg.width.baseVal.value;
    return Math.round(points * denominator * 25.4 / 72) / 1000;
  }, { selector: selected, sheetPt: VECTOR_PLAN.pageSize[0], denominator: VECTOR_PLAN.denominator });
}

describe("Suivi de conduite dans le lecteur de plans", () => {
  test("TI-763 corrige la branche au té et conserve le parcours EF validé sur la révision B", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 180_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "CONDUITE" });
    const sheet = await pipeFixture();
    expect(sheet.vectors.map(({ reading, record }) => [reading.scale.status, record.geometry.kind,
      record.geometry.network, record.geometry.length_m, record.geometry.segments_m.length]).sort())
      .toEqual([["verified", "insulation", "EF", 9, 3], ["verified", "network", "EF", 9, 3]]);
    const label = "Collier de fixation témoin";
    const affaire = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-CONDUITE`, labels: [label],
      dpgfLabels: [label], referenceQuantities: { [label]: 12 },
      plans: [{ name: PIPE_SHEET.name, pdf: sheet.pdf, revision: PIPE_SHEET.revision, measures: {}, vectorSurfaces: sheet.vectors }] });
    const plan = affaire.plans[0];
    const quote = await seedRetainDestination(affaire.projectId, affaire.items[label], owner.tenantId, owner.userId, 12, { label });
    ownEstimate(army, { projectId: affaire.projectId, versionId: quote.version });
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: affaire.planSetId, projectId: affaire.projectId });
    const quoteBefore = await readOwnedLines(affaire.projectId);
    expect(quoteBefore.find(line => line.id === quote.line)).toMatchObject({ title: label, quantity: 12 });
    const historyPath = `/api/takeoff/jobs/${plan.jobId}/vector-pages/${sheet.pageId}/pipe-traces`;
    const history = async () => {
      const result = await apiRequest<{ data: { receipts: PipeTraceReceipt[] } }>(browser, "GET", historyPath);
      expect(result.status).toBe(200);
      return result.body.data.receipts;
    };

    const href = `/dashboard/affaires/${affaire.projectId}/takeoff/${plan.jobId}/review/targeted`;
    const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
    const follow = viewer.getByRole("button", "Suivre cette conduite", { exact: true });
    const panel = viewer.getByRole("region", "Suivi de conduite", { exact: true });
    const branch = (name: "A" | "B") => panel.getByRole("button", new RegExp("^Branche " + name + "\\b"));
    const start = async () => {
      await follow.click();
      await clickTrunk(ui);
      await expect(ui.locator(selected)).toHaveCount(1);
      for (const name of ["A", "B"]) await expect(ui.locator(map + ` [data-pipe-trace-branch="${name}"]`)).toBeVisible();
      await expect(branch("A")).toBeVisible();
      await expect(branch("B")).toBeVisible();
      expect(await highlightedMetres(ui)).toBeCloseTo(4, 2);
    };
    const choose = async (side: "A" | "B") => {
      await branch(side).click();
      await expect(ui.locator(selected)).toHaveCount(2);
      const measured = await highlightedMetres(ui);
      if (measured === null) throw new Error("La branche choisie n’est pas surlignée.");
      const length = Math.round(measured);
      expect(measured).toBeCloseTo(length, 2);
      await expect(panel).toContainText(new RegExp("\\b" + length + "(?:[.,]0+)?\\s*m\\b"));
      return length;
    };

    await app.open(href);
    await waitForHydration(browser);
    await expect(viewer.getByLabel("Page lue")).toHaveValue(sheet.pageId);
    await expect(ui.locator(map + " g[data-network] line")).toHaveCount(3);
    await start();
    const branchView = await app.screenshot("suivi-conduite-choix-au-te");
    const first = await choose("A");
    await panel.getByRole("button", "Annuler le dernier choix", { exact: true }).click();
    await expect(ui.locator(selected)).toHaveCount(1);
    const second = await choose("B");
    expect([first, second].sort()).toEqual([6, 7]);
    await panel.getByRole("button", "Annuler", { exact: true }).click();
    await expect(ui.locator(selected)).toHaveCount(0);
    expect(await history()).toEqual([]);
    await app.open(href);
    await waitForHydration(browser);
    await expect(ui.locator(selected)).toHaveCount(0);
    await start();
    expect(await choose("B")).toBe(second);
    const reason = "Branche retenue après contrôle de la feuille";
    await panel.getByLabel(/^Motif/).fill(reason);
    await panel.getByRole("button", "Valider le parcours", { exact: true }).click();
    await expect.poll(async () => (await history()).length).toBe(1);
    await app.open(href);
    await waitForHydration(browser);
    const historyPanel = viewer.getByRole("region", "Parcours validés", { exact: true });
    await expect(historyPanel.getByRole("listitem")).toHaveCount(1);
    await expect(historyPanel).toContainText(`EF · ${second} m`);
    await expect(historyPanel).toContainText(`${PIPE_SHEET.name} · Révision B · page 2`);
    await expect(historyPanel).toContainText("Repère de départ · x 2 m, y 4 m");
    await expect(historyPanel).toContainText(reason);
    const [saved] = await history();
    const pipe = sheet.vectors.find(row => row.record.geometry.kind === "network")!;
    expect(saved).toMatchObject({ page_id: sheet.pageId, plan_file_id: plan.fileId, source_name: PIPE_SHEET.name,
      source_index: "B", source_page: 2, source_sha256: plan.digest, network: "EF", reason, created_by: owner.userId });
    expect(saved.length_m).toBeCloseTo(second, 2);
    expect(saved.segments).toHaveLength(2);
    expect(saved.segments.every(segment => segment.itemId === pipe.vectorId && segment.network === "EF")).toBe(true);
    expect(saved.segments.find(segment => segment.id === saved.seed_id)?.segment_m).toEqual(pipe.record.geometry.segments_m[0]);
    expect(Object.values(saved.choices)).toHaveLength(1);
    expect(await readOwnedLines(affaire.projectId)).toEqual(quoteBefore);
    expect(await countOwnedReceipts(affaire.projectId)).toBe(0);
    const confirmed = await app.screenshot("suivi-conduite-parcours-valide");
    const viewport = await browser.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio }));
    await recordEvidence(army, "TI-763-suivi-conduite", { viewport, sheet: PIPE_SHEET, projectId: affaire.projectId, jobId: plan.jobId,
      pageId: sheet.pageId, sourceHash: plan.digest, branches_m: [first, second], validated: saved, insulation_m: 9,
      unchangedEstimateLine: quote.line, screenshots: [branchView, confirmed] });
  });

  test("TI-763 conserve le chemin ECS du détail agrandi à son échelle après zoom et rechargement", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 180_000,
  }, async ({ ui }) => {
    const { app, army, browser, screen } = ui;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "TRZONE" });
    const sheet = await zonedPipeFixture();
    const label = "Support de tuyauterie";
    const name = "P-202-indice-B.pdf";
    const affaire = await seedItemSendAffaire(owner, { name: army.runPrefix + "-VUES", labels: [label],
      plans: [{ name, revision: "B", pdf: sheet.pdf, measures: {}, vectorSurfaces: sheet.vectors }] });
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: affaire.planSetId, projectId: affaire.projectId });
    const plan = affaire.plans[0];
    const href = `/dashboard/affaires/${affaire.projectId}/takeoff/${plan.jobId}/review/targeted`;
    const viewer = screen.getByRole("region", "Lecture vectorielle du plan", { exact: true });
    const panel = viewer.getByRole("region", "Suivi de conduite", { exact: true });
    await app.open(href);
    await waitForHydration(browser);
    await expect(viewer.getByRole("region", "Échelles des zones")).toContainText("DÉTAIL A · 1/50");
    await viewer.getByRole("button", "Zoom avant", { exact: true }).click();
    await panel.getByRole("button", "Suivre cette conduite").click();
    const click = await browser.evaluate(selector => {
      const svg = document.querySelector<SVGSVGElement>(selector)!;
      const frame = [...svg.querySelectorAll("rect")].find(r => r.querySelector("title")?.textContent?.includes("1/50"));
      if (!frame) throw new Error("Cadre du détail absent.");
      const box = frame.getBBox();
      const pipes = [...svg.querySelectorAll<SVGLineElement>('g[data-network="ECS"] line')];
      const line = pipes.filter(l => {
        const p = l.getPointAtLength(l.getTotalLength() / 2);
        return p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height;
      }).sort((a, b) => b.getTotalLength() - a.getTotalLength())[0];
      if (!line) throw new Error("Axe ECS absent du détail.");
      line.scrollIntoView({ block: "nearest", inline: "nearest" });
      const matrix = line.getScreenCTM();
      if (!matrix) throw new Error("Détail hors écran.");
      const point = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(matrix);
      return { x: point.x, y: point.y };
    }, map);
    await browser.mouse.move(click.x, click.y);
    await browser.mouse.down();
    await browser.mouse.up();
    // Cold and hot water are both near the click. The operator chooses the hot-water axis.
    await panel.getByRole("button", /^Axe \d+ · ECS ·/).click();
    await expect(panel).toContainText("6,55 m");
    // The independently dimensioned PDF draws 131 mm of hot water in its 1:50 detail.
    const highlighted = await browser.evaluate(({ selector, paperWidth }) => {
      const lines = [...document.querySelectorAll<SVGLineElement>(selector)];
      const svg = lines[0]?.ownerSVGElement;
      return svg ? lines.reduce((n, l) => n + l.getTotalLength(), 0) * paperWidth / svg.width.baseVal.value * 25.4 / 72 : null;
    }, { selector: selected, paperWidth: sheet.vectors[0].reading.size_pt[0] });
    expect(highlighted).toBeCloseTo(131, 0);
    await panel.getByLabel("Motif", { exact: true }).fill("Axe ECS contrôlé dans le détail A");
    await panel.getByRole("button", "Valider le parcours").click();
    const historyPanel = viewer.getByRole("region", "Parcours validés");
    await expect(historyPanel).toContainText("6,55 m");
    await app.open(href);
    await expect(viewer.getByRole("region", "Parcours validés")).toContainText("1/50 · DÉTAIL A");
    const history = await apiRequest<{data: {receipts: PipeTraceReceipt[]}}>(browser, "GET",
      `/api/takeoff/jobs/${plan.jobId}/vector-pages/${sheet.pageId}/pipe-traces`);
    expect(history.status).toBe(200);
    expect(history.body.data.receipts).toHaveLength(1);
    const [receipt] = history.body.data.receipts;
    expect(receipt).toMatchObject({ page_id: sheet.pageId, source_name: name, source_index: "B", source_page: 2,
      network: "ECS", scale: { status: "verified", zone: "DÉTAIL A", denominator: 50 } });
    expect(receipt.length_m).toBeCloseTo(6.55, 3);
    await recordEvidence(army, "TI-763-suivi-detail", { highlight_mm: highlighted, receipt,
      screenshot: await app.screenshot("suivi-detail-agrandi") });
  });

});
