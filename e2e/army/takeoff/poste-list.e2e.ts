import { createHash, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import * as XLSX from "xlsx";

import { recordEvidence } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { openTemplateSelection, selectNamedTemplate, showTemplatePreview } from "./item-template-application-support";
import { describe, expect, fixtureFile, localClient, nativeTest as test, type NativeUi } from "./native-ui";

const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "import-formats"], timeout: 180_000 };
const headers = ["N", "Designation", "Unite", "Qte", "PU HT", "Total HT"];
const firstLine = ["A01", "Lavabo en céramique", "u", "2", "11,15", "22,30"];
const secondLine = ["B01", "Lavabo en céramique", "u", "3", "11,15", "33,45"];
const unquantifiedLine = ["B02", "Attente de raccordement", "u", "", "11,15", ""];
const firstSection = ["", "Bâtiment A", "", "", "", ""];
const secondSection = ["", "Bâtiment B", "", "", "", ""];
const subtotal = ["", "Sous-total", "", "", "", "55,75"];
const tabularRows = [firstSection, firstLine, secondSection, secondLine, unquantifiedLine];
const csvRows = [...tabularRows, ["", "1 249,50 EUR", "u", "", "", ""], ["Sous-total", "55,75", "€", "", "", ""]];
type Format = "csv" | "xls" | "xlsx" | "pdf";

async function bareAffaire(name: string) {
  const { client, userId } = await localClient();
  const membership = await client.from("tenant_memberships").select("tenant_id")
    .eq("user_id", userId).eq("is_default", true).single();
  if (membership.error) throw new Error("The fixture needs the local owner's tenant.");
  const project = await client.from("estimate_projects").insert({
    tenant_id: membership.data.tenant_id, user_id: userId, name,
  }).select("id").single();
  if (project.error) throw new Error(`The versionless affaire fixture failed: ${project.error.code}`);
  return { client, projectId: project.data.id as string };
}

async function fixtureBytes(format: Format) {
  if (format === "pdf") {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const x = [35, 95, 305, 355, 410, 496];
    for (const rows of [
      [firstLine, ["A02", "Raccord cuivre", "u", "1", "9,00", "9,00"]],
      [secondLine, ["B02", "Vanne laiton", "u", "1", "7,00", "7,00"], subtotal],
    ]) {
      const page = pdf.addPage([595, 842]);
      page.drawText("DPGF - Plomberie", { x: 38, y: 780, font, size: 12 });
      [headers, ...rows].forEach((row, index) => row.forEach((value, column) => {
        if (value) page.drawText(value, { x: x[column], y: 740 - index * 22, font, size: 9 });
      }));
    }
    return pdf.save();
  }

  const rows = [headers, ...(format === "csv" ? csvRows : [...tabularRows, subtotal])];
  if (format === "csv") return Buffer.from("\ufeff" + rows.map((row) => row.join(";")).join("\n"), "utf8");

  if (format === "xlsx") {
    const workbook = new ExcelJS.Workbook();
    workbook.addWorksheet("Notice").addRow(["Notice"]);
    const sheet = workbook.addWorksheet("DPGF");
    rows.forEach((row, index) => { sheet.getRow(index + 3).values = row; });
    return new Uint8Array(await workbook.xlsx.writeBuffer() as unknown as ArrayBuffer);
  }

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "DPGF");
  return Buffer.from(XLSX.write(workbook, { bookType: "biff8", type: "buffer" }));
}

async function readStoredDpgf(client: Awaited<ReturnType<typeof bareAffaire>>["client"], projectId: string) {
  const source = await client.from("dpgf_imports").select("id").eq("project_id", projectId).single();
  expect(source.error).toBeNull();
  const importId = source.data!.id;
  const [raw, mappings, mapped] = await Promise.all([
    client.from("dpgf_rows_raw").select("*").eq("import_id", importId).order("row_index"),
    client.from("dpgf_mappings").select("*").eq("import_id", importId).order("id"),
    client.from("dpgf_rows_mapped").select("*").eq("import_id", importId).order("id"),
  ]);
  expect([raw.error, mappings.error, mapped.error]).toEqual([null, null, null]);
  expect(raw.data!.length).toBeGreaterThan(0);
  expect(mappings.data).toHaveLength(1);
  expect(mapped.data).toHaveLength(raw.data!.length);
  return { raw: raw.data!, mappings: mappings.data!, mapped: mapped.data! };
}

