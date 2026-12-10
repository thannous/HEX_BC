import { createHash, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { buildPlanFileStoragePath } from "@/lib/takeoff/plan-file-display-name";
import { recordEvidence } from "../critical/fixtures";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest as test } from "./native-ui";
import { levelPdf } from "./reperage-plan-fixture";

describe("Plan de repérage des verticales", () => {
  test(
    "MVL03 cale deux feuilles et confirme uniquement au clic le repère du niveau supérieur",
    {
      session: "army",
      trace: "off",
      tags: ["critical", "local", "vertical-links"],
      timeout: 360000,
    },
    async ({ ui }) => {
      const { app, screen, browser, army } = ui;
      const password = "Army-MVL03-" + army.runPrefix.slice(-12) + "-fictif";
      const owner = await signUpDedicatedOwner(
        browser,
        app.baseUrl!,
        army.runPrefix,
        { tag: "MVL", password },
      );
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL!,
        auth = { persistSession: false, autoRefreshToken: false };
      const member = createClient(
        url,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { auth },
      );
      const service = createClient(
        url,
        process.env.SUPABASE_SERVICE_ROLE_KEY!,
        { auth },
      );
      const login = await member.auth.signInWithPassword({
        email: owner.email,
        password,
      });
      expect(login.error).toBeNull();
      const { tenantId, userId } = owner;
      const projectId = randomUUID(),
        planSetId = randomUUID();
      expect(
        (
          await service.from("estimate_projects").insert({
            id: projectId,
            tenant_id: tenantId,
            user_id: userId,
            name: army.runPrefix + "-MVL03",
          })
        ).error,
      ).toBeNull();
      (army.ownedTakeoffAffaires ??= []).push(projectId);
      expect(
        (
          await service.from("plan_sets").insert({
            id: planSetId,
            tenant_id: tenantId,
            project_id: projectId,
            name: "Plans de repérage fictifs",
          })
        ).error,
      ).toBeNull();
      (army.ownedPlanSets ??= []).push({ tenantId, projectId, planSetId });
      const sheets = await Promise.all(
        [false, true].map(async (upper) => {
          const fileId = randomUUID(),
            fileName = upper ? "Etage-haut.pdf" : "Etage-bas.pdf";
          const bytes = await levelPdf(upper);
          const hash = createHash("sha256").update(bytes).digest("hex");
          const path = buildPlanFileStoragePath({
            tenantId,
            setId: planSetId,
            fileId,
            fileName,
          });
          expect(
            (
              await service.storage
                .from("plan-files")
                .upload(path, bytes, { contentType: "application/pdf" })
            ).error,
          ).toBeNull();
          expect(
            (
              await service.from("plan_files").insert({
                id: fileId,
                tenant_id: tenantId,
                plan_set_id: planSetId,
                file_path: path,
                file_name: fileName,
                file_type: "application/pdf",
                file_size_bytes: bytes.length,
                file_hash: hash,
                page_count: 1,
              })
            ).error,
          ).toBeNull();
          return {
            source_kind: "plan_file",
            source_id: fileId,
            content_hash: hash,
            page: 1,
            document_name: fileName,
            plan_revision: null,
          };
        }),
      );
      const proposal = await service.rpc(
        "record_takeoff_level_reading_proposal",
        {
          p_project_id: projectId,
          p_actor_id: owner.userId,
          p_tenant_id: owner.tenantId,
          p_sheets: sheets,
          p_items: [],
        },
      );
      expect(proposal.error).toBeNull();
      const stack = await member.rpc("save_takeoff_level_stack", {
        p_project_id: projectId,
        p_expected_revision: 0,
        p_proposal_id: proposal.data.id,
        p_levels: sheets.map((sheet, i) => ({
          id: null,
          building: "",
          level: "R+" + (i + 1),
          rank: i,
          altitude_m: null,
          altitude_nature: "unknown",
          altitude_datum: null,
          altitude_source: "unknown",
          proof: null,
          plans: [
            {
              source_kind: sheet.source_kind,
              source_id: sheet.source_id,
              content_hash: sheet.content_hash,
              page: 1,
              zone: null,
              basis: "printed",
            },
          ],
        })),
      });
      expect(stack.error).toBeNull();
      const rubric = await member.rpc("save_takeoff_vertical_register", {
        p_project_id: projectId,
        p_expected_revision: 0,
        p_expected_stack_revision: 1,
        p_shafts: [],
        p_verticals: [
          {
            id: null,
            nature: "EU",
            number: "1",
            shaft: null,
            note: null,
            runs: [
              {
                id: null,
                bottom_level_id: stack.data.levels[0].id,
                top_level_id: stack.data.levels[1].id,
                crosses_top_slab: true,
                typed_height_m: null,
                extra_length_m: 0,
                extra_note: null,
                material: null,
                diameter: null,
              },
            ],
          },
        ],
      });
      expect(rubric.error).toBeNull();
      const path =
        "/dashboard/affaires/" +
        projectId +
        "/takeoff/liaisons-verticales/reperage";
      const open = () => app.open(path),
        high = () => screen.getByRole("button", /Etage-haut\.pdf/).click(),
        low = () => screen.getByRole("button", /Etage-bas\.pdf/).click();
      const marks = async () => {
        const { data, error } = await member
          .from("takeoff_vertical_marks")
          .select("level_id,x,y,origin")
          .eq("project_id", projectId)
          .order("origin");
        expect(error).toBeNull();
        return data!;
      };
      await open();
      await screen.getByRole("button", "Choisir comme référence").click();
      await expect(
        screen.getByRole("heading", "R+1 · Référence"),
      ).toBeVisible();
      await high();
      await screen.getByRole("button", "Proposer le calage").click();
      await expect(
        screen.getByRole("heading", "R+2 · Calage présumé — à valider"),
      ).toBeVisible();
      await expect(screen.getByTestId("repere-overlay")).toContainText(
        "présumé",
      );
      const presumed = await app.screenshot("MVL03-calage-presume");
      await screen.getByRole("button", "Valider le calage présumé").click();
      await expect(screen.getByRole("heading", "R+2 · Calé")).toBeVisible();
      const stored = await member
        .from("takeoff_page_calages")
        .select("tx,ty")
        .eq("project_id", projectId)
        .eq("source_id", sheets[1].source_id)
        .single();
      expect(stored.error).toBeNull();
      expect(Math.abs(stored.data!.tx + 30)).toBeLessThan(0.06);
      expect(Math.abs(stored.data!.ty - 20)).toBeLessThan(0.06);
      for (const button of ["Proposer le calage", "Retirer ce calage"]) {
        await screen.getByRole("button", button).click();
        await expect(screen.getByRole("alertdialog")).toBeVisible();
        await screen.getByRole("button", "Annuler").click();
        await expect(screen.getByRole("heading", "R+2 · Calé")).toBeVisible();
      }
      const toggle = screen.getByRole(
        "checkbox",
        "Niveau du dessous en transparence",
      );
      await toggle.click();
      await expect(screen.getByTestId("repere-overlay")).toBeHidden();
      await toggle.click();
      await expect(screen.getByTestId("repere-overlay")).toContainText("R+1");
      await low();
      await screen.getByRole("button", "EU.1", { exact: true }).click();
      await screen.getByTestId("repere-points").click();
      await expect(
        screen.getByText("EU.1 · repère confirmé", { exact: true }),
      ).toBeVisible();
      await high();
      await expect(screen.getByRole("button", "Confirmer ici")).toBeVisible();
      await open();
      await high();
      await expect(screen.getByRole("button", "Confirmer ici")).toBeVisible();
      expect((await marks()).length).toBe(1);
      await screen.getByRole("button", "Confirmer ici").click();
      await expect(screen.getByRole("button", "Confirmer ici")).toBeHidden();
      await open();
      const saved = await marks();
      expect(saved.map((m) => m.origin)).toEqual(["hand", "propagated"]);
      expect([saved[1].x, saved[1].y]).toEqual([saved[0].x, saved[0].y]);
      await expect(ui.locator('[aria-label="EU.1 confirmé"]')).toBeVisible();
      await high();
      await expect(ui.locator('[aria-label="EU.1 confirmé"]')).toBeVisible();
      const confirmed = await app.screenshot("MVL03-repere-confirme");
      await screen
        .getByRole("combobox", "Portée de la détection")
        .selectOption({ value: "all" });
      await screen.getByRole("button", "Détecter les verticales").click();
      const ep = screen.getByRole("checkbox", "Sélectionner EP.2");
      await expect(ep).toBeVisible();
      await expect(ep).not.toBeChecked();
      await expect(
        screen.getByRole("checkbox", "Sélectionner EV.3"),
      ).not.toBeChecked();
      expect(await marks()).toHaveLength(2);
      const detected = await app.screenshot("MVL03-detection-vide");
      await ep.click();
      await screen.getByRole("button", "Ajouter la sélection (1)").click();
      await expect(
        screen.getByRole("button", "EP.2", { exact: true }),
      ).toBeVisible();
      await expect(
        screen.getByRole("checkbox", "Sélectionner EV.3"),
      ).toBeVisible();
      await expect(
        screen.getByRole("checkbox", "Sélectionner EV.3"),
      ).not.toBeChecked();
      await screen.getByRole("checkbox", "Sélectionner EV.3").click();
      await screen.getByRole("button", "Agrandir le plan").click();
      await expect(screen.getByText("111 %", { exact: true })).toBeVisible();
      await screen.getByRole("button", "EU.1", { exact: true }).click();
      await screen.getByTestId("repere-points").click();
      await expect(screen.getByText("Repérage enregistré.", { exact: true })).toBeVisible();
      await expect(screen.getByText("111 %", { exact: true })).toBeVisible();
      await expect(screen.getByRole("checkbox", "Sélectionner EV.3")).toBeVisible();
      await expect(screen.getByRole("checkbox", "Sélectionner EV.3")).not.toBeChecked();
      await open();
      expect(
        (await marks()).filter((m) => m.origin === "detected"),
      ).toHaveLength(2);
      const detectedRegister = await member.rpc(
        "read_takeoff_vertical_register",
        { p_project_id: projectId },
      );
      expect(detectedRegister.error).toBeNull();
      const verticals = detectedRegister.data.verticals as {
        nature: string;
        runs: { extra_length_m: number; extra_note: string }[];
      }[];
      expect(verticals.map((v) => v.nature)).toEqual(["EU", "EP"]);
      expect(verticals[1].runs[0].extra_length_m).toBeCloseTo(0.79, 1);
      expect(verticals[1].runs[0].extra_note).toContain("2 coudes");
      await recordEvidence(army, "MVL03", {
        projectId,
        marks: saved.length,
        registeredDetection: verticals[1],
        screenshots: [presumed, confirmed, detected],
      });
    },
  );
});
