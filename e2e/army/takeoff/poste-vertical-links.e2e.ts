import { createClient } from "@supabase/supabase-js";

import { recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readOwnedEntries } from "./item-table-support";
import { describe, expect, nativeTest as test } from "./native-ui";
import { fictionalSendPlanPdf, seedItemSendAffaire } from "./poste-send-support";

// The totals of the affaire's « Liaisons verticales » taken into a poste from its detail, on a fictional building: the
// estimator opens the rubric in place, keeps the lines the poste's network, material and diameter tick, retains their
// length through the existing entry, then finds it said on the poste when a level moves and replaces it from there.

const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "vertical-links"], timeout: 240_000 };
const exact = { exact: true } as const;

/** A fictional building of five levels, 3,10 m apart in NGF (finished floors). */
const LEVELS = ["RDC", "R+1", "R+2", "R+3", "R+4"].map((level, rank) => ({ level, rank, altitude_m: Math.round((30 + 3.1 * rank) * 100) / 100 }));
/** The poste: an EU stack in PVC Ø100, its length to take from the rubric. */
const LABEL = "Chute EU PVC Ø100";

type Level = { id: string; level: string; rank: number; altitude_m: number };

describe("Liaisons verticales reprises dans un poste", () => {
  test("MVL02 reprend la longueur des lignes du poste depuis la rubrique, puis la remplace quand un niveau bouge", options, async ({ ui }) => {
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

    // The poste's detail on its plan's reading, as the table's link opens it.
    const detailUrl = `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${itemId}&plan=${plan.fileId}&lecture=${plan.jobId}`;
    await app.open(detailUrl);
    await waitForHydration(browser);
    const detail = ui.locator('[data-testid="poste-detail"]');
    const address = () => browser.evaluate(() => location.pathname + location.search);
    const before = await address();

    // « Liaisons verticales » in « Obtenir la quantité », its two words on one line, never cut; it opens in place: the
    // poste's EU PVC Ø100 ticked, EV, EP left out.
    const tool = detail.getByTestId("poste-obtenir").getByRole("button", "Reprendre les liaisons verticales", exact);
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
    await expect(dialog.getByRole("heading", "Reprendre les liaisons verticales", exact)).toBeVisible();
    await expect(dialog.getByRole("checkbox", /^EU · PVC · Ø100/)).toBeChecked();
    await expect(dialog.getByRole("checkbox", /^EV · PVC · Ø100/)).not.toBeChecked();
    await expect(dialog.getByRole("checkbox", /^EP · PVC · Ø125/)).not.toBeChecked();
    // R+4 − RDC = 12,40 m, twice, and the 0,50 m complement of EU.2.
    await expect(dialog.getByTestId("poste-liaisons-total")).toHaveText("Total : 25,30 m · 2 verticales");
    expect(await address()).toBe(before);
    const opened = await app.screenshot("MVL02-rubric-in-poste");

    // Retained through the existing entry, every value prefilled and confirmed by the member.
    await dialog.getByRole("button", "Retenir 25,30 m", exact).click();
    const entry = screen.getByRole("dialog");
    await expect(entry.getByLabel("Quantité", exact)).toHaveValue("25,30");
    await expect(entry.getByLabel("Unité", exact)).toHaveValue("m");
    await entry.getByRole("button", "Continuer", exact).click();
    await expect(entry.getByLabel("Source de la quantité")).toHaveValue("documented_calculation");
    await expect(entry.getByLabel("Note (facultative)")).toHaveValue("Liaisons verticales · EU PVC Ø100 · 2 verticales · rubrique 1, niveaux 1");
    await entry.getByRole("button", "Enregistrer", exact).click();
    await expect(detail.getByTestId("poste-detail-decision")).toContainText("saisi");
    await expect(detail.getByTestId("poste-liaisons-suivi")).toHaveText("La saisie correspond à la rubrique.");
    expect(await address()).toBe(before);

    // R+4 corrected by 1,00 m in the cadrage: the rubric now gives 27,30 m, said on the poste, replaced from there.
    await saveStack(1, levels.map((level) => ({ ...level, altitude_m: level.level === "R+4" ? level.altitude_m + 1 : level.altitude_m })));
    await app.open(detailUrl);
    await waitForHydration(browser);
    const follow = detail.getByTestId("poste-liaisons-suivi");
    await expect(follow).toContainText("La rubrique donne maintenant 27,30 m (retenu : 25,30 m).");
    const changed = await app.screenshot("MVL02-rubric-changed");
    await follow.getByRole("button", "Remplacer la saisie par 27,30 m", exact).click();
    await expect(entry.getByLabel("Quantité", exact)).toHaveValue("27,30");
    await entry.getByRole("button", "Continuer", exact).click();
    await expect(entry.getByLabel("Note (facultative)")).toHaveValue("Liaisons verticales · EU PVC Ø100 · 2 verticales · rubrique 1, niveaux 2");
    await entry.getByRole("button", "Remplacer la saisie", exact).click();
    await expect(follow).toHaveText("La saisie correspond à la rubrique.");

    const entries = await readOwnedEntries(seeded.projectId);
    expect(entries).toEqual([expect.objectContaining({ item_id: itemId, quantity: 27.3, unit: "m", category: "documented_calculation",
      note: "Liaisons verticales · EU PVC Ø100 · 2 verticales · rubrique 1, niveaux 2" })]);
    await member.auth.signOut();
    await recordEvidence(army, "MVL02", { projectId: seeded.projectId, itemId, entries, screenshots: [opened, changed] });
  });
});