async function openImportConfirmation(ui: NativeUi, projectId: string, format: Format, file: string) {
  const { app, browser, screen } = ui;
  await app.open(`/dashboard/affaires/${projectId}?created=1`);
  await screen.getByRole("button", "Importer la DPGF", { exact: true }).first().click();
  await browser.locator('input[type="file"]').setInputFiles(file);
  const submitUpload = format === "pdf" ? "Valider les tableaux et lancer l'import" : "Lancer l'import";
  await screen.getByRole("button", submitUpload, { exact: true }).click();
  const next = screen.getByRole("button", "Suivant : Aperçu", { exact: true });
  const edit = screen.getByRole("button", "Modifier les colonnes", { exact: true });
  await expect.poll(async () => (await next.isVisible()) || (await edit.isVisible())).toBe(true);
  if (await edit.isVisible()) await edit.click();

  for (const [source, target] of [
    [/^Champ cible pour N$/, "hex_code"],
    [/^Champ cible pour Designation$/, "designation"],
    [/^Champ cible pour Unite$/, "unit"],
    [/^Champ cible pour Qte$/, "quantity"],
    [/^Champ cible pour PU[ _]HT$/, "unit_price_ht"],
    [/^Champ cible pour Total[ _]HT$/, "total_ht"],
  ] as const) {
    await screen.getByRole("combobox", source).selectOption({ value: target });
  }
  await next.click();
  if (format !== "pdf") {
    for (const label of ["Bâtiment A", "Bâtiment B"]) {
      await screen.getByRole("combobox", `Type de ${label}`, { exact: true }).selectOption({ value: "section" });
    }
    // A decision the reading of the rows alone would not take: « Bâtiment B » under « Bâtiment A ».
    await screen.getByRole("combobox", "Niveau de Bâtiment B", { exact: true }).selectOption({ value: "2" });
  }
  await screen.getByRole("button", "Suivant : Confirmation", { exact: true }).click();
}

async function recordConfirmedEstimate(ui: NativeUi, format: Format, file: string) {
  const { screen, army } = ui;
  const { client, projectId } = await bareAffaire(`${army.runPrefix}-POSTE-devis-${format}`);
  await openImportConfirmation(ui, projectId, format, file);
  await screen.getByRole("button", "Créer le chiffrage", { exact: true }).click();
  await expect(screen.getByRole("heading", "Devis créé", { exact: true })).toBeVisible();
  const version = await client.from("estimate_versions").select("id").eq("project_id", projectId).single();
  expect(version.error).toBeNull();
  const stored = await readStoredDpgf(client, projectId);
  const items = await client.from("estimate_items").select("id, parent_id, position, item_type, title, source_metadata")
    .eq("version_id", version.data!.id);
  expect(items.error).toBeNull();
  const lines = items.data!.filter(({ item_type }) => item_type === "line");
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.map(({ source_metadata }) => source_metadata)).toEqual(lines.map(() =>
    expect.objectContaining({ import_id: stored.mappings[0].import_id, mapped_row_id: expect.any(String) })
  ));
  // The confirmation that created the estimate recorded its structure decisions in the same transaction.
  await ui.app.open(`/dashboard/affaires/${projectId}/takeoff?postes=liste`);
  await expect(screen.getByText("Choix de structure de la confirmation de l’import appliqués.", { exact: true })).toBeVisible();
  await recordEvidence(army, `POSTE-devis-${format}`, { ...stored, estimate: items.data });
}

