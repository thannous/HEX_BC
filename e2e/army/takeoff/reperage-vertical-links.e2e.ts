import { createClient } from "@supabase/supabase-js";
import { recordEvidence } from "../critical/fixtures";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { describe, expect, nativeTest as test } from "./native-ui";
import { seedItemSendAffaire } from "./poste-send-support";
import { levelPdf } from "./reperage-plan-fixture";

describe("Plan de repérage des verticales", () => {
  test(
    "MVL03 cale deux feuilles et confirme uniquement au clic le repère du niveau supérieur",
    { session: "army", trace: "off", tags: ["critical", "local", "vertical-links"], timeout: 360000 },
    async ({ ui }) => {
      const { app, screen, browser, army } = ui;
      const password = "Army-MVL03-" + army.runPrefix.slice(-12) + "-fictif";
      const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "MVL", password });
      const plans = await Promise.all(
        [false, true].map(async (upper) => ({
          name: upper ? "Etage-haut.pdf" : "Etage-bas.pdf",
          pdf: await levelPdf(upper),
          pageCount: 1,
          measures: { "Conduite fictive": { quantity: null, page: null, outcome: "uncertain" as const } },
        })),
      );
      const { projectId, plans: files } = await seedItemSendAffaire(owner, {
        name: army.runPrefix + "-MVL03",
        labels: ["Conduite fictive"],
        pages: [1],
        plans,
      });
      const url = process.env.NEXT_PUBLIC_SUPABASE_URL!,
        auth = { persistSession: false, autoRefreshToken: false };
      const member = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth });
      const service = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth });
      const login = await member.auth.signInWithPassword({ email: owner.email, password });
      expect(login.error).toBeNull();
      const sheets = files.map((f) => ({
        source_kind: "plan_file",
        source_id: f.fileId,
        content_hash: f.digest,
        page: 1,
        document_name: f.name,
        plan_revision: null,
      }));
      const proposal = await service.rpc("record_takeoff_level_reading_proposal", {
        p_project_id: projectId,
        p_actor_id: owner.userId,
        p_tenant_id: owner.tenantId,
        p_sheets: sheets,
        p_items: [],
      });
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
            nature: "EU",
            number: "1",
            shaft: null,
            note: null,
            runs: [
              {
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
      const path = "/dashboard/affaires/" + projectId + "/takeoff/liaisons-verticales/reperage";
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
      await expect(screen.getByRole("heading", "R+1 · Référence")).toBeVisible();
      await high();
      await screen.getByRole("button", "Proposer le calage").click();
      await expect(screen.getByRole("heading", "R+2 · Calage présumé — à valider")).toBeVisible();
      await expect(screen.getByTestId("repere-overlay")).toContainText("présumé");
      const presumed = await app.screenshot("MVL03-calage-presume");
      await screen.getByRole("button", "Valider le calage présumé").click();
      await expect(screen.getByRole("heading", "R+2 · Calé")).toBeVisible();
      const toggle = screen.getByRole("checkbox", "Niveau du dessous en transparence");
      await toggle.click();
      await expect(screen.getByTestId("repere-overlay")).toBeHidden();
      await toggle.click();
      await expect(screen.getByTestId("repere-overlay")).toContainText("R+1");
      await low();
      await screen.getByRole("button", "EU.1", { exact: true }).click();
      await screen.getByTestId("repere-points").click();
      await expect(screen.getByText("EU.1 · repère confirmé", { exact: true })).toBeVisible();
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
      await recordEvidence(army, "MVL03", { projectId, marks: saved.length, screenshots: [presumed, confirmed] });
    },
  );
});
