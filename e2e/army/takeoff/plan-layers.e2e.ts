import { randomUUID } from "node:crypto";
import { PDFDocument, rgb, StandardFonts } from "pdf-lib";

import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import {
  VECTOR_PERSISTENCE_SCHEMA_VERSION,
  type VectorItemRecord,
  type VectorPageRecord,
} from "@/lib/takeoff/vectors/persistence";
import { ROOM_OUTLINE_GROUP_ID } from "@/lib/takeoff/vectors/room-outlines";

import { apiRequest, recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest as test } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";

const SHEET = { width: 595, height: 842 } as const;
const exact = { exact: true } as const;

async function multiPostePlanPdf() {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= 9; page += 1) {
    const sheet = document.addPage([SHEET.width, SHEET.height]);
    sheet.drawText(`Plan multi-postes fictif - page ${page}`, { x: 60, y: 790, size: 14, font });
    sheet.drawRectangle({ x: 80, y: 420, width: 220, height: 180, borderWidth: 1, borderColor: rgb(0, 0, 0) });
    sheet.drawLine({ start: { x: 80, y: 300 }, end: { x: 340, y: 300 }, thickness: 1, color: rgb(0, 0, 0) });
  }
  return Buffer.from(await document.save());
}

describe("Calques du plan multi-postes", () => {
  test(
    "CALQUES01 affiche les calques multi-postes et les pièces mesurées en lecture seule, filtre/isole un poste voisin et l’ouvre sur la même feuille",
    { session: "army", trace: "off", tags: ["critical", "local"], timeout: 240_000 },
    async ({ ui }) => {
      const { app, army } = ui;
      const owner = await signUpDedicatedOwner(ui.browser, app.baseUrl!, army.runPrefix, { tag: "CALQUES" });

      const cloisonsLabel = "Cloisons BA13";
      const carrelageLabel = "Carrelage sol";
      const peintureLabel = "Peinture murale";

      const vectorPageId = randomUUID();
      const roomItemId = randomUUID();
      const widthM = pointsToMetres(SHEET.width, 100);
      const heightM = pointsToMetres(SHEET.height, 100);

      const reading: VectorPageRecord = {
        schema_version: VECTOR_PERSISTENCE_SCHEMA_VERSION,
        reading_version: 1,
        mode: "colours",
        size_pt: [SHEET.width, SHEET.height],
        rotate: 0,
        location: { level: null, zone: null, source: null },
        scale: {
          status: "verified",
          denominator: 100,
          reason: null,
          cartouche: null,
          format: { cartouche: null, page_mm: [210, 297], matches: true },
          cotes: [],
          calibration: null,
        },
        legend: [],
        detection: null,
        groups: [],
        groups_total: 0,
        labels: null,
        surfaces: [],
      };

      const roomRecord: VectorItemRecord = {
        item: {
          designation: "Séjour",
          category: "Surfaces",
          quantity: 24,
          unit: "m2",
          confidence: 0.95,
          evidence: "Pièce mesurée fictive",
        },
        geometry: {
          schema_version: VECTOR_PERSISTENCE_SCHEMA_VERSION,
          kind: "surface",
          network: null,
          material: null,
          dn: null,
          zone: null,
          level: null,
          groups: [ROOM_OUTLINE_GROUP_ID],
          segments_m: [],
          polygon_m: [
            widthM * 0.15,
            heightM * 0.25,
            widthM * 0.55,
            heightM * 0.25,
            widthM * 0.55,
            heightM * 0.5,
            widthM * 0.15,
            heightM * 0.5,
          ],
          holes_m: [],
          length_m: null,
          area_m2: 24,
          transform: null,
        },
        doubts: [],
      };

      const seeded = await seedItemSendAffaire(owner, {
        name: `${army.runPrefix}-CALQUES`,
        labels: [cloisonsLabel, carrelageLabel, peintureLabel],
        unit: "m",
        itemUnits: { [cloisonsLabel]: "m", [carrelageLabel]: "m2", [peintureLabel]: "m" },
        plans: [
          {
            name: "plan-etage-fictif.pdf",
            pdf: await multiPostePlanPdf(),
            measures: {
              [cloisonsLabel]: { quantity: 10, page: 2, outcome: "measured" },
              [carrelageLabel]: { quantity: 18, page: 2, outcome: "measured" },
              [peintureLabel]: { quantity: 12, page: 2, outcome: "measured" },
            },
            vectorSurfaces: [
              {
                page: 2,
                pageId: vectorPageId,
                vectorId: roomItemId,
                reading,
                record: roomRecord,
              },
            ],
          },
        ],
      });

      // Mark the seeded room outline active with room_outline_proposal metadata, as saved room outlines are.
      await querySql(
        `update public.takeoff_items
         set is_excluded = false,
             exclusion_reason = null,
             metadata = '{"source":"room_outline_proposal","finish_tag":"Parquet"}'::jsonb
         where id = '${roomItemId}';`,
      );

      const plan = seeded.plans[0]!;
      const cloisonsId = seeded.items[cloisonsLabel]!;
      const carrelageId = seeded.items[carrelageLabel]!;
      const peintureId = seeded.items[peintureLabel]!;

      const detailUrl =
        `/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${cloisonsId}`
        + `&plan=${plan.fileId}&lecture=${plan.jobId}&page=2`;
      // « Déjà pris » reads the sheet as soon as the detail opens. Write the fixture
      // on the same origin first, so that read cannot precede the three traces.
      await ui.browser.goto("/api/health", { waitUntil: "domcontentloaded" });

      // Seed hand-drawn traces for all three postes on page 2 through the real plan-traces command route.
      const seedTraces = await apiRequest<{ ok: boolean; data?: { outcome: string } }>(
        ui.browser,
        "POST",
        `/api/affaires/${seeded.projectId}/takeoff/plan-traces`,
        {
          command_version: 1,
          intent_key: randomUUID(),
          seen_revision: 0,
          page: {
            plan_logical_id: plan.fileId,
            plan_file_id: plan.fileId,
            plan_generation: "generation-fictive-1",
            plan_content_sha256: plan.digest,
            page: 2,
            geometry: {
              version: 1,
              view_box: [0, 0, SHEET.width, SHEET.height],
              rotation: 0,
              user_unit: 1,
              width: SHEET.width,
              height: SHEET.height,
            },
          },
          gestures: [
            {
              type: "add",
              id: randomUUID(),
              item_id: cloisonsId,
              kind: "length",
              origin: "hand",
              points: [
                { x: 0.12, y: 0.65 },
                { x: 0.42, y: 0.65 },
              ],
            },
            {
              type: "add",
              id: randomUUID(),
              item_id: carrelageId,
              kind: "surface",
              origin: "hand",
              points: [
                { x: 0.58, y: 0.25 },
                { x: 0.85, y: 0.25 },
                { x: 0.85, y: 0.5 },
                { x: 0.58, y: 0.5 },
              ],
            },
            {
              type: "add",
              id: randomUUID(),
              item_id: peintureId,
              kind: "length",
              origin: "hand",
              points: [
                { x: 0.12, y: 0.78 },
                { x: 0.52, y: 0.78 },
              ],
            },
          ],
        },
      );
      expect(seedTraces.status).toBe(200);
      expect(seedTraces.body.data?.outcome).toBe("applied");

      await app.open(detailUrl);
      await waitForHydration(ui.browser);
      const detail = ui.locator('[data-testid="poste-detail"]');
      // « Calques du plan » is a button on the plan, at the bottom left of its free part (no longer a window of the rail).
      const layersButton = detail.getByRole("region", "Plan du poste", exact).getByRole("button", "Calques du plan", exact);
      await expect(layersButton).toBeVisible({ timeout: 60_000 });

      // Default sober state: no overlay mounted.
      await expect(detail.getByTestId("plan-layers-overlay")).toHaveCount(0);

      // Open the « Calques du plan » card, above its button.
      await layersButton.click();
      const panel = ui.locator('[data-testid="poste-detail-calques-carte"] [data-testid="plan-layers-panel"]');
      await expect(panel).toBeVisible({ timeout: 30_000 });
      await expect(panel).toContainText(carrelageLabel);
      await expect(panel).toContainText(peintureLabel);
      await expect(panel).not.toContainText(cloisonsLabel);

      // Enable sibling postes and rooms overlays.
      await panel.getByRole("checkbox", "Autres postes de la feuille", exact).click();
      const overlay = detail.getByTestId("plan-layers-overlay");
      await expect(overlay).toBeVisible();
      await expect(
        ui.locator(`[data-testid="plan-layers-overlay"] [data-item-id="${carrelageId}"][data-layer-kind="surface"]`),
      ).toHaveCount(1);
      await expect(
        ui.locator(`[data-testid="plan-layers-overlay"] [data-item-id="${peintureId}"][data-layer-kind="length"]`),
      ).toHaveCount(1);
      await expect(ui.locator(`[data-testid="plan-layers-overlay"] [data-item-id="${cloisonsId}"]`)).toHaveCount(0);

      // Verify pointer-events: none so active plan interaction is never intercepted.
      const pointerEvents = await ui.browser.evaluate(
        () => getComputedStyle(document.querySelector('[data-testid="plan-layers-overlay"]')!).pointerEvents,
      );
      expect(pointerEvents).toBe("none");

      // Enable measured rooms overlay.
      await panel.getByRole("checkbox", "Pièces mesurées", exact).click();
      await expect(
        ui.locator(`[data-testid="plan-layers-overlay"] [data-room-id="${roomItemId}"][data-layer-kind="room"]`),
      ).toHaveCount(1);
      await expect(overlay).toContainText("Séjour · Parquet");

      // Toggle « Longueurs » off -> Peinture murale disappears while Carrelage sol stays.
      await panel.getByRole("checkbox", "Longueurs", exact).click();
      await expect(ui.locator(`[data-testid="plan-layers-overlay"] [data-item-id="${peintureId}"]`)).toHaveCount(0);
      await expect(ui.locator(`[data-testid="plan-layers-overlay"] [data-item-id="${carrelageId}"]`)).toHaveCount(1);
      await panel.getByRole("checkbox", "Longueurs", exact).click();
      await expect(ui.locator(`[data-testid="plan-layers-overlay"] [data-item-id="${peintureId}"]`)).toHaveCount(1);

      const activeShot = await app.screenshot("plan-layers-active");

      // Open Carrelage sol from the layer panel -> stays on the same sheet & page.
      await panel.getByRole("button", `Ouvrir ${carrelageLabel}`, exact).click();
      await expect(panel).toContainText(cloisonsLabel, { timeout: 30_000 });
      await expect(panel).not.toContainText(carrelageLabel);
      const currentHref = await ui.browser.evaluate(() => window.location.href);
      expect(currentHref).toContain(`poste=${carrelageId}`);
      expect(currentHref).toContain(`plan=${plan.fileId}`);
      expect(currentHref).toContain("page=2");

      await recordEvidence(army, "CALQUES01", {
        projectId: seeded.projectId,
        planFileId: plan.fileId,
        screenshot: activeShot,
      });
    },
  );
});
