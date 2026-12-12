import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { atelierPdf } from "./metre-gestes/atelier";
import { pilot } from "./metre-gestes/pilot";
import { describe, nativeTest as test } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";

describe("Laboratoire des gestes du métreur", () => {
  test(
    "METLAB01 annote, reprend et retrouve son tracé sans retenir de quantité",
    {
      session: "army",
      trace: "off",
      tags: ["critical", "local"],
      timeout: 420_000,
    },
    async ({ ui }) => {
      const owner = await signUpDedicatedOwner(ui.browser, ui.app.baseUrl!, ui.army.runPrefix, { tag: "METLAB" });
      const labels = ["Eau froide DN 32", "Eau chaude DN 25"];
      const measure = { quantity: null, page: null, outcome: "uncertain" as const };
      const seed = await seedItemSendAffaire(owner, {
        name: ui.army.runPrefix + "-ATELIER",
        labels,
        unit: "m",
        plans: [
          { name: "Atelier-du-Parc.pdf", pdf: await atelierPdf(), measures: { [labels[0]]: measure, [labels[1]]: measure } },
        ],
      });
      const plan = seed.plans[0];
      const items = labels.map((label) => seed.items[label]);
      await pilot(ui, {
        projectId: seed.projectId,
        items,
        url: (item, page) =>
          `/dashboard/affaires/${seed.projectId}/takeoff?postePlan=${plan.fileId}&poste=${items[item]}&plan=${plan.fileId}&lecture=${plan.jobId}&page=${page}`,
      });
    },
  );
});
