import { createClient } from "@supabase/supabase-js";

import { recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readOwnedEntries, readOwnedVerticalParts } from "./item-table-support";
import { describe, expect, nativeTest as test } from "./native-ui";
import { fictionalSendPlanPdf, seedItemSendAffaire } from "./poste-send-support";

// The totals of the affaire's « Liaisons verticales » added to a poste as its vertical part, from its detail, on a
// fictional building: the estimator opens the rubric in place, keeps the lines the poste's network, material and
// diameter tick, adds their length in one gesture (no entry), sees it summed in the poste's total and in the table (not
// yet at the estimate) while the plan's own tools stay offered, finds it said on the poste when a level moves and updates
// it from there in one click; in a plan's scope the poste says the part belongs to no plan; « Retirer » withdraws it.

const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "vertical-links"], timeout: 240_000 };
const exact = { exact: true } as const;

/** A fictional building of five levels, 3,10 m apart in NGF (finished floors). */
const LEVELS = ["RDC", "R+1", "R+2", "R+3", "R+4"].map((level, rank) => ({ level, rank, altitude_m: Math.round((30 + 3.1 * rank) * 100) / 100 }));
/** The poste: an EU stack in PVC Ø100, its length to take from the rubric. */
const LABEL = "Chute EU PVC Ø100";

type Level = { id: string; level: string; rank: number; altitude_m: number };

