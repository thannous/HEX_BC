import { recordEvidence } from "../critical/fixtures";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { acceptElsewhere, seedPublishedItemTable } from "./item-table-support";
import { describe, expect, nativeTest as test } from "./native-ui";

// « Supprimer ce poste » (issue #1190), on the owned stack: an affaire whose list of postes added by hand was read on one
// plan and published (item-table-support.ts). A poste whose quantity was retained stays, with the reason said in the
// confirmation; another one is removed from its detail, which then shows the next poste, never an empty screen. The list
// gets a revision « item_removed » and the journal of removals keeps it. Fictional values; no AI call, no e-mail.

const options = { session: "army", trace: "off" as const, tags: ["critical", "local"], timeout: 180_000 };
const LABELS = ["Lavabo (fictif)", "Vanne DN32 (fictive)", "Siphon de sol (fictif)"];

describe("Supprimer un poste ajouté à la main", () => {
  test("POSTE-SUPPR01 refuse un poste retenu et supprime un poste ajouté par erreur depuis son détail", options, async ({ ui }) => {
    const { app, screen, army } = ui;
    const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "PSUPPR" });
    const seeded = await seedPublishedItemTable(owner, { name: `${army.runPrefix}-POSTE-SUPPR`, labels: LABELS,
      answers: ["measured", "measured", "not_found"] });
    const [retained, mistaken, next] = seeded.itemIds;
    // The seeded list is written without its keys' register; a list the application records always has it, and the
    // list's next revision checks every entry against it (as poste-send-support.ts restores it).
    await querySql(`insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind,
      accepted_in_revision, accepted_by)
      select tenant_id, project_id, source_key, item_id, 'origin', 1, '${owner.userId}'
      from public.takeoff_list_revision_entries where project_id = '${seeded.projectId}';`);
    await acceptElsewhere(owner, seeded.projectId, retained);
    const evidence = screen.getByRole("complementary", "Preuve et décisions du poste", { exact: true });
    // « Supprimer ce poste » is in the window's « Actions du poste » menu (⋯).
    const removeButton = { click: async () => {
      await screen.getByRole("button", "Actions du poste", { exact: true }).click();
      await screen.getByRole("menuitem", "Supprimer ce poste", { exact: true }).click();
    } };
    const confirmation = screen.getByRole("alertdialog", "Supprimer ce poste ?", { exact: true });
    const detailOf = (itemId: string) => `/dashboard/affaires/${seeded.projectId}/takeoff?posteLimit=25&poste=${itemId}`;

    // 1. A poste whose quantity is retained: the confirmation says why it stays and offers no removal.
    await app.open(detailOf(retained));
    await expect(evidence.getByRole("heading", LABELS[0], { exact: true })).toBeVisible();
    await removeButton.click();
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByText("Retirez d’abord la quantité retenue.", { exact: true })).toBeVisible();
    await expect(confirmation.getByRole("button", "Supprimer", { exact: true })).toBeDisabled();
    await confirmation.getByRole("button", "Garder ce poste", { exact: true }).click();
    await expect(confirmation).toHaveCount(0);

    // 2. A poste added by mistake: removed from its detail, which shows the next poste with the notice.
    await app.open(detailOf(mistaken));
    await expect(evidence.getByRole("heading", LABELS[1], { exact: true })).toBeVisible();
    await removeButton.click();
    await expect(confirmation.getByText("« Vanne DN32 (fictive) » sera retiré de la liste des postes.", { exact: false })).toBeVisible();
    await expect(confirmation.getByText("Aucun tracé ni repère n’est rattaché à ce poste.", { exact: true })).toBeVisible();
    const shot = await app.screenshot("poste-suppression-confirmation");
    await confirmation.getByRole("button", "Supprimer", { exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(screen.getByText("Poste « Vanne DN32 (fictive) » supprimé.", { exact: true })).toBeVisible();
    await expect(evidence.getByRole("heading", LABELS[2], { exact: true })).toBeVisible();
    expect(new URL(await ui.browser.url()).searchParams.get("poste")).toBe(next);

    // 3. What the database kept: a new revision without the poste, the removal in its journal, the poste gone.
    const stored = JSON.parse((await querySql(`select jsonb_build_object(
      'revisions', (select jsonb_agg(jsonb_build_array(revision, cause, item_count) order by revision)
        from public.takeoff_list_revisions where project_id = '${seeded.projectId}'),
      'removals', (select jsonb_agg(jsonb_build_array(item_id, revision, label, traces_removed, marks_removed))
        from public.takeoff_list_item_removals where project_id = '${seeded.projectId}'))::text;`)).at(-1)!) as {
      revisions: Array<[number, string, number]>; removals: Array<[string, number, string, number, number]> };
    expect(stored.revisions).toEqual([[1, "item_added", 3], [2, "item_removed", 2]]);
    expect(stored.removals).toEqual([[mistaken, 2, LABELS[1], 0, 0]]);
    const gone = await ui.request.get(`/api/affaires/${seeded.projectId}/takeoff/manual-postes/${mistaken}`, { failOnStatusCode: false });
    expect(gone.status()).toBe(404);
    await recordEvidence(army, "POSTE-SUPPR01", { projectId: seeded.projectId, stored, screenshot: shot });
  });
});
