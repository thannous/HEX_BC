import type { JsonValue } from "e2e";
import { z } from "zod";

import { takeoffToolResults } from "@/lib/takeoff/atelier-tool-results";

import { ownEstimate, recordEvidence } from "../critical/fixtures";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest, type NativeUi } from "./native-ui";
import { countOwnedReceipts, readOwnedLines, readOwnedVersions } from "./poste-send-support";
import { SDK_BOUNDARY, SDK_LOT, SDK_RESOLVED, SDK_UNRESOLVED, seedAtelierSdk } from "./atelier-sdk-fixture";

const transport = "[data-atelier-pilot-transport]";
type Tool = keyof typeof takeoffToolResults;

// The runner's tools() exposes inputs only. Inspect the two outputs Chromium itself advertises, then
// validate real calls against those JSON schemas, including each refusal. Older browsers ignore outputSchema.
async function nativeChecks(browser: NativeUi["browser"]) {
  const names = Object.keys(takeoffToolResults) as Tool[];
  await expect.poll(async () => {
    const tools = await browser.webmcp.tools();
    return names.every(name => tools.some(tool => tool.name === name && tool.description?.includes("Dans la revue de l’affaire")));
  }).toBe(true);
  const advertised = await browser.evaluate(async () => {
    type Listed = { window?: Window; name: string; outputSchema?: Record<string, JsonValue> };
    const api = (document as Document & { modelContext: { getTools(): Promise<Listed[]> } }).modelContext;
    const tools = (await api.getTools()).filter(tool => !tool.window || tool.window === window);
    return {
      major: Number(/(?:Headless)?Chrome\/(\d+)/.exec(navigator.userAgent)?.[1]),
      outputs: Object.fromEntries(tools.filter(tool => ["filtrer_ecarts_metre", "ouvrir_preuve_ecart"].includes(tool.name))
        .map(tool => [tool.name, tool.outputSchema ?? null])),
    };
  });
  expect(Object.keys(advertised.outputs).sort()).toEqual(names.sort());
  for (const name of names) {
    expect(advertised.outputs[name]).toEqual(advertised.major >= 159 ? z.toJSONSchema(takeoffToolResults[name]) : null);
  }
  const call = async (name: Tool, input: Record<string, string>) => {
    const answer = await browser.webmcp.callTool(name, input);
    const schema = advertised.outputs[name];
    if (schema) z.fromJSONSchema(schema).parse(answer);
    return takeoffToolResults[name].parse(answer);
  };
  return { call, schemas: names.filter(name => advertised.outputs[name] !== null) };
}
type RecipeResponse = null | { ref?: string; ok?: boolean; proofs?: Array<{ ref: string; label: string; plan: string; page: number }> };