describe("Liaisons verticales ajoutées à un poste", () => {
  test("MVL02 ajoute la longueur des lignes du poste comme sa part verticale, puis la met à jour quand un niveau bouge", options, async ({ ui }) => {
    const { app, army, screen, browser } = ui;
    const password = `Army-MVL02-${army.runPrefix.slice(-12)}-fictif`;
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "MVL", password });
    const seeded = await seedItemSendAffaire(owner, { name: `${army.runPrefix}-MVL02`, labels: [LABEL], unit: "m",
      qualifiers: { [LABEL]: { network: "EU", material: "PVC", diameter: "Ø100" } },
      plans: [{ name: "plan-chutes-fictif.pdf", pdf: await fictionalSendPlanPdf("Chutes fictives"),
        measures: { [LABEL]: { quantity: null, page: null, outcome: "uncertain" } } }] });
    const plan = seeded.plans[0];
    const itemId = seeded.items[LABEL];

    // The levels and the rubric, saved through the owner's own writers as the cadrage and the rubric's page save them.
    const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
    const member = createClient(backend.origin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    const login = await member.auth.signInWithPassword({ email: owner.email, password });
    if (login.error) throw new Error("The dedicated owner could not sign in locally.");
    const saveStack = async (expected: number, levels: Array<Omit<Level, "id"> & { id: string | null }>) => {
      const saved = await member.rpc("save_takeoff_level_stack", { p_project_id: seeded.projectId, p_expected_revision: expected,
        p_levels: levels.map((level) => ({ id: level.id, building: "", level: level.level, rank: level.rank, altitude_m: level.altitude_m,
          altitude_nature: "fini", altitude_datum: "NGF", altitude_source: "value", proof: null, plans: [] })) });
      if (saved.error) throw new Error(`Owned level stack save failed: ${saved.error.code}`);
      const read = await member.from("takeoff_building_levels").select("id,level,rank,altitude_m").eq("project_id", seeded.projectId).order("rank");
      if (read.error) throw new Error(`Owned levels read failed: ${read.error.code}`);
      return read.data as Level[];
    };
    const levels = await saveStack(0, LEVELS.map((level) => ({ id: null, ...level })));
    const at = (name: string) => levels.find((level) => level.level === name)!.id;
    const run = (bottom: string, top: string, material: string, diameter: string, extra = 0) => ({ id: null, bottom_level_id: at(bottom),
      top_level_id: at(top), crosses_top_slab: true, typed_height_m: null, extra_length_m: extra, extra_note: extra ? "Raccordement en pied" : null,
      material, diameter });
    const vertical = (nature: string, number: string, runs: ReturnType<typeof run>[]) => ({ id: null, nature, number, shaft: 1, note: null, runs });
    const register = await member.rpc("save_takeoff_vertical_register", { p_project_id: seeded.projectId, p_expected_revision: 0,
      p_expected_stack_revision: 1, p_shafts: [{ id: null, number: 1, label: null }], p_verticals: [
        vertical("EU", "1", [run("RDC", "R+4", "PVC", "Ø100")]),
        vertical("EU", "2", [run("RDC", "R+4", "PVC", "Ø100", 0.5)]),
        vertical("EV", "1", [run("RDC", "R+3", "PVC", "Ø100")]),
        vertical("EP", "1", [run("RDC", "R+4", "PVC", "Ø125")]),
      ] });
    if (register.error) throw new Error(`Owned register save failed: ${register.error.code}`);

    // The poste's detail on its plan's reading, in the affaire's scope, as the table's link opens it.
    const detailUrl = `/dashboard/affaires/${seeded.projectId}/takeoff?poste=${itemId}&plan=${plan.fileId}&lecture=${plan.jobId}`;
    await app.open(detailUrl);
    await waitForHydration(browser);
    const detail = ui.locator('[data-testid="poste-detail"]');
    const address = () => browser.evaluate(() => location.pathname + location.search);
    const before = await address();

    // « Liaisons verticales » in « Obtenir la quantité », its two words on one line, never cut; it opens in place: the
    // poste's EU PVC Ø100 ticked, EV, EP left out.
    const tool = detail.getByTestId("poste-obtenir").getByRole("button", "Ajouter les liaisons verticales", exact);
    await expect(tool).toBeVisible();
    expect(await browser.evaluate(() => {
      const word = [...document.querySelectorAll("[data-testid='poste-obtenir'] button span")]
        .find((span) => span.textContent === "Liaisons verticales");
      if (!word) return -1;
      const range = document.createRange();
      range.selectNodeContents(word);
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size;
    })).toBe(1);
    await tool.click();
    const dialog = screen.getByTestId("poste-liaisons-verticales");
    await expect(dialog.getByRole("heading", "Liaisons verticales du poste", exact)).toBeVisible();
    await expect(dialog.getByRole("checkbox", /^EU · PVC · Ø100/)).toBeChecked();
    await expect(dialog.getByRole("checkbox", /^EV · PVC · Ø100/)).not.toBeChecked();
    await expect(dialog.getByRole("checkbox", /^EP · PVC · Ø125/)).not.toBeChecked();
    // R+4 − RDC = 12,40 m, twice, and the 0,50 m complement of EU.2.
    await expect(dialog.getByTestId("poste-liaisons-total")).toHaveText("Total : 25,30 m · 2 verticales");
    expect(await address()).toBe(before);
    const opened = await app.screenshot("MVL02-rubric-in-poste");

    // Added in one gesture: no entry dialog, the part written by the server from the rubric, said on the poste.
    await dialog.getByRole("button", "Ajouter 25,30 m au poste", exact).click();
    await expect(dialog).toBeHidden();
    const part = detail.getByTestId("poste-liaisons-part");
    await expect(part).toContainText("Liaisons verticales · 25,30 m · 2 verticales (EU PVC Ø100)");
    await expect(part).toContainText("La part correspond à la rubrique.");
    await expect(part).toContainText("Pas encore au devis : l’envoi des liaisons verticales arrive dans une prochaine version.");
    expect(await address()).toBe(before);
    expect(await readOwnedEntries(seeded.projectId)).toEqual([]);
    expect(await readOwnedVerticalParts(seeded.projectId)).toEqual([{ item_id: itemId, active: true, revision: 1, measure: "length",
      quantity: 25.3, unit: "m", register_revision: 1, stack_revision: 1 }]);
    // The poste's sum in the affaire's scope: the part alone, the plan's uncertain reading retaining nothing yet; the plan's
    // own tools stay offered beside the part.
    await expect(part.getByTestId("poste-liaisons-somme")).toHaveText("Liaisons verticales 25,30 m, sans mesure de plan retenue");
    await expect(detail.getByTestId("poste-obtenir").getByRole("button", "Saisir une quantité", exact)).toBeVisible();
    await expect(detail.getByTestId("poste-obtenir").getByRole("button", "Ajouter les liaisons verticales", exact)).toHaveCount(0);
    const added = await app.screenshot("MVL02-part-added");

    // The table's « Retenu au devis » holds the part, said not yet at the estimate, partial while the plan is undecided.
    await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
    await waitForHydration(browser);
    await expect(ui.locator('table[aria-label="Postes du métré"]')).toBeVisible();
    const retainedCell = () => browser.evaluate((id) => {
      const table = document.querySelector<HTMLTableElement>('table[aria-label="Postes du métré"]');
      const row = document.querySelector<HTMLTableRowElement>(`[data-testid="poste-${id}"]`);
      if (!table?.tHead || !row) return null;
      const headers = Array.from(table.tHead.rows[0].cells).map((cell) => cell.textContent?.trim());
      return row.cells[headers.indexOf("Retenu au devis")]?.textContent?.replace(/\s+/g, " ").trim() ?? null;
    }, itemId);
    await expect.poll(retainedCell).toBe("25,3 m partiel dont liaisons verticales (pas encore au devis)");
    const table = await app.screenshot("MVL02-table-retained");

    // R+4 corrected by 1,00 m in the cadrage: the rubric now gives 27,30 m, said on the poste, updated there in one click.
    await saveStack(1, levels.map((level) => ({ ...level, altitude_m: level.level === "R+4" ? level.altitude_m + 1 : level.altitude_m })));
    await app.open(detailUrl);
    await waitForHydration(browser);
    await expect(part).toContainText("La rubrique donne maintenant 27,30 m (retenu : 25,30 m).");
    const changed = await app.screenshot("MVL02-rubric-changed");
    await part.getByRole("button", "Mettre à jour", exact).click();
    await expect(part).toContainText("Liaisons verticales · 27,30 m");
    await expect(part).toContainText("La part correspond à la rubrique.");
    expect(await readOwnedVerticalParts(seeded.projectId)).toEqual([expect.objectContaining({ active: true, revision: 2, quantity: 27.3,
      stack_revision: 2 })]);

    // In the plan's scope the part is not counted: the poste says it belongs to no plan.
    await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${itemId}&plan=${plan.fileId}&lecture=${plan.jobId}`);
    await waitForHydration(browser);
    await expect(part.getByTestId("poste-liaisons-somme"))
      .toHaveText("La part des liaisons verticales n’appartient à aucun plan : elle compte dans le total de l’affaire, pas dans celui d’un plan.");

    // Withdrawn: the part leaves the total, its row stays as withdrawn, the tool is offered again.
    await part.getByRole("button", "Retirer", exact).click();
    await expect(part).toBeHidden();
    await expect(detail.getByRole("button", "Ajouter les liaisons verticales", exact)).toBeVisible();
    const parts = await readOwnedVerticalParts(seeded.projectId);
    expect(parts).toEqual([expect.objectContaining({ item_id: itemId, active: false, revision: 3, quantity: 27.3 })]);
    expect(await readOwnedEntries(seeded.projectId)).toEqual([]);
    await member.auth.signOut();
    await recordEvidence(army, "MVL02", { projectId: seeded.projectId, itemId, parts, screenshots: [opened, added, table, changed] });
  });
});
