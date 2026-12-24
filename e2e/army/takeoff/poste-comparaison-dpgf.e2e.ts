import { randomUUID } from "node:crypto";

import { expect } from "e2e";

import { apiRequest, armyTest, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import {
  activateOwnedPlanDispatch, deactivateOwnedPlanDispatch, readOwnedPlanJobs, runOwnedPlanDispatch, runOwnedTakeoffCommand, seedPlanDossier,
} from "./plan-dispatch-support";
import { activateOwnedItemListOrder, deactivateOwnedItemListOrder, readOwnedItemReadings } from "./poste-reading-support";
import { closePosteDetails, posteFigure } from "./poste-send-support";
import { signUpWorkerOwner, type WorkerUi } from "./worker-support";

// C6 of the takeoff's reference cases (docs/metier/referentiel-metre.md, TI-775): the plan measures, the DPGF compares
// after. An affaire whose list comes from a fictional DPGF (a network planned at 13,7 m, a tap at 4 u), its one plan read
// against that list on the owned worker stack: nothing the reader is sent (prompt, pieces and their text) carries the
// DPGF's quantity, under either writing; the reader measures the network at 27,4 m on page 2; the tap's mark on page 1 is
// unreadable, so the tap stays « À vérifier » although the DPGF plans 4 u. The quantities are chosen so that none can
// appear by chance. The table sets the plan's 27,4 ml (the reader's metres, in the list's linear unit) and its page beside
// the DPGF's 13,7 ml and the gap « 13,7 ml de plus »; « Voir page 2 » opens the proof. A reload shows the same. The
// estimator then maps the same import's other quantity column (15,3 m, the DPGF's index B) on screen: « Imports »,
// « Voir l’historique », « Continuer » on that import, « Colonnes de la DPGF », its quantity read from « Qte_indice_B », « Enregistrer les colonnes ». The
// list's next revision is accepted: the gap moves, the reading and its proof stay; the member's decision leaves the reading
// and the gap on screen.

const PVC = "Canalisation PVC DN 40";
const ROBINET = "Robinet de puisage";
const PVC_CODE = "C6.1";
const options = { session: "army" as const, trace: "off" as const, tags: ["critical", "takeoff-worker", "local"], timeout: 300_000 };
const COLUMNS = ["Mesuré sur plan", "Prévu à la DPGF", "Écart", "Quantité retenue"] as const;

/** A fictional DPGF of the affaire, imported as the import screen records it: the network and the tap, two quantity columns. */
async function importDpgf(ui: WorkerUi, projectId: string) {
  const created = await apiRequest<{ data: { id: string } }>(ui.browser, "POST", "/api/imports", {
    filename: "dpgf-c6-fictive.csv", sourceFormat: "csv", projectId,
    rows: [{ N: PVC_CODE, Designation: PVC, Unite: "m", Qte: "13,7", "Qte indice B": "15,3" },
      { N: "C6.2", Designation: ROBINET, Unite: "u", Qte: "4", "Qte indice B": "4" }],
  });
  expect(created.status).toBe(201);
  return created.body.data.id;
}

/** The import's first mapping, as the mapping screen records it: its quantity read from « Qte ». */
async function mapDpgf(ui: WorkerUi, importId: string) {
  const mapped = await apiRequest(ui.browser, "POST", "/api/mappings", { action: "create", import_id: importId,
    mapping: { N: "hex_code", Designation: "designation", Unite: "unit", Qte: "quantity" } });
  expect(mapped.status).toBe(201);
}

/**
 * The estimator maps the already mapped import again on screen, its quantity read from the index B column: on « Imports »,
 * « Voir l’historique » then that import's « Continuer » opens « Colonnes de la DPGF » on it, where each source column gets its field (the column
 * « Qte indice B » is stored, and shown, as `Qte_indice_B`), then « Enregistrer les colonnes ».
 */
async function remapQuantityOnScreen(ui: WorkerUi, importId: string) {
  await ui.app.open("/dashboard/imports");
  const history = ui.screen.getByRole("button", /^Voir l’historique/);
  await expect(history).toBeVisible({ timeout: 30_000 });
  await history.click();
  await ui.screen.getByRole("link", "Continuer avec les colonnes de dpgf-c6-fictive.csv", { exact: true }).click();
  await expect(ui.browser).toHaveURL(new RegExp(`/dashboard/mappings\\?import_id=${importId}`));
  await waitForHydration(ui.browser);
  const field = (column: string) => ui.screen.getByLabel(`Champ cible pour ${column}`, { exact: true });
  await expect(field("Qte_indice_B")).toBeVisible({ timeout: 30_000 });
  for (const [column, target] of [["N", "hex_code"], ["Designation", "designation"], ["Unite", "unit"], ["Qte", ""],
    ["Qte_indice_B", "quantity"]] as const) {
    await field(column).selectOption({ value: target });
  }
  await ui.screen.getByRole("button", "Enregistrer les colonnes", { exact: true }).click();
  await expect(ui.screen.getByText(/^Colonnes enregistrées/)).toBeVisible({ timeout: 60_000 });
  // The import's latest mapping is the one the screen recorded.
  expect(await querySql(`select column_mapping ->> 'Qte_indice_B', column_mapping ? 'Qte' from public.dpgf_mappings
    where import_id = '${importId}' order by created_at desc limit 1;`)).toContain("quantity|f");
}

type ListView = { data: { current: { revision: number } | null;
  proposal: { digest: string; continuities: Array<{ previousItemId: string; nextItemId: string; ambiguous: boolean }> } | null } };

/** The member accepts the list the DPGF proposes, with the continuities it offers (the same items, under their ids). */
async function acceptDpgfList(ui: WorkerUi, projectId: string) {
  const url = `/api/affaires/${projectId}/takeoff/item-list`;
  const view = await apiRequest<ListView>(ui.browser, "GET", url);
  const proposal = view.body.data.proposal;
  expect(view.status).toBe(200);
  expect(proposal).not.toBeNull();
  const accepted = await apiRequest(ui.browser, "POST", `${url}/revisions`, {
    expected_revision: view.body.data.current?.revision ?? 0, proposal_digest: proposal!.digest, intent_key: randomUUID(),
    continuities: proposal!.continuities.map(({ previousItemId, nextItemId }) =>
      ({ previous_item_id: previousItemId, next_item_id: nextItemId })),
  });
  expect(accepted.status).toBe(200);
  return proposal!.continuities;
}

async function itemIdsByLabel(projectId: string) {
  return JSON.parse((await querySql(`select coalesce(json_object_agg(e.label, e.item_id), '{}'::json)
    from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r on r.id = e.revision_id
    where r.project_id = '${projectId}' and r.revision = (select max(revision) from public.takeoff_list_revisions
      where project_id = '${projectId}');`)).find((line) => line.trim().startsWith("{")) ?? "{}") as Record<string, string>;
}

/** The four comparison cells of each line, by column header: their text without links, and their links. */
async function comparisonCells(ui: WorkerUi, itemIds: string[]) {
  return ui.browser.evaluate(({ ids, names }) => {
    const table = document.querySelector<HTMLTableElement>('table[aria-label="Postes du métré"]')!;
    const headers = Array.from(table.tHead!.rows[0].cells).map((cell) => cell.textContent?.trim());
    return ids.map((id) => {
      const row = document.querySelector<HTMLTableRowElement>(`[data-testid="poste-${id}"]`)!;
      return Object.fromEntries(names.map((name) => {
        const cell = row.cells[headers.indexOf(name)];
        const copy = cell.cloneNode(true) as HTMLElement;
        const links = Array.from(copy.querySelectorAll("a")).map((link) => { link.remove(); return link.textContent?.trim(); });
        return [name, { text: copy.textContent?.replace(/\s+/g, " ").trim(), links }];
      }));
    });
  }, { ids: itemIds, names: [...COLUMNS] });
}

armyTest("C6 le plan mesure 27,4 ml, la DPGF prévoit 13,7 ml : l’écart s’affiche à côté du relevé et de sa page, sans réécrire le relevé",
  options, async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    await ui.app.open("/dashboard/affaires");
    const owner = await signUpWorkerOwner(ui, "TKC6");
    await activateOwnedPlanDispatch();
    await activateOwnedItemListOrder();
    try {
      const dossier = await seedPlanDossier(ui, owner, [{ name: "reseau.pdf", pages: 2 }]);
      const { projectId } = dossier;
      const importId = await importDpgf(ui, projectId);
      await mapDpgf(ui, importId);
      expect(await acceptDpgfList(ui, projectId)).toEqual([]);
      const ids = await itemIdsByLabel(projectId);
      expect(Object.keys(ids).sort()).toEqual([PVC, ROBINET].sort());
      expect(await querySql(`select sources ->> 'kind' from public.takeoff_list_revisions where project_id = '${projectId}';`))
        .toContain("dpgf");

      const command = await runOwnedTakeoffCommand(owner, ["launch", projectId, dossier.planSetId, randomUUID(), "1", dossier.plans[0].id]);
      expect(command).toMatchObject({ result: { outcome: "admitted" } });
      const [job] = await readOwnedPlanJobs(projectId);
      // The reader measures the network on page 2; the tap's mark on page 1 is unreadable, so the tap is left uncertain.
      const dispatch = await runOwnedPlanDispatch(ui, owner, projectId, {
        itemAnswers: { [job.id]: { items: { [PVC]: { quantity: 27.4, unit: "m", page: 2 },
          [ROBINET]: { uncertain: "QUALIFIER_UNREADABLE", text: "Repère du robinet illisible sur la page 1.", page: 1 } } } },
        // The DPGF's quantities under both writings, its code and its file; the item's label and the plans' own text, found.
        promptMarkers: [PVC, "(fictif)", "13.7", "13,7", "15.3", "15,3", PVC_CODE, "dpgf-c6"],
      });
      expect(dispatch.calls.map((call) => call.jobId)).toEqual([job.id]);
      // What the reader was sent: the two items, never the DPGF's quantity, its code or its file, in the prompt or in a
      // piece. The label is found in the prompt and the plan's own text in its pieces, so a marker sent would be found too.
      const [call] = dispatch.calls;
      expect(call.pieceError).toBeUndefined();
      expect(call.requested?.map((item) => item.label)).toEqual([PVC, ROBINET]);
      expect(JSON.stringify(call.requested)).not.toMatch(/quantit|reference|C6\.1/i);
      expect(call.promptMarkers).toEqual([PVC]);
      expect(call.pieceMarkers).toEqual(["(fictif)"]);
      // The plan in PDF and, of the dossier's CCTP, its prescription as text (M653-02): the DPGF is never a file of the reading.
      expect(call.files.map((file) => file.mimeType).sort()).toEqual(["application/pdf", "text/plain"]);
      const readings = await readOwnedItemReadings(owner, projectId);
      expect(readings.map(({ label, state }) => [label, state]).sort()).toEqual([[PVC, "measured"], [ROBINET, "uncertain"]].sort());
      const observation = readings.find(({ label }) => label === PVC)!.readings[0].answer?.observations;
      expect(observation).toEqual([expect.objectContaining({ page: 2, quantity: 27.4, unit: "m" })]);

      const address = `/dashboard/affaires/${projectId}/takeoff`;
      const row = (label: string) => ui.screen.getByTestId(`poste-${ids[label]}`);
      await ui.browser.setViewport({ width: 1440, height: 900 });
      await ui.app.open(address);
      await expect(row(PVC)).toContainText("13,7 ml de plus");
      const compared = (gap: string, planned: string) => [
        { [COLUMNS[0]]: { text: "27,4 ml", links: ["Voir page 2"] }, [COLUMNS[1]]: { text: `${PVC_CODE} · ${planned}`, links: [] },
          [COLUMNS[2]]: { text: gap, links: ["Examiner l’écart"] }, [COLUMNS[3]]: { text: "—", links: [] } },
        { [COLUMNS[0]]: { text: "À vérifier", links: [] }, [COLUMNS[1]]: { text: "C6.2 · 4 u", links: [] },
          [COLUMNS[2]]: { text: "—", links: [] }, [COLUMNS[3]]: { text: "—", links: [] } },
      ];
      // Nothing is retained yet: « Décision » says each line is still to decide.
      const expectUndecided = async () => {
        for (const label of [PVC, ROBINET]) {
          await expect(row(label).getByRole("cell", "À décider", { exact: true })).toBeVisible();
        }
      };
      const openProof = async () => {
        await row(PVC).getByRole("link", `Voir page 2 : « ${PVC} »`, { exact: true }).click();
        await expect(ui.browser).toHaveURL(new RegExp(`[?&]ligne=${ids[PVC]}(?:&|$)`));
        expect(new URL(await ui.browser.url()).searchParams.get("feuille")).toBe("2");
        await expect(ui.screen.getByLabel("reseau.pdf · page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
      };
      const first = await comparisonCells(ui, [ids[PVC], ids[ROBINET]]);
      expect(first).toEqual(compared("13,7 ml de plus · +100 %", "13,7 ml"));
      await expectUndecided();
      // The quantity an acceptance would retain is out of line with the DPGF too: said apart, under its own name.
      // Read where the width puts it: in « Motifs », or under the designation once « Motifs » has folded.
      await expect(row(PVC).getByText("Quantité à retenir : écart à la DPGF à vérifier (13,7 ml de plus · +100 %)",
        { exact: false, visible: true }).first()).toBeVisible();

      // A reload shows the same values.
      await ui.browser.reload();
      await expect(row(PVC)).toContainText("13,7 ml de plus");
      expect(await comparisonCells(ui, [ids[PVC], ids[ROBINET]])).toEqual(first);

      // « Voir page 2 » opens the proof of the reading on its page, in the workshop.
      await openProof();
      // « Examiner l’écart » opens the item's detail: the same three quantities.
      await ui.app.open(address);
      await row(PVC).getByRole("link", `Examiner l’écart de « ${PVC} »`, { exact: true }).click();
      // The figures are in view under the quantity being decided, each beside its term.
      await expect(await posteFigure(ui.browser, "Mesuré sur plan")).toBeVisible();
      await expect(await posteFigure(ui.browser, "Mesuré sur plan")).toHaveText("27,4 ml");
      await expect(await posteFigure(ui.browser, "Prévu à la DPGF")).toHaveText(`13,7 ml (réf. ${PVC_CODE})`);
      await expect(await posteFigure(ui.browser, "Écart")).toHaveText("13,7 ml de plus · +100 %");

      // The estimator maps the import's index B column (15,3 m) on screen and accepts the list's next revision: the same
      // items, the gap moves, the reading and its proof stay.
      const answersBefore = await querySql(`select string_agg(id::text || ':' || outcome, ',' order by id)
        from public.takeoff_item_answers where project_id = '${projectId}';`);
      await remapQuantityOnScreen(ui, importId);
      expect(await acceptDpgfList(ui, projectId)).toEqual([]);
      expect(await itemIdsByLabel(projectId)).toEqual(ids);
      expect(await querySql(`select string_agg(id::text || ':' || outcome, ',' order by id)
        from public.takeoff_item_answers where project_id = '${projectId}';`)).toEqual(answersBefore);
      await ui.app.open(address);
      await expect(row(PVC)).toContainText("12,1 ml de plus");
      expect(await comparisonCells(ui, [ids[PVC], ids[ROBINET]])).toEqual(compared("12,1 ml de plus · +79,08 %", "15,3 ml"));
      await expectUndecided();
      await openProof();

      // The member retains the reading despite the gap: the reading and the gap stay on screen, beside what is retained.
      await ui.app.open(address);
      await row(PVC).getByRole("link", `Examiner l’écart de « ${PVC} »`, { exact: true }).click();
      await expect(await posteFigure(ui.browser, "Écart")).toHaveText("12,1 ml de plus · +79,08 %");
      // « Détails du poste » lies over the window: closed before its command.
      await closePosteDetails(ui.browser);
      await ui.screen.getByRole("button", "Retenir cette mesure", { exact: true }).click();
      const dialog = ui.screen.getByRole("dialog", "Retenir cette mesure", { exact: true });
      await dialog.getByRole("checkbox", /écart/).check();
      for (const required of await dialog.getByRole("checkbox").all()) await required.check();
      await dialog.getByRole("button", "Retenir cette mesure", { exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(await posteFigure(ui.browser, "Quantité retenue")).toHaveText("27,4 ml");
      await expect(await posteFigure(ui.browser, "Mesuré sur plan")).toHaveText("27,4 ml");
      await expect(await posteFigure(ui.browser, "Écart")).toHaveText("12,1 ml de plus · +79,08 %");
      // « J’ai vérifié l’écart » settled it: the gap beside the figure is still said, no longer an alert (N60).
      await expect(ui.screen.getByTestId("poste-detail-ecart")).toHaveText("Écart · 12,1 ml de plus · +79,08 %");
      await expect(ui.screen.getByTestId("poste-detail-ecart")).not.toHaveAttribute("data-variant", "warning");
      await ui.app.open(address);
      await expect(row(PVC)).toContainText("Accepté");
      const decided = await comparisonCells(ui, [ids[PVC]]);
      expect(decided).toEqual([{ ...compared("12,1 ml de plus · +79,08 %", "15,3 ml")[0], [COLUMNS[3]]: { text: "27,4 ml", links: [] } }]);
      await recordEvidence(ui.army, "C6-mesurer-puis-comparer", { projectId, job: job.id, promptMarkers: call.promptMarkers,
        pieceMarkers: call.pieceMarkers, first, decided });
    } finally {
      await deactivateOwnedItemListOrder();
      await deactivateOwnedPlanDispatch();
    }
  });