describe("Atelier TI-772", () => {
  nativeTest("ATELIER-SDK01 retrouve uniquement l’écart non résolu et conserve le zoom au retour", {
    session: "army", tags: ["critical", "local"], trace: "off", timeout: 120_000,
  }, async ({ ui: { app, army, browser, screen, locator } }) => {
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SDK" });
    const fixture = await seedAtelierSdk(owner, "Maison des Ormes · Atelier fictif");
    ownEstimate(army, { projectId: fixture.projectId, versionId: fixture.quote.version });
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: fixture.planSetId, projectId: fixture.projectId });
    const initial = [await readOwnedLines(fixture.projectId), await readOwnedVersions(fixture.projectId), await countOwnedReceipts(fixture.projectId)];
    const sdkEnabled = process.env.MERGEONE_ATELIER_UI_SDK === "1" || process.env.E2E_ARMY_ATELIER_SDK === "1";
    const usePilot = sdkEnabled && process.env.MERGEONE_ATELIER_UI_SDK_TEST_TRANSPORT === "1";
    const useWebMcp = !usePilot && process.env.E2E_ARMY_NATIVE_WEBMCP === "1" &&
      (sdkEnabled || process.env.MERGEONE_ATELIER_WEBMCP === "1");
    if (process.env.E2E_ARMY_ATELIER_SDK === "1") {
      expect(useWebMcp, "le parcours ne doit pas retomber sur le transport de test ou les gestes humains").toBe(true);
    }
    const tableQuery = new URLSearchParams({ posteSection: SDK_LOT, posteGap: "review", posteDecision: "accepted" });
    await app.open(`/dashboard/affaires/${fixture.projectId}/takeoff?${tableQuery}`);
    const accepted = screen.getByRole("table", "Postes du métré").getByRole("link", SDK_RESOLVED, { exact: true });
    await accepted.press("Enter");
    await expect(screen.getByLabel(`${fixture.plans[0].name} · page 2`, { exact: true })).toBeVisible();
    await expect(locator("[data-workshop-frame] canvas:not([hidden])").first()).toBeVisible();
    await screen.getByRole("link", "Revenir aux postes", { exact: true }).press("Enter");
    await expect(accepted).toBeFocused();
    expect(Object.fromEntries(new URL(await browser.url()).searchParams)).toMatchObject({
      ...Object.fromEntries(tableQuery), posteFocus: fixture.items[SDK_RESOLVED],
    });

    let schemas: Tool[] = [];
    if (useWebMcp) {
      await accepted.press("Enter");
      await expect(screen.getByLabel(`${fixture.plans[0].name} · page 2`, { exact: true })).toBeVisible();
      const table = await nativeChecks(browser);
      expect(await table.call("filtrer_ecarts_metre", {})).toMatchObject({
        total: 1, lignes: [{ libelle: SDK_UNRESOLVED }],
      });
    }

    await app.open("/dashboard");
    await locator(`main a[href="/dashboard/affaires/${fixture.projectId}"]`).first().click();
    await screen.getByRole("navigation", "Navigation de l'affaire", { exact: true }).getByRole("link", "Métrés", { exact: true }).click();
    await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
    await expect(screen.getByRole("row", new RegExp(SDK_UNRESOLVED))).toBeVisible();
    await expect(screen.getByRole("row", new RegExp(SDK_BOUNDARY))).toContainText("101 m");
    const resolved = screen.getByRole("row", new RegExp(SDK_RESOLVED));
    await expect(resolved).toContainText("100 m");
    await expect(resolved).toContainText("105 m");
    await expect(resolved).toContainText("Quantité retenue");
    await screen.getByLabel("Lot", { exact: true }).selectOption({ label: SDK_LOT });
    if (usePilot) await locator(transport).waitFor({ state: "attached" });
    const call = (op: string, input?: JsonValue) => browser.evaluate<RecipeResponse, { op: string; input: JsonValue; selector: string }>(({ op, input, selector }) => new Promise(reply => {
      const element = document.querySelector(selector);
      if (!element) return reply(null);
      element.dispatchEvent(new CustomEvent("mergeone:atelier-pilot", { detail: { op, input: input ?? undefined, reply } }));
    }), { op, input: input ?? null, selector: transport });

    let poste: string | undefined;
    if (usePilot) {
      await expect.poll(async () => (await call("snapshot"))?.ref ?? null).toBeTruthy();
      const first = await call("snapshot");
      expect(await call("act", { ref: first?.ref ?? null, action: "filterGaps", filter: "review" })).toMatchObject({ ok: true });
    } else if (useWebMcp) {
      const checks = await nativeChecks(browser);
      schemas = checks.schemas;
      expect(await checks.call("filtrer_ecarts_metre", { section: "Lot fictif absent" })).toMatchObject({ erreur: expect.any(String) });
      const filtered = await checks.call("filtrer_ecarts_metre", {});
      poste = "lignes" in filtered ? filtered.lignes[0]?.poste : undefined;
      expect(poste).not.toBe(fixture.items[SDK_UNRESOLVED]);
      expect(filtered).toMatchObject({ total: 1, lignes: [{ libelle: SDK_UNRESOLVED }] });
    } else await screen.getByLabel("Quantités", { exact: true }).selectOption({ value: "review" });
    await expect(browser).toHaveURL(/[?&]posteGap=review(?:&|$)/);
    const filterShot = useWebMcp ? await app.screenshot("ti772-webmcp-ecarts") : null;
    const row = screen.getByRole("row", new RegExp(SDK_UNRESOLVED));
    await expect(row).toContainText("105 m");
    await expect(screen.getByRole("row", new RegExp(SDK_BOUNDARY))).toHaveCount(0);
    await expect(resolved).toHaveCount(0);
    const opener = row.getByRole("button", "Vue du plan", { exact: true });
    if (usePilot) {
      await expect.poll(async () => (await call("snapshot"))?.proofs?.length ?? 0).toBe(1);
      const snapshot = await call("snapshot");
      const proof = snapshot?.proofs?.[0];
      expect(snapshot?.proofs).toEqual([{ ref: proof?.ref, label: SDK_UNRESOLVED, plan: fixture.plans[0].name, page: 2 }]);
      expect(await call("act", { ref: proof?.ref ?? null, action: "openEvidence" })).toMatchObject({ ok: true });
    } else if (useWebMcp) {
      if (!poste) throw new Error("Le filtre natif n’a pas émis de référence.");
      const checks = await nativeChecks(browser);
      expect(await checks.call("ouvrir_preuve_ecart", { poste })).toMatchObject({
        poste, plan: { nom: fixture.plans[0].name, page: 2, affiche: true },
      });
    } else await opener.click();

    const geometry = locator('[aria-label="Géométrie mesurée"]');
    const canvas = locator('[data-workshop-frame] canvas').first();
    await expect(geometry).toBeVisible();
    await expect.poll(() => browser.evaluate(() => {
      const plan = document.querySelector<HTMLCanvasElement>("[data-workshop-frame] canvas");
      if (!plan?.width || !plan.height) return false;
      const pixels = plan.getContext("2d")?.getImageData(0, 0, plan.width, plan.height).data;
      if (!pixels) return false;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] && pixels[i + 2] > pixels[i] + 30 && pixels[i + 2] > pixels[i + 1] + 30) return true;
      }
      return false;
    })).toBe(true);
    await expect(canvas).toBeVisible();
    const proofShot = useWebMcp ? await app.screenshot("ti772-webmcp-preuve") : null;
    const width = () => browser.evaluate(() => document.querySelector('[aria-label="Géométrie mesurée"]')?.getBoundingClientRect().width ?? 0);
    const baseline = await width();
    await screen.getByRole("button", "Zoom avant", { exact: true }).click();
    await expect.poll(width).toBeGreaterThan(baseline);
    const zoomed = await width();
    await screen.getByRole("link", "Revenir à la revue de l’affaire", { exact: true }).click();
    await expect(screen.getByLabel("Quantités", { exact: true })).toHaveValue("review");
    await expect.poll(() => browser.evaluate(() => document.activeElement?.textContent?.trim() ?? null)).toBe("Vue du plan");
    await opener.press("Enter");
    await expect.poll(width).toBeGreaterThan(baseline);
    await expect.poll(width).toBeCloseTo(zoomed, 0);
    expect([await readOwnedLines(fixture.projectId), await readOwnedVersions(fixture.projectId), await countOwnedReceipts(fixture.projectId)]).toEqual(initial);
    if (useWebMcp) {
      if (!poste) throw new Error("La première affaire n’a pas émis de référence native.");
      // Re-enter the same review. Even with the very same owner and rows, an old reference cannot open the plan.
      await app.open(`/dashboard/affaires/${fixture.projectId}/takeoff`);
      await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
      const reopened = await nativeChecks(browser);
      expect(await reopened.call("ouvrir_preuve_ecart", { poste })).toMatchObject({ erreur: expect.any(String) });
      // The old proof reference is scoped to the former affair. A second owner may
      // use the tools in their own affair but must never read the first owner's data.
      const other = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "SDK2" });
      const second = await seedAtelierSdk(other, "Maison des Tilleuls · Atelier fictif", { unreadablePlan: true });
      ownEstimate(army, { projectId: second.projectId, versionId: second.quote.version });
      (army.ownedPlanSets ??= []).push({ tenantId: other.tenantId, planSetId: second.planSetId, projectId: second.projectId });
      await app.open(`/dashboard/affaires/${second.projectId}/takeoff`);
      await screen.getByRole("link", "Revue de l’affaire", { exact: true }).click();
      const checks = await nativeChecks(browser);
      const secondFiltered = await checks.call("filtrer_ecarts_metre", {});
      expect(secondFiltered).toMatchObject({ total: 1, lignes: [{ libelle: SDK_UNRESOLVED }] });
      const next = "lignes" in secondFiltered ? secondFiltered.lignes[0]?.poste : undefined;
      if (!next) throw new Error("La seconde affaire n’a pas émis de référence native.");
      expect(next).not.toBe(poste);
      expect(await checks.call("ouvrir_preuve_ecart", { poste })).toMatchObject({ erreur: expect.any(String) });
      expect(await checks.call("ouvrir_preuve_ecart", { poste: next })).toMatchObject({
        poste: next, plan: null, planIndisponible: expect.any(String),
      });
      await app.open(`/dashboard/affaires/${fixture.projectId}/takeoff`);
      // A refused server route may keep a hidden Next streaming segment. Read
      // the actual refusal before checking that Chromium exposes no tools.
      await expect(screen.getByText("Extractions introuvables ou accès non autorise.", { exact: true })).toBeVisible();
      await expect.poll(async () => (await browser.webmcp.tools()).some(tool =>
        tool.name === "filtrer_ecarts_metre" || tool.name === "ouvrir_preuve_ecart")).toBe(false);
    }
    await recordEvidence(army, "ATELIER-SDK01", { transport: usePilot ? "SDK route-local" : useWebMcp ? "WebMCP Chromium natif" : "humain",
      sheet: 2, baseline, zoomed, quoteUnchanged: true, crossAffaireDenied: useWebMcp, filterShot, proofShot,
      schemas, unavailableChecked: useWebMcp, browser: await browser.evaluate(() => navigator.userAgent) });
  });
});
