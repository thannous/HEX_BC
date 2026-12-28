import { recordEvidence } from "../critical/fixtures";
import { describe, expect, nativeTest, type NativeUi } from "./native-ui";
import { fictionalSendPlanPdf, seedItemSendAffaire } from "./poste-send-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";

const lot = "Réseaux hydrauliques de chauffage et rafraîchissement – distribution secondaire des locaux techniques";
const room = "Bureaux";
const isolated = "Raccord isolé";
const missing = "Retour d’eau glacée – source absente";
const ref = "CVC_DISTRIBUTION_SECONDAIRE_CHAUFFAGE_PLAFONDS_BATIMENTNORD_NIVEAU2_TRAVEE06_DN125";
const label = "Canalisation cuivre calorifugée du local technique vers les bureaux et salles de réunion de l’aile nord";
const sheet = "EXE-CVC-LOT17-BATIMENTNORD-RESEAUXSECONDAIRES-PLAFONDS-COUPESDETAILS-NIVEAU02-ZONE";
const cases = {
  demo: { labels: ["Gaine", "Tube"], name: "Les Chênes", lot: "Ventilation", plans: ["A-RDC.pdf", "B-Etage.pdf"] },
  worst: {
    labels: [
      ref,
      label,
      "É",
      "吹出口 1",
      missing,
      ...Array.from({ length: 45 }, (_, i) => "Boucle de chauffage n° " + (i + 1)),
      isolated,
    ],
    name: "Réhabilitation énergétique du groupe scolaire Simone Veil et des annexes publiques de la rive gauche · tranche conditionnelle 02",
    lot,
    plans: [sheet + "-01-A.pdf", sheet + "-02-B.pdf"],
  },
};

async function metrics(browser: NativeUi["browser"]) {
  return browser.evaluate(() => {
    const row = document.querySelector("main table[data-register] tbody tr:not(:has(th[scope=rowgroup]))");
    const panel = document.querySelector("main [data-slot='key-figure']")?.parentElement;
    const overflow = (element: Element | null | undefined) =>
      element ? Math.max(0, element.scrollWidth - element.clientWidth) : 0;
    return {
      pageOverflow: overflow(document.documentElement),
      panelOverflow: overflow(panel),
      registerOverflow: overflow(row?.closest("table")?.parentElement),
      planHeight: Math.floor(document.querySelector('[data-testid="poste-detail-plan"]')?.getBoundingClientRect().height ?? 0),
      rowHeight: Math.round(row?.getBoundingClientRect().height ?? 0),
      labelWidth: Math.round(row?.querySelector("th")?.getBoundingClientRect().width ?? 0),
    };
  });
}

describe("Métré et longueurs des libellés", () => {
  nativeTest(
    "ATELIER-LAYOUT01 conserve les filtres et les mesures aux largeurs de lecture",
    {
      session: "army",
      tags: ["critical", "local"],
      trace: "off",
      timeout: 140_000,
    },
    async ({ ui: { army, browser, app, screen } }) => {
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "LAYOUT" });
      const report: unknown[] = [];
      for (const mode of ["demo", "worst"] as const) {
        const data = cases[mode],
          worst = mode === "worst";
        const { labels } = data;
        const seed = await seedItemSendAffaire(owner, {
          name: army.runPrefix + " " + data.name,
          labels,
          dpgfLabels: labels,
          unit: "m",
          referenceQuantities: Object.fromEntries(labels.map((label, i) => [label, worst && i === 0 ? 122501.255 : 100])),
          sectionPaths: Object.fromEntries(labels.map((label) => [label, [label === isolated ? room : data.lot]])),
          plans: await Promise.all(
            data.plans.map(async (name, index) => ({
              name,
              pdf: await fictionalSendPlanPdf(index ? "Etage" : "RDC"),
              revision: index ? "B" : "A",
              measures: Object.fromEntries(
                labels
                  .filter((label) => label !== missing)
                  .map((label, i) => [
                    label,
                    {
                      quantity: worst && i === 0 ? (index ? 54890.253 : 72104.733) : label === isolated ? 50 : index ? 45 : 60,
                      page: index ? 7 : 2,
                    },
                  ]),
              ),
            })),
          ),
        });
        (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, planSetId: seed.planSetId, projectId: seed.projectId });
        const path = "/dashboard/affaires/" + seed.projectId + "/takeoff?revue=affaire";
        const shot = async (name: string) => {
          const stats = await metrics(browser);
          report.push({ name, stats, shot: await app.screenshot(name) });
          expect(stats.pageOverflow).toBeLessThan(2);
          expect(stats.registerOverflow).toBeLessThan(2);
          expect(stats.panelOverflow).toBeLessThan(2);
          return stats;
        };
        for (const width of [1280, 320, 2560, 640]) {
          await browser.setViewport({ width, height: width === 640 ? 400 : width === 2560 ? 1160 : 800 });
          await app.open(path);
          await expect(screen.getByRole("table", "Quantités par lot et poste")).toBeVisible();
          const review = await shot(mode + "-revue-" + width);
          expect(review.labelWidth).toBeGreaterThan(150);
          await screen.getByRole("button", "Ouvrir le prochain poste à décider", { exact: true }).click();
          await expect(screen.getByRole("img", data.plans[0] + ", page 2", { exact: true })).toBeVisible();
          const atelier = await shot(mode + "-atelier-" + width);
          if (width === 640) expect(atelier.planHeight).toBeGreaterThan(96);
          const panel = screen.getByRole("button", "Poste sélectionné", { exact: true });
          if ((await panel.getAttribute("aria-expanded")) === "false") await panel.click();
          const detail = await shot(mode + "-poste-" + width);
          // Where the register is docked, one long drawing reference must not hide the rest of the list.
          if (width >= 1280) {
            expect(detail.labelWidth).toBeGreaterThan(150);
            expect(detail.rowHeight).toBeLessThan(320);
          }
        }
        if (worst) {
          await browser.setViewport({ width: 320, height: 800 });
          await app.open(path);
          await screen.getByRole("button", "Suivant", { exact: true }).click();
          await expect(screen.getByText("51–51 sur 51")).toBeVisible();
          await app.open(path + "&posteSection=" + room);
          await expect(screen.getByRole("table", "Quantités par lot et poste")).toBeVisible();
          await shot(mode + "-one-320");
          await screen.getByLabel("Quantités", { exact: true }).selectOption({ label: "Écarts à arbitrer" });
          // The post measures what its DPGF plans: no gap to settle, said apart from « nothing to compare with ».
          await expect(screen.getByText("Aucun écart à arbitrer pour ces filtres.")).toBeVisible();
          await shot(mode + "-empty-320");
        }
      }
      await recordEvidence(army, "LAYOUT", { report });
    },
  );
});
