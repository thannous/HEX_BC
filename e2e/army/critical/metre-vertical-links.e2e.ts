import { expect } from "e2e";

import { localClient } from "../takeoff/native-ui";
import { armyTest, createEstimateViaWizard, recordEvidence, type ArmyState } from "./fixtures";

type Ui = Parameters<typeof createEstimateViaWizard>[0] & { army: ArmyState };
const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "premetre", "vertical-links"], timeout: 240_000 };

/**
 * A fictional building: a basement and twelve floors, 3,15 m apart in NGF (finished floors), saved as typed values
 * through the member's own writer, as the cadrage's « Niveaux du bâtiment » would. Thirteen levels let the measurement
 * below link every one of twelve tronçons to two levels.
 */
const LEVELS = ["SS1", "RDC", ...Array.from({ length: 11 }, (_, index) => `R+${index + 1}`)]
  .map((level, rank) => ({ level, rank, altitude_m: Math.round((28.05 + 3.15 * rank) * 100) / 100 }));

type Captured = { url: string; headers: Record<string, string>; args: Array<Record<string, unknown>> };
type StoredRun = { id: string };
type StoredVertical = { id: string; nature: string; number: string; runs: StoredRun[] };

armyTest("MVL01 the estimator declares a series of verticals in a gaine, checks each tronçon's calculation and its subtotal, and saves", options, async ({ app, screen, browser, army }) => {
  const ui: Ui = { app, screen, browser, army };
  const estimate = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-MVL01`, title: "Liaisons verticales" }, army);
  const { client } = await localClient();
  const stack = await client.rpc("save_takeoff_level_stack", { p_project_id: estimate.projectId, p_expected_revision: 0, p_levels: LEVELS.map((level) => ({
    id: null, building: "", level: level.level, rank: level.rank, altitude_m: level.altitude_m, altitude_nature: "fini", altitude_datum: "NGF",
    altitude_source: "value", proof: null, plans: [] })) });
  if (stack.error) throw new Error(`Owned level stack save failed: ${stack.error.code}`);
  const stored = async () => {
    const register = await client.from("takeoff_vertical_registers").select("revision").eq("project_id", estimate.projectId).maybeSingle();
    if (register.error) throw new Error(`Owned register read failed: ${register.error.code}`);
    const verticals = await client.from("takeoff_verticals").select("nature,number,rank,shaft:takeoff_vertical_shafts(number)")
      .eq("project_id", estimate.projectId).order("rank");
    if (verticals.error) throw new Error(`Owned verticals read failed: ${verticals.error.code}`);
    const runs = await client.from("takeoff_vertical_runs").select("id", { count: "exact", head: true }).eq("project_id", estimate.projectId);
    if (runs.error) throw new Error(`Owned runs read failed: ${runs.error.code}`);
    return { revision: register.data?.revision ?? 0, verticals: verticals.data, runs: runs.count ?? 0 };
  };

  // From the métré of the affaire, its « Liaisons verticales ».
  await app.open(`/dashboard/affaires/${estimate.projectId}/takeoff`);
  await screen.getByRole("link", "Liaisons verticales", { exact: true }).click();
  await expect(screen.getByRole("heading", "Liaisons verticales", { exact: true })).toBeVisible();
  await expect(screen.getByText("Aucune liaison verticale déclarée. Ajoutez-en ci-dessous, une à une ou en série.", { exact: true })).toBeVisible();

  // A series of three EU in a new gaine: the names are announced before adding.
  const adding = screen.getByRole("group", "Ajouter une liaison verticale", { exact: true });
  await adding.getByLabel("Nombre", { exact: true }).fill("3");
  await adding.getByLabel("Gaine", { exact: true }).selectOption({ value: "new" });
  await expect(adding.getByText(/^Ajoutera EU\.1 à EU\.3, avec un tronçon proposé/)).toBeVisible();
  await adding.getByRole("button", "Ajouter 3 liaisons", { exact: true }).click();
  await expect(screen.getByRole("article", /^Liaison EU\./)).toHaveCount(3);

  // Each tronçon is proposed from the lowest to the highest level; the estimator stops EU.1 at R+3, and the calculation
  // shows both altitudes, the difference, then the complement and its note.
  const eu1 = screen.getByRole("article", "Liaison EU.1", { exact: true });
  await eu1.getByLabel("Niveau haut du tronçon 1 de EU.1", { exact: true }).selectOption({ label: "R+3" });
  await eu1.getByLabel("Complément du tronçon 1 de EU.1", { exact: true }).fill("0,50");
  await eu1.getByLabel("Motif du complément du tronçon 1 de EU.1", { exact: true }).fill("Raccordement en pied");
  await expect(eu1.getByText("R+3 (40,65) − SS1 (28,05) = 12,60 + 0,50 (Raccordement en pied) = 13,10 m", { exact: true })).toBeVisible();
  // Two spellings of one material and diameter make one line.
  for (const [vertical, material, diameter] of [["EU.1", "PVC", "Ø100"], ["EU.2", "pvc", "DN 100"], ["EU.3", "PVC", "100"]] as const) {
    const block = screen.getByRole("article", `Liaison ${vertical}`, { exact: true });
    await block.getByLabel(`Matériau du tronçon 1 de ${vertical}`, { exact: true }).fill(material);
    await block.getByLabel(`Diamètre du tronçon 1 de ${vertical}`, { exact: true }).fill(diameter);
  }
  await expect(screen.getByRole("article", "Liaison EU.2", { exact: true })
    .getByText("R+11 (65,85) − SS1 (28,05) = 37,80 m", { exact: true })).toBeVisible();

  // The subtotal under GT 1: one line, three verticals, 13,10 + 2 × 37,80 m, 4 + 2 × 12 slabs.
  const subtotal = screen.getByRole("table", "Sous-total GT 1", { exact: true });
  await expect(subtotal.getByRole("row")).toHaveCount(2);
  await expect(subtotal.getByRole("row").nth(1)).toHaveText("EU PVC Ø100 3 88,70 28 aucun");
  await expect(screen.getByRole("table", "Totaux de l’affaire par nature, matériau et diamètre", { exact: true }).getByRole("row").nth(1))
    .toHaveText("EU PVC Ø100 3 88,70 28 aucun");
  const editedScreenshot = await app.screenshot("MVL01-series-and-subtotal");

  // The save, its request held for the measurement below.
  let captured: Captured | null = null;
  const actionRoute = { method: "POST" as const, url: `**/dashboard/affaires/${estimate.projectId}/takeoff/liaisons-verticales` };
  await browser.route(actionRoute, async (route) => {
    const headers = Object.fromEntries(Object.entries(route.request.headers).map(([name, value]) => [name.toLowerCase(), value]));
    if (headers["next-action"] && route.request.postData?.includes('"expectedStackRevision"')) {
      captured = { url: route.request.url, headers, args: JSON.parse(route.request.postData) as Captured["args"] };
    }
    await route.fallback();
  });
  await screen.getByRole("button", "Enregistrer les liaisons verticales", { exact: true }).click();
  await expect(screen.getByText("Liaisons verticales enregistrées.", { exact: true })).toBeVisible();
  await browser.unroute(actionRoute);
  const saved = await stored();
  expect(saved.revision).toBe(1);
  expect(saved.verticals.map((vertical) => [vertical.nature, vertical.number, (vertical.shaft as unknown as { number: number } | null)?.number ?? null]))
    .toEqual([["EU", "1", 1], ["EU", "2", 1], ["EU", "3", 1]]);
  expect(saved.runs).toBe(3);

  // Reopened, the rubric shows as saved, with its calculation.
  await browser.reload();
  await expect(screen.getByRole("article", /^Liaison EU\./)).toHaveCount(3);
  await expect(screen.getByText("R+3 (40,65) − SS1 (28,05) = 12,60 + 0,50 (Raccordement en pied) = 13,10 m", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", "Enregistrer les liaisons verticales", { exact: true })).toBeDisabled();

  // The largest payload through the real transport: the captured Server Action, replayed by the page with the rubric at
  // its bounds (100 verticals of 12 tronçons, each linking two levels, every text at its length), first new, then
  // resaved with every id. Two text alphabets: ASCII, and a 3-byte character (UTF-8) at every position.
  if (!captured) throw new Error("The save's Server Action was not seen.");
  const action = captured as Captured;
  const levelIds = (stack.data as { levels: Array<{ id: string; rank: number }> }).levels.sort((left, right) => left.rank - right.rank).map((level) => level.id);
  const payload = (glyph: string, revision: number, ids: StoredVertical[] | null) => ({
    shafts: Array.from({ length: 200 }, (_, index) => ({ id: null as string | null, number: index + 1, label: glyph.repeat(60) })),
    verticals: Array.from({ length: 100 }, (_, index) => ({
      id: ids?.[index].id ?? null, nature: "ABCDEFGH", number: String(100_001 + index), shaft: index + 1, note: glyph.repeat(120),
      runs: Array.from({ length: 12 }, (_, position) => ({
        id: ids?.[index].runs[position].id ?? null, bottom_level_id: levelIds[position], top_level_id: levelIds[position + 1], crosses_top_slab: false,
        typed_height_m: 998.99, extra_length_m: 998.99, extra_note: glyph.repeat(120), material: glyph.repeat(60), diameter: glyph.repeat(20),
      })),
    })),
    revision,
  });
  const replay = async (body: ReturnType<typeof payload>, stackRevision: number) => {
    const { revision, ...rubric } = body;
    const args = [{ ...action.args[0], ...rubric, expectedRevision: revision, expectedStackRevision: stackRevision }];
    const text = JSON.stringify(args);
    const headers = Object.fromEntries(Object.entries(action.headers).filter(([name]) => !["content-length", "host", "cookie", "origin", "referer"].includes(name)));
    const answer = await browser.evaluate(async (request) => {
      const response = await fetch(request.url, { method: "POST", headers: request.headers, body: request.text });
      return { status: response.status, bytes: new TextEncoder().encode(await response.text()).length };
    }, { url: action.url, headers, text });
    return { requestBytes: Buffer.byteLength(text, "utf8"), ...answer };
  };
  const readIds = async () => {
    const { data, error } = await client.rpc("read_takeoff_vertical_register", { p_project_id: estimate.projectId });
    if (error) throw new Error(`Owned register read failed: ${error.code}`);
    return data as unknown as { revision: number; stack_revision: number; verticals: StoredVertical[] };
  };
  const measures: Record<string, { requestBytes: number; status: number; bytes: number; revision: number; runs: number }> = {};
  for (const [name, glyph] of [["ascii", "x"], ["utf8-3-bytes", "€"]] as const) {
    const before = await readIds();
    const fresh = await replay(payload(glyph, before.revision, null), before.stack_revision);
    const afterFresh = await readIds();
    measures[`${name}-new`] = { ...fresh, revision: afterFresh.revision, runs: (await stored()).runs };
    const ordered = [...afterFresh.verticals].filter((vertical) => vertical.nature === "ABCDEFGH").sort((left, right) => left.number.localeCompare(right.number));
    const resave = ordered.length === 100 ? await replay(payload(glyph, afterFresh.revision, ordered), afterFresh.stack_revision) : null;
    if (resave) measures[`${name}-resave`] = { ...resave, revision: (await readIds()).revision, runs: (await stored()).runs };
  }
  expect(measures["ascii-new"]).toMatchObject({ status: 200, runs: 1200 });
  expect(measures["ascii-resave"]).toMatchObject({ status: 200, runs: 1200 });

  await recordEvidence(army, "MVL01-vertical-links", { estimate, saved, measures,
    screenshots: [editedScreenshot, await app.screenshot("MVL01-vertical-links-saved")],
    boundary: "Fictional levels saved through the member's writer; verticals declared, saved and reread through the page; the bound payloads replayed through the page's own Server Action on an owned local affaire." });
});
