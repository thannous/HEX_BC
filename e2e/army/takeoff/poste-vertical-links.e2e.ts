import { createClient } from "@supabase/supabase-js";

import { apiRequest, readEstimate, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readOwnedEntries, readOwnedVerticalParts } from "./item-table-support";
import { describe, expect, nativeTest as test } from "./native-ui";
import { NEUTRAL_V3_VERSION } from "../local/engine-v3-emission-support";
import { acceptOnPlan, fictionalSendPlanPdf, readOwnedVersions, seedItemSendAffaire } from "./poste-send-support";

// The totals of the affaire's « Liaisons verticales » added to a poste as its vertical part, from its detail, on a
// fictional building: the estimator opens the rubric in place, keeps the lines the poste's network, material and
// diameter tick, adds their length in one gesture (no entry), sees it summed in the poste's total and in the table (not
// yet at the estimate) while the plan's own tools stay offered, finds it said on the poste when a level moves and updates
// it from there in one click; in a plan's scope the poste says the part belongs to no plan; « Retirer » withdraws it.

const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "vertical-links"], timeout: 360_000 };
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
        measures: { [LABEL]: { quantity: null, page: null, outcome: "uncertain" } } },
        { name: "reseau-fictif.pdf", measures: { [LABEL]: { quantity:12.2, page:2 } } }] });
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
    await expect(part).toContainText("Pas encore au devis");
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

    // The table's « Quantité retenue » holds the part, said not yet at the estimate, partial while the plan is undecided.
    await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
    await waitForHydration(browser);
    await expect(ui.locator('table[aria-label="Postes du métré"]')).toBeVisible();
    const retainedCell = () => browser.evaluate((id) => {
      const table = document.querySelector<HTMLTableElement>('table[aria-label="Postes du métré"]');
      const row = document.querySelector<HTMLTableRowElement>(`[data-testid="poste-${id}"]`);
      if (!table?.tHead || !row) return null;
      const headers = Array.from(table.tHead.rows[0].cells).map((cell) => cell.textContent?.trim());
      return row.cells[headers.indexOf("Quantité retenue")]?.textContent?.replace(/\s+/g, " ").trim() ?? null;
    }, itemId);
    await expect.poll(retainedCell).toBe("Pas encore au devis25,3 m partiel dont liaisons verticales");
    const table = await app.screenshot("MVL02-table-retained");

    const draft = await apiRequest(browser,"POST","/api/estimates",{project_id:seeded.projectId,
      version:{...NEUTRAL_V3_VERSION,title:"Chutes fictives",expected_calc_engine_version:3}});
    expect(draft.status,JSON.stringify(draft.body)).toBe(201);
    const [version] = await readOwnedVersions(seeded.projectId);
    const rubrique = `/dashboard/affaires/${seeded.projectId}/takeoff/liaisons-verticales`;
    const openSend = async () => {
      await app.open(rubrique);
      await waitForHydration(browser);
      await screen.getByRole("button","Envoyer les liaisons verticales au devis",exact).click();
      return screen.getByRole("dialog","Envoyer les liaisons verticales au devis",exact);
    };
    const snapshot = async () => {
      const rows = await member.from("estimate_items").select("id,quantity,line_total_ht_cents")
        .eq("version_id",version.id).eq("item_type","line");
      if (rows.error) throw new Error(rows.error.code);
      return rows.data;
    };
    const first = await openSend();
    await first.getByRole("checkbox","Envoyer la part de ce poste",exact).check();
    await expect(first).toContainText("Quantité de ligne — → 26");
    await first.getByRole("button","Confirmer la sélection",exact).click();
    await expect(first).toContainText("Envoi confirmé");
    const [quoteLine] = await snapshot();
    expect(await snapshot()).toEqual([{id:quoteLine.id,quantity:26,line_total_ht_cents:0}]);
    const embedded = await member.from("takeoff_item_vertical_send_parts")
      .select("item_id,takeoff_item_send_targets(estimate_item_id),takeoff_item_send_receipts(command_kind)")
      .eq("version_id",version.id).eq("state","live").single();
    expect(embedded.error).toBeNull();
    expect(embedded.data).toEqual({item_id:itemId,takeoff_item_send_targets:{estimate_item_id:quoteLine.id},
      takeoff_item_send_receipts:{command_kind:"verticals"}});
    const priceLock = `/api/estimates/${version.id}/lock`;
    const lock = await apiRequest(browser,"POST",priceLock);
    expect([200,201]).toContain(lock.status);
    const beforePrice = await readEstimate(browser,version.id);
    const saved = await apiRequest(browser,"POST",`/api/estimates/${version.id}/batch`,{operation_key:crypto.randomUUID(),
      operations:[{op:"update",id:quoteLine.id,data:{imposed_pu_ht_cents:123,unit_code:'u'}}]},{"if-match":beforePrice.version.updated_at});
    expect(saved.status,JSON.stringify(saved.body)).toBe(200);
    expect((await apiRequest(browser,"DELETE",priceLock)).status).toBe(200);
    await app.open(detailUrl);
    await waitForHydration(browser);
    await expect(screen.getByText(/part au devis 25,3 m/)).toBeVisible();
    await expect(screen.getByRole("link","ligne chiffrée à 26 u",exact)).toBeVisible();
    const restoreLock = await apiRequest(browser,"POST",priceLock);
    expect([200,201]).toContain(restoreLock.status);
    const changedUnit = await readEstimate(browser,version.id);
    const restore = await apiRequest(browser,"POST",`/api/estimates/${version.id}/batch`,{operation_key:crypto.randomUUID(),
      operations:[{op:"update",id:quoteLine.id,data:{unit_code:"ml"}}]},{"if-match":changedUnit.version.updated_at});
    expect(restore.status,JSON.stringify(restore.body)).toBe(200);
    expect((await apiRequest(browser,"DELETE",priceLock)).status).toBe(200);
    expect(await snapshot()).toEqual([{id:quoteLine.id,quantity:26,line_total_ht_cents:3198}]);

    // The other plan has been measured but never accepted. Its real send adds 12.2 m to the same unrounded vertical part.
    const incoming = seeded.plans.find(p=>p.name==="reseau-fictif.pdf")!;
    await acceptOnPlan(owner,seeded.projectId,incoming,[itemId]);
    await app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
    await waitForHydration(browser);
    await screen.getByRole("button",`Envoyer ce plan au devis : « ${incoming.name} »`,exact).click();
    const planSend = screen.getByRole("dialog");
    await expect(planSend).toContainText("liaisons verticales déjà au devis");
    await planSend.getByRole("button",/^Envoyer 1 poste dans V1$/).click();
    await expect(browser).toHaveURL(new RegExp(`focusItemId=${quoteLine.id}`));
    expect(await snapshot()).toEqual([{id:quoteLine.id,quantity:38,line_total_ht_cents:4674}]);

    // R+4 corrected by 1,00 m in the cadrage: the rubric now gives 27,30 m, said on the poste, updated there in one click.
    await saveStack(1, levels.map((level) => ({ ...level, altitude_m: level.level === "R+4" ? level.altitude_m + 1 : level.altitude_m })));
    await app.open(detailUrl);
    await waitForHydration(browser);
    await expect(part).toContainText("La rubrique donne maintenant 27,30 m (retenu : 25,30 m).");
    expect(await snapshot()).toEqual([{id:quoteLine.id,quantity:38,line_total_ht_cents:4674}]);
    const changed = await app.screenshot("MVL02-rubric-changed");
    await part.getByRole("button", "Mettre à jour", exact).click();
    await expect(part).toContainText("Liaisons verticales · 27,30 m");
    await expect(part).toContainText("La part correspond à la rubrique.");
    expect(await readOwnedVerticalParts(seeded.projectId)).toEqual([expect.objectContaining({ active: true, revision: 2, quantity: 27.3,
      stack_revision: 2 })]);

    const refresh = await openSend();
    await refresh.getByRole("checkbox","Envoyer la part de ce poste",exact).check();
    await expect(refresh).toContainText("Quantité de ligne 38 → 40");
    await expect(refresh).toContainText(/46,74.*49,20/);
    const confirmPath = `**/api/affaires/${seeded.projectId}/takeoff/verticals/confirm`;
    const requests:string[]=[];
    await browser.route(confirmPath,async route=>{
      const data = JSON.parse(route.request.postData ?? "{}") as {request_id:string};
      requests.push(data.request_id);
      if (requests.length!==1) { await route.fallback(); return; }
      expect((await route.fetch()).status).toBe(200);
      await route.abort();
    });
    await refresh.getByRole("button","Confirmer la sélection",exact).click();
    await refresh.getByRole("button","Retrouver le reçu",exact).click();
    await expect(refresh).toContainText("Envoi confirmé");
    expect(requests).toHaveLength(2);
    expect(requests[0]).toBe(requests[1]);
    await browser.unroute(confirmPath);
    expect(await snapshot()).toEqual([{id:quoteLine.id,quantity:40,line_total_ht_cents:4920}]);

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
    const withdraw = await openSend();
    await withdraw.getByRole("checkbox","Retirer la part du devis",exact).check();
    await expect(withdraw).toContainText("Quantité de ligne 40 → 13");
    await expect(withdraw).toContainText(/49,20.*15,99/);
    await withdraw.getByRole("button","Confirmer la sélection",exact).click();
    await expect(withdraw).toContainText("Envoi confirmé");
    expect(await snapshot()).toEqual([{id:quoteLine.id,quantity:13,line_total_ht_cents:1599}]);
    const afterWithdrawal = await openSend();
    await expect(afterWithdrawal).toContainText("Retirée du devis");
    await expect(afterWithdrawal.getByRole("button","Confirmer la sélection",exact)).toBeDisabled();
    await member.auth.signOut();
    await recordEvidence(army, "MVL02", { projectId: seeded.projectId, itemId, parts, screenshots: [opened, added, table, changed] });
  });
});
