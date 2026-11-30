import { apiRequest, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { fictionalSendPlanPdf, seedItemSendAffaire } from "./poste-send-support";
import { describe, expect, nativeTest as test } from "./native-ui";

describe("Preuve d’un écart DPGF", () => {
  test("POSTE-ECART01 retrouve un écart de la section, sa preuve sur le plan et les filtres au retour",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 }, async ({ ui }) => {
      const { app, screen, browser, army } = ui;
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "PECART", calcPolicy: "absent" });
      const label = "Lavabo";
      const near = "Douche";
      const other = "Dalle";
      const labels = [label, near, other];
      // Fill the candidate limit to measure one authenticated read. The extra posts have no comparable reference.
      const catalogue = Array.from({ length: 997 }, (_, index) => `Poste fictif ${index + 1}`);
      const seeded = await seedItemSendAffaire(owner, {
        name: `${army.runPrefix}-ECART`, labels: [...labels, ...catalogue], dpgfLabels: labels,
        dpgfReferences: { [label]: "3.1.2" },
        referenceQuantities: { [label]: 1, [near]: 100, [other]: 1 },
        sectionPaths: { [label]: ["Plomberie", "Sanitaires"], [near]: ["Plomberie", "Sanitaires"], [other]: ["Gros œuvre"] },
        plans: [{ name: "sanitaires.pdf", pdf: await fictionalSendPlanPdf("Plan sanitaire"),
          measures: { [label]: { quantity: 3, page: 2 }, [near]: { quantity: 100.5, page: 2 }, [other]: { quantity: 3, page: 7 } } }],
      });
      const address = `/dashboard/affaires/${seeded.projectId}/takeoff`;
      await app.open(`${address}?postes=mesures`);
      await waitForHydration(browser);
      const filters = screen.getByRole("group", "Filtres des postes", { exact: true });
      const section = filters.getByRole("combobox", "Section", { exact: true });
      const gap = filters.getByRole("combobox", "Écart DPGF", { exact: true });
      const table = screen.getByRole("table", "Postes du métré", { exact: true });
      const detail = screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true });
      await expect(table).toBeVisible();

      const timing = await browser.evaluate(async (projectId) => {
        const start = performance.now();
        const response = await fetch(`/api/affaires/${projectId}/takeoff/items?gap=review`, { cache: "no-store" });
        const payload = await response.json();
        return { durationMs: Math.round(performance.now() - start), status: response.status,
          candidates: payload.data?.list?.itemCount ?? null, matches: payload.data?.page?.total ?? null,
          errorCode: payload.error?.code ?? null };
      }, seeded.projectId);
      await recordEvidence(army, "POSTE-ECART01-items-timing", timing);
      expect(timing).toMatchObject({ status: 200, candidates: 1_000, matches: 2 });

      await section.selectOption({ label: "Plomberie (2)" });
      await expect(browser).toHaveURL(/[?&]posteSection=Plomberie(?:&|$)/);
      await gap.selectOption({ label: "À vérifier (> 1 %)" });
      await expect(table.getByRole("row")).toHaveCount(2);
      await detail.click();

      const evidence = screen.getByRole("complementary", "Preuve et décisions du poste", { exact: true });
      await expect(evidence.getByText("Référence DPGF : 1 u (réf. 3.1.2)", { exact: true })).toBeVisible();
      await expect(evidence.getByText("Observé : 3 u", { exact: true })).toBeVisible();
      await expect(evidence.getByText("Retenu : —", { exact: true })).toBeVisible();
      await expect(evidence.getByText("Écart : +2 u (+200 %) · à vérifier", { exact: true })).toBeVisible();
      await expect(screen.getByRole("img", "sanitaires.pdf, page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
      const query = async () => new URL(await browser.url()).searchParams;
      expect((await query()).get("poste")).toBe(seeded.items[label]);
      expect((await query()).get("posteGap")).toBe("review");
      expect((await query()).get("posteSection")).toBe("Plomberie");

      const frozen = await apiRequest(browser, "POST", `/api/affaires/${seeded.projectId}/takeoff/items/selection`, {
        command_version: 1, scope: { kind: "affaire" },
        selection: { kind: "filter", filter: { gap: "review", sections: ["Plomberie"] } },
      });
      expect(frozen.status).toBe(200);
      expect(frozen.body).toMatchObject({ ok: true, data: { count: 1, items: [{ itemId: seeded.items[label] }] } });

      await screen.getByRole("button", "Revenir aux postes", { exact: true }).click();
      await expect(table.getByRole("row")).toHaveCount(2);
      await expect(detail).toBeVisible();
      expect((await query()).get("poste")).toBeNull();
      expect((await query()).get("posteGap")).toBe("review");
      expect((await query()).get("posteSection")).toBe("Plomberie");
    });
});
