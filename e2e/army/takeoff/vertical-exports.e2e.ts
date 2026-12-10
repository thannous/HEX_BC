import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createClient } from "@supabase/supabase-js";
import ExcelJS from "exceljs";
import { buildPlanFileStoragePath } from "@/lib/takeoff/plan-file-display-name";
import { recordEvidence, resolveDownload } from "../critical/fixtures";
import { requireLocalPlansBackend } from "../critical/plans-support";
import { createEstimateViaWizard, expect, localClient, nativeEstimateOwner, nativeTest as test } from "./native-ui";
import { levelPdf } from "./reperage-plan-fixture";

test(
  "MVL05 exporte les deux PDF et la nomenclature des colonnes du bâtiment",
  {
    session: "army",
    trace: "off",
    tags: ["critical", "local", "vertical-links"],
    timeout: 240_000,
  },
  async ({ ui }) => {
    requireLocalPlansBackend();
    const { app, screen, browser, army } = ui;
    const { projectId } = await createEstimateViaWizard(ui, {
      projectName: army.runPrefix + "-MVL05",
      title: "Colonnes fictives",
    });
    const { client } = await localClient(),
      { userId, tenantId } = await nativeEstimateOwner();
    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const setId = randomUUID(),
      fileId = randomUUID(),
      fileName = "Niveau-type.pdf";
    expect(
      (
        await service
          .from("plan_sets")
          .insert({ id: setId, tenant_id: tenantId, project_id: projectId, name: "Plans fictifs" })
      ).error,
    ).toBeNull();
    (army.ownedPlanSets ??= []).push({ tenantId, projectId, planSetId: setId });
    const bytes = await levelPdf(false),
      hash = createHash("sha256").update(bytes).digest("hex");
    const path = buildPlanFileStoragePath({ tenantId, setId, fileId, fileName });
    expect(
      (await service.storage.from("plan-files").upload(path, bytes, { contentType: "application/pdf" })).error,
    ).toBeNull();
    expect(
      (
        await service
          .from("plan_files")
          .insert({
            id: fileId,
            tenant_id: tenantId,
            plan_set_id: setId,
            file_path: path,
            file_name: fileName,
            file_type: "application/pdf",
            file_size_bytes: bytes.length,
            file_hash: hash,
            page_count: 1,
          })
      ).error,
    ).toBeNull();
    const page = { source_kind: "plan_file", source_id: fileId, content_hash: hash, page: 1 };
    const proposal = await service.rpc("record_takeoff_level_reading_proposal", {
      p_project_id: projectId,
      p_actor_id: userId,
      p_tenant_id: tenantId,
      p_sheets: [{ ...page, document_name: fileName, plan_revision: null }],
      p_items: [],
    });
    expect(proposal.error).toBeNull();
    const stack = await client.rpc("save_takeoff_level_stack", {
      p_project_id: projectId,
      p_expected_revision: 0,
      p_proposal_id: proposal.data.id,
      p_levels: ["RDC", "Étage"].map((level, i) => ({
        id: null,
        level,
        rank: i,
        building: "Atelier",
        altitude_m: i * 3.005,
        altitude_nature: "fini",
        altitude_datum: "NGF",
        altitude_source: "value",
        proof: null,
        plans: i ? [] : [{ ...page, zone: null, basis: "printed" }],
      })),
    });
    expect(stack.error).toBeNull();
    const rubric = await client.rpc("save_takeoff_vertical_register", {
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
              extra_length_m: 0.1,
              extra_note: "Raccord",
              material: "Fonte",
              diameter: "DN 100",
            },
          ],
        },
      ],
    });
    expect(rubric.error).toBeNull();
    const rubricUrl = "/dashboard/affaires/" + projectId + "/takeoff/liaisons-verticales";
    await app.open(rubricUrl + "/reperage");
    await screen.getByRole("button", "Choisir comme référence").click();
    await screen.getByRole("button", "EU.1", { exact: true }).click();
    await screen.getByTestId("repere-points").click();
    await expect(screen.getByText("EU.1 · repère confirmé", { exact: true })).toBeVisible();

    const files = [];
    async function download(label: string) {
      await screen.getByRole("button", "Exporter", { exact: true }).click();
      const result = await browser.waitForDownload(() => screen.getByRole("menuitem", label, { exact: true }).click(), {
        timeout: 60_000,
      });
      const data = await readFile(await resolveDownload(result));
      expect(data.length).toBeGreaterThan(0);
      return { data, name: result.suggestedFilename };
    }
    for (const [label, pages] of [
      ["Plan de repérage (PDF)", 4],
      ["Synoptique des colonnes (PDF)", 1],
    ] as const) {
      const { data, name } = await download(label);
      const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const task = getDocument({ data: new Uint8Array(data), useSystemFonts: true, verbosity: 0 });
      try {
        const pdf = await task.promise;
        expect(pdf.numPages).toBe(pages);
        const content = await (await pdf.getPage(1)).getTextContent();
        const text = content.items.flatMap((item) => ("str" in item ? [item.str] : []));
        expect(text).toContain("EU.1");
        if (pages === 4) expect(text).toContain("Atelier");
        files.push({ name, pages, bytes: data.length });
      } finally {
        await task.destroy();
      }
    }
    await app.open(rubricUrl);
    const { data, name } = await download("Nomenclature (Excel)");
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(new Uint8Array(data).buffer);
    expect(book.worksheets.map((s) => s.name)).toEqual(["Par verticale", "Par gaine", "Par niveau"]);
    for (const sheet of book.worksheets.slice(0, 2)) {
      expect(sheet.getCell("B2").value).toBe("EU.1");
      expect(sheet.getCell("J2").value).toBe(3.11);
    }
    expect(book.worksheets[2].getRow(2).values).toEqual([
      ,
      "RDC",
      "EU.1",
      "Hors gaine",
      "EU",
      "Fonte",
      "DN 100",
      "Repérée",
    ]);
    expect(book.worksheets[2].getCell("G3").value).toBe("Non repérée");
    await recordEvidence(army, "MVL05", {
      projectId,
      files: [...files, { name, bytes: data.length, sheets: book.worksheets.length }],
    });
  },
);