describe("Aperçu des postes à mesurer", () => {
  test("POSTE applique le gabarit de plomberie avant tout devis", options, async ({ ui }) => {
    const { app, screen, army } = ui;
    const { client, projectId } = await bareAffaire(`${army.runPrefix}-POSTE-gabarit`);
    await app.open(`/dashboard/affaires/${projectId}`);
    const navigation = screen.getByRole("navigation", "Navigation de l'affaire", { exact: true });
    const takeoff = navigation.getByRole("link", "Métrés", { exact: true });
    await takeoff.click();
    await expect(ui.browser).toHaveURL(new RegExp(`/dashboard/affaires/${projectId}\\?view=takeoff$`));
    await expect(takeoff).toHaveAttribute("aria-current", "page");
    await expect(navigation.getByRole("link", "Dossier", { exact: true })).toBeVisible();
    await expect(navigation.getByRole("link", "Chiffrage", { exact: true })).toBeVisible();
    await expect(screen.getByRole("link", "Ajouter des plans", { exact: true }))
      .toHaveAttribute("href", `/dashboard/affaires/${projectId}/plans`);
    const details = screen.getByRole("link", "Liste des postes", { exact: true });
    await expect(details).toBeVisible();
    const table = screen.getByRole("table", "Postes à mesurer", { exact: true });
    await expect(table).toHaveCount(0);
    await details.click();
    await expect(ui.browser).toHaveURL(new RegExp(`/dashboard/affaires/${projectId}\\?view=takeoff&postes=liste#postes-a-mesurer$`));
    await expect(takeoff).toHaveAttribute("aria-current", "page");

    await expect(screen.getByText("Gabarit Plomberie · version 1 livrée avec l’application", { exact: true })).toBeVisible();
    // Reading the page stores nothing, and the template is one choice among others: the operator applies it.
    const revisions = () => client.from("takeoff_list_revisions").select("revision, cause, item_count")
      .eq("project_id", projectId).order("revision");
    await expect(table).toHaveCount(0);
    expect((await revisions()).data).toEqual([]);
    await waitForHydration(ui.browser);
    await selectNamedTemplate(await openTemplateSelection(screen), "Entreprise", "Plomberie");
    const preview = await showTemplatePreview(screen);
    await expect(preview).toContainText("23 postes à ajouter");
    await preview.getByRole("button", "Confirmer l’application", { exact: true }).click();
    await expect(screen.getByText("23 postes · révision 1", { exact: false })).toBeVisible();
    for (const family of ["Réseaux", "Appareils sanitaires", "Robinetterie", "Calorifuge"]) {
      await expect(table.getByRole("cell", `Plomberie / ${family}`, { exact: true }).first()).toBeVisible();
    }
    // A row is named by its cells: the designation first (« Mitigeur de lavabo » is another row).
    const lavabo = table.getByRole("row", /^Lavabo Plomberie/);
    const lavaboId = await lavabo.getAttribute("id");

    // An item added by hand, without quantity or price, filed under « Postes ajoutés ».
    await screen.getByText("Ajouter un poste", { exact: true }).click();
    const form = screen.getByRole("form", "Ajouter un poste", { exact: true });
    await form.getByRole("textbox", "Désignation", { exact: true }).fill("Siphon de sol");
    await form.getByRole("textbox", "Unité (vide : à préciser)", { exact: true }).fill("u");
    await form.getByRole("button", "Ajouter le poste", { exact: true }).click();
    await expect(screen.getByText("24 postes · révision 2", { exact: false })).toBeVisible();
    // The same gesture sent twice (a lost answer, a double click) adds nothing more; another content under its key refuses.
    const gesture = { expected_revision: 2, intent_key: randomUUID(), label: "Clapet anti-retour", expected_unit: "u" };
    const first = await ui.request.post(`/api/affaires/${projectId}/takeoff/item-list/items`, { data: gesture });
    const again = await ui.request.post(`/api/affaires/${projectId}/takeoff/item-list/items`, { data: gesture });
    expect([first.status(), again.status()]).toEqual([200, 200]);
    expect((await again.json() as { data: unknown }).data).toEqual({ ...(await first.json() as { data: object }).data, replayed: true });
    const other = await ui.request.post(`/api/affaires/${projectId}/takeoff/item-list/items`,
      { data: { ...gesture, label: "Autre poste" }, failOnStatusCode: false });
    expect(other.status()).toBe(409);
    // The same definition in another section is another gesture too: its key never returns the first one's receipt.
    const elsewhere = await ui.request.post(`/api/affaires/${projectId}/takeoff/item-list/items`,
      { data: { ...gesture, section_of_item_id: lavaboId!.replace(/^poste-/, "") }, failOnStatusCode: false });
    expect(elsewhere.status()).toBe(409);
    expect((await elsewhere.json() as { error: { code: string } }).error.code).toBe("TAKEOFF_ITEM_LIST_INTENT_CONFLICT");
    await ui.browser.reload();
    await expect(screen.getByText("25 postes · révision 3", { exact: false })).toBeVisible();
    const added = table.getByRole("row", /^Siphon de sol /);
    await expect(added).toContainText("Postes ajoutés");
    await expect(added).toContainText("Ajouté");
    const addedId = await added.getAttribute("id");
    await ui.browser.reload();
    await expect(added).toHaveCount(1);
    expect([await lavabo.getAttribute("id"), await added.getAttribute("id")]).toEqual([lavaboId, addedId]);
    expect((await revisions()).data).toEqual([
      { revision: 1, cause: "initial", item_count: 23 }, { revision: 2, cause: "item_added", item_count: 24 },
      { revision: 3, cause: "item_added", item_count: 25 },
    ]);
    const versions = await client.from("estimate_versions").select("id").eq("project_id", projectId);
    expect(versions.data).toEqual([]);
    await recordEvidence(army, "POSTE-gabarit", { projectId, versions: versions.data, posts: 25, ids: [lavaboId, addedId] });
  });

  test("POSTE ne révèle à un directeur aucune note d’un import qu’il ne lit pas", options, async ({ ui }) => {
    const { app, browser, army } = ui;
    const notes = "PU négocié 85 € HT";
    const disclosed = /négocié|85 €/;
    await app.open("/dashboard/affaires");
    const admin = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "NOTEA" });
    const projectId = randomUUID();
    await querySql(`insert into public.estimate_projects (id, tenant_id, user_id, name)
      values ('${projectId}', '${admin.tenantId}', '${admin.userId}', '${army.runPrefix} notes d’import');`);
    // The administrator's direct import, mapped: one line whose notes carry a negotiated price.
    const created = await ui.request.post("/api/imports", { data: {
      filename: "notes-fictives.csv", sourceFormat: "csv", projectId,
      rows: [{ Designation: "Lavabo en céramique", Unite: "u", Qte: "2", Notes: notes }],
    } });
    expect(created.status()).toBe(201);
    const importId = (await created.json() as { data: { id: string } }).data.id;
    const mapping = await ui.request.post("/api/mappings", { data: { action: "create", import_id: importId,
      mapping: { Designation: "designation", Unite: "unit", Qte: "quantity", Notes: "notes" } } });
    expect(mapping.status()).toBe(201);
    // The notes did reach the import's mapped row: what follows would prove nothing otherwise.
    expect(await querySql(`select payload #>> '{mapped_row,notes}' from public.dpgf_rows_mapped
      where import_id = '${importId}';`)).toContain(notes);

    // The administrator records the list the import gives: its entries hold no text of the notes.
    const read = async () => {
      const response = await ui.request.get(`/api/affaires/${projectId}/takeoff/item-list`);
      expect(response.status()).toBe(200);
      return { text: await response.text(), view: (await response.json() as {
        data: { proposal: { digest: string; items: Array<{ label: string }> } | null; current: { items: Array<{ label: string }> } | null };
      }).data };
    };
    const proposed = await read();
    expect(proposed.view.proposal?.items.map(({ label }) => label)).toEqual(["Lavabo en céramique"]);
    expect(proposed.text).not.toMatch(disclosed);
    const recorded = await ui.request.post(`/api/affaires/${projectId}/takeoff/item-list/revisions`, { data: {
      expected_revision: 0, proposal_digest: proposed.view.proposal!.digest, intent_key: randomUUID(), continuities: [],
    } });
    expect(recorded.status()).toBe(200);
    const entries = await querySql(`select coalesce(jsonb_agg(to_jsonb(e) order by e.position), '[]'::jsonb)::text
      from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r on r.id = e.revision_id
      where r.project_id = '${projectId}';`);
    expect(entries.join("\n")).toContain("Lavabo en céramique");
    expect(entries.join("\n")).not.toMatch(disclosed);

    // A director of the tenant reads the affaire, never the import: the list answers without the notes.
    const password = `${randomUUID()}-Aa1!`;
    const director = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "NOTED", password });
    await querySql(`update public.tenant_memberships set is_default = false where user_id = '${director.userId}';
      insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
      values ('${admin.tenantId}', '${director.userId}', 'director', true);`);
    const session = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } });
    expect((await session.auth.signInWithPassword({ email: director.email, password })).error).toBeNull();
    const hidden = await session.from("dpgf_imports").select("id").eq("id", importId);
    expect(hidden).toMatchObject({ error: null, data: [] });
    const answer = await read();
    expect(answer.view.current?.items.map(({ label }) => label)).toEqual(["Lavabo en céramique"]);
    expect(answer.text).not.toMatch(disclosed);
    await recordEvidence(army, "POSTE-notes", { projectId, importId, entries: entries.length });
  });

  test("POSTE demande de préparer la DPGF importée sans correspondances", options, async ({ ui }) => {
    const { app, screen, army } = ui;
    const { projectId } = await bareAffaire(`${army.runPrefix}-POSTE-a-preparer`);
    const href = `/dashboard/affaires/${projectId}/takeoff`;
    await app.open(href);
    const upload = await ui.request.post("/api/imports", { multipart: {
      project_id: projectId,
      file: { name: "sans-correspondances.csv", mimeType: "text/csv", buffer: Buffer.from(await fixtureBytes("csv")) },
    } });
    expect(upload.ok()).toBe(true);

    await app.open(href);
    await expect(screen.getByText("DPGF à préparer : choisissez les colonnes de l’import.", { exact: false })).toBeVisible();
    await expect(screen.getByRole("table", "Postes à mesurer", { exact: true })).toHaveCount(0);
  });

  for (const format of ["csv", "xls", "xlsx", "pdf"] as const) {
    test(`POSTE ${format} restitue les deux lignes homonymes du DPGF avant le devis`, options, async ({ ui }) => {
      const { app, browser, screen, army } = ui;
      const { client, projectId } = await bareAffaire(`${army.runPrefix}-POSTE-${format}`);
      const filename = `postes-plomberie.${format}`;
      const bytes = await fixtureBytes(format);
      const file = fixtureFile(ui, filename, bytes);
      const href = `/dashboard/affaires/${projectId}/takeoff`;
      await openImportConfirmation(ui, projectId, format, file);
      await screen.getByRole("button", "Enregistrer les colonnes seules", { exact: true }).click();
      await expect(screen.getByRole("heading", "Colonnes enregistrées", { exact: true })).toBeVisible();

      const stored = await readStoredDpgf(client, projectId);
      if (format === "csv") {
        expect(stored.raw.map(({ row_index, payload }) => ({ row_index, payload }))).toEqual(
          csvRows.map((cells, row_index) => ({
            row_index,
            payload: Object.fromEntries(headers.map((header, index) => [header.replace(" ", "_"), cells[index] || null])),
          }))
        );
      }
      await recordEvidence(army, `POSTE-stockage-${format}`, stored);

      await app.open(href);
      const table = screen.getByRole("table", "Postes à mesurer", { exact: true });
      // The structure decisions of the confirmation are stored with their proof, and the list applies them.
      await expect(screen.getByText("Choix de structure de la confirmation de l’import appliqués.", { exact: true })).toBeVisible();
      await expect(screen.getByText("DPGF à préparer", { exact: false })).toHaveCount(0);
      const homonyms = table.getByRole("row").filter({ hasText: "Lavabo en céramique" });
      await expect(homonyms).toHaveCount(2);
      // A workbook gives the row Excel shows, then the row of the table: the XLSX table starts on sheet row 3.
      const sourceLocations = format === "pdf" ? ["Page 1", "Page 2"]
        : format === "csv" ? ["Enregistrement importé 2", "Enregistrement importé 4"]
          : format === "xlsx" ? ["Ligne 5 de la feuille (ligne du tableau 3)", "Ligne 7 de la feuille (ligne du tableau 5)"]
            : ["Ligne 3 de la feuille (ligne du tableau 3)", "Ligne 5 de la feuille (ligne du tableau 5)"];
      await expect(homonyms.nth(0)).toContainText(sourceLocations[0]);
      await expect(homonyms.nth(1)).toContainText(sourceLocations[1]);
      await expect(homonyms.nth(0).getByRole("cell", "2", { exact: true })).toBeVisible();
      await expect(homonyms.nth(1).getByRole("cell", "3", { exact: true })).toBeVisible();
      if (format !== "pdf") {
        await expect(homonyms.nth(0).getByRole("cell", "Bâtiment A", { exact: true })).toBeVisible();
        // Read alone, « Bâtiment B » would start a section of its own: the decision of the confirmation nests it.
        await expect(homonyms.nth(1).getByRole("cell", "Bâtiment A / Bâtiment B", { exact: true })).toBeVisible();
        await expect(table.getByRole("row").filter({ hasText: "Attente de raccordement" })
          .getByRole("cell", "—", { exact: true })).toBeVisible();
      }
      await expect(table.getByRole("row").filter({ hasText: /Sous-total|55,75/ })).toHaveCount(0);
      if (format === "csv" || format === "pdf") {
        await screen.getByText("Détail de la lecture des lignes sources", { exact: true }).click();
        await expect(screen.getByText(/55,75|Sous-total|249,50/)).toHaveCount(0);
        if (format === "csv") {
          await expect(screen.getByText("Enregistrement importé 6 · Désignation illisible", { exact: true })).toBeVisible();
          await expect(screen.getByText("Enregistrement importé 7 · Total ou pied de tableau", { exact: true })).toBeVisible();
        } else {
          await expect(screen.getByText(/Page 2.*Total ou pied de tableau/)).toBeVisible();
        }
      }
      if (format === "xlsx") await expect(homonyms.nth(0)).toContainText("DPGF");

      const ids = [await homonyms.nth(0).getAttribute("id"), await homonyms.nth(1).getAttribute("id")];
      expect(ids[0]).not.toBe(ids[1]);
      await browser.reload();
      await expect(homonyms).toHaveCount(2);
      expect([await homonyms.nth(0).getAttribute("id"), await homonyms.nth(1).getAttribute("id")]).toEqual(ids);
      // Recorded, the list keeps the identities it proposed; the import's own rows stay as they were.
      await waitForHydration(browser);
      await screen.getByRole("button", "Enregistrer la liste proposée", { exact: true }).click();
      await expect(screen.getByText(/^\d+ postes? · révision 1$/i)).toBeVisible();
      await expect(screen.getByText(`Liste issue du DPGF ${filename}.`, { exact: true })).toBeVisible();
      expect([await homonyms.nth(0).getAttribute("id"), await homonyms.nth(1).getAttribute("id")]).toEqual(ids);
      const versions = await client.from("estimate_versions").select("id").eq("project_id", projectId);
      expect(versions.data).toEqual([]);
      expect(await readStoredDpgf(client, projectId)).toEqual(stored);
      await recordEvidence(army, `POSTE-${format}`, {
        projectId, filename, sha256: createHash("sha256").update(bytes).digest("hex"),
        sourceLocations, ids, versions: versions.data,
      });
      await recordConfirmedEstimate(ui, format, file);
    });
  }
});
