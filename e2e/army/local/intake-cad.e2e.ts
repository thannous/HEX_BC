import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "e2e";
import { PDFDocument } from "pdf-lib";
import { zipSync } from "fflate";
import { utils, write } from "xlsx";
import { circle, dxfBytes, insert, layer, line, lwpolyline, text } from "@/lib/cad/dxf.test-utils";
import { paperLayoutFixture } from "@/lib/cad/layout.test-utils";
import { BOILER_ROOM, SKETCHED_ROOM, documentXml, fcstd } from "@/lib/cad/fcstd.test-utils";
import { boilerRoomIfc, networksIfc } from "@/lib/cad/ifc.test-utils";
import { armyTest, createEstimateViaWizard, recordEvidence, resolveDownload } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { localClient } from "../takeoff/native-ui";

armyTest("CAD09 garde les réseaux choisis sur la maquette IFC et dans le relevé après réouverture", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ids = await createEstimateViaWizard({ app, screen, browser }, { projectName: army.runPrefix + "-CAD09", title: "Réseaux fictifs" }, army);
  const piece = await browser.evaluate(async ({ id, bytes }) => {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(bytes)], { type: "application/octet-stream" }), "Reseaux.ifc");
    const result = await fetch("/api/affaires/" + id + "/intake/files", { method: "POST", body: form });
    return (await result.json()).data.files[0].documentId;
  }, { id: ids.projectId, bytes: Array.from(networksIfc()) });
  const url = `/dashboard/affaires/${ids.projectId}?intakeDocument=${piece}#intake`;
  const shown = () => browser.evaluate(() => document.querySelector(".document-cad-panel dl dd")?.textContent ?? "");
  const open = async () => {
    await app.open(url);
    await screen.getByRole("button", "Vue 3D et quantités", { exact: true }).click();
    await expect(screen.getByRole("checkbox", /Eau froide du jardin/)).toBeVisible({ timeout: 30_000 });
  };
  await open();
  await expect.poll(shown).toBe("5");
  await screen.getByRole("button", "Tout écarter", { exact: true }).click();
  await screen.getByRole("checkbox", /Eau froide du jardin/).check();
  await expect.poll(shown).toBe("1");
  await screen.getByRole("button", "Enregistrer les réseaux", { exact: true }).click();
  await expect(screen.getByText("Choix enregistré", { exact: true })).toBeVisible();
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  await open();
  await expect.poll(shown).toBe("1");
  await expect(screen.getByRole("checkbox", /Eau froide du jardin/)).toBeChecked();
  for (const name of [/Sprinkler atelier/, /Sans réseau/, /Plusieurs réseaux/, /Boucle test/]) {
    await expect(screen.getByRole("checkbox", name)).not.toBeChecked();
  }
  const file = await browser.waitForDownload(() => screen.getByRole("button", "Exporter les quantités (CSV)", { exact: true }).click(), { timeout: 30_000 });
  const csv = (await readFile(await resolveDownload(file), "utf8")).trim().split("\r\n");
  expect(csv).toHaveLength(2);
  expect(csv[1]).toContain(";Galerie;1;1;;;;Eau froide du jardin;JAR;IfcSystem;");
  await recordEvidence(army, "CAD09-reseaux", { initial: 5, retained: 1, survey: csv });
});

armyTest("CAD07 plots the native presentations of a DXF in tab order", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ids = await createEstimateViaWizard({ app, screen, browser }, { projectName: army.runPrefix + "-CAD07", title: "Présentations" }, army);
  const { client } = await localClient();
  const file = await browser.evaluate(async ({ id, bytes }) => {
    const form = new FormData();
    form.append("files", new Blob([new Uint8Array(bytes)], { type: "application/dxf" }), "Feuilles.dxf");
    const response = await fetch("/api/affaires/" + id + "/intake/files", { method: "POST", body: form });
    return (await response.json()).data.files[0].documentId;
  }, { id: ids.projectId, bytes: Array.from(paperLayoutFixture()) });
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${file}#intake`);
  await screen.getByRole("button", "Calques et quantités", { exact: true }).click();
  await screen.getByLabel("Vue du dessin").selectOption({ label: "Etage" });
  await expect(screen.getByRole("img", "Présentation Etage")).toBeVisible();
  await screen.getByRole("button", "Ajouter toutes les présentations en PDF (2 pages)").click();
  const stored = client.from("affaire_intake_documents").select("storage_path").eq("project_id", ids.projectId)
    .eq("file_name", "Feuilles (présentation 2 feuilles).pdf").eq("upload_status", "uploaded");
  await expect.poll(async () => (await stored).data?.length, { timeout: 60_000 }).toBe(1);
  const row = (await stored).data![0];
  const { data } = await client.storage.from("affaire-intake").download(row.storage_path!);
  const result = await PDFDocument.load(await data!.arrayBuffer());
  expect(result.getPages().map(p => Math.round(p.getWidth() * 25.4 / 72))).toEqual([297, 420]);
  await recordEvidence(army, "CAD07-layouts", { pages: ["RDC","Etage"], widthsMm: [297,420] });
});

armyTest("CAD08 sépare un PDF mixte et mesure un réseau continu entre deux feuilles", {
  session:"army",trace:"off",tags:["critical","intake-cad","local"],timeout:180_000,
}, async({app,screen,browser,army})=>{
  const ids=await createEstimateViaWizard({app,screen,browser},{projectName:army.runPrefix+"-CAD08",title:"Atelier des feuilles"},army);
  const pdf=await PDFDocument.create();
  pdf.addPage([600,450]).drawText("Plan de niveau RDC",{x:30,y:410});
  pdf.addPage([600,450]).drawText("CCTP - clauses techniques",{x:30,y:410});
  const file=await browser.evaluate(async({id,bytes})=>{
    const form=new FormData();form.append("files",new Blob([new Uint8Array(bytes)],{type:"application/pdf"}),"Dossier mixte fictif.pdf");
    const response=await fetch("/api/affaires/"+id+"/intake/files",{method:"POST",body:form});return (await response.json()).data.files[0].documentId;
  },{id:ids.projectId,bytes:Array.from(await pdf.save())});
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${file}#intake`);
  await screen.getByRole("button","Outils des plans").click();
  const workbench=screen.getByRole("dialog","Outils des plans");
  await workbench.getByLabel("Opération").selectOption({value:"parts"});
  await workbench.getByRole("button","Lire et proposer les pièces").click();
  await expect(workbench.getByLabel("Page 1",{exact:true})).toHaveValue("plans");
  await expect(workbench.getByLabel("Page 2",{exact:true})).toHaveValue("cctp");
  await workbench.getByRole("button","Séparer le document").click();
  const split=await browser.waitForDownload(()=>workbench.getByRole("button",/plans-p1-1\.pdf/).click());
  const part=await PDFDocument.load(await readFile(await resolveDownload(split)));
  expect(part.getPageCount()).toBe(1);expect(part.getKeywords()).toContain("MergeOneSplit");
  await workbench.getByLabel("Opération").selectOption({value:"assembly"});
  await workbench.getByRole("button","Charger les feuilles").click();
  for(let side=0;side<2;side++)for(const [x,y] of [[10,10],[80,10],[50,60]]){
    await workbench.getByLabel("X (%)",{exact:true}).nth(side).fill(String(x));
    await workbench.getByLabel("Y (%)",{exact:true}).nth(side).fill(String(y));
    await workbench.getByRole("button","Placer le repère",{exact:true}).nth(side).click();
  }
  await workbench.getByLabel("Échelle de la première feuille · 1 /").fill("100");
  await workbench.getByRole("button","Vérifier et assembler").click();
  const surface=workbench.getByRole("region","Réseau assemblé");
  for(const [x,y] of [[10,50],[60,50]]){
    await surface.getByLabel("X (%)").fill(String(x));await surface.getByLabel("Y (%)").fill(String(y));
    await surface.getByRole("button","Ajouter un sommet").click();
  }
  await expect(surface).toContainText(/10[,.]583/);
  const network=await browser.waitForDownload(()=>surface.getByRole("button","Télécharger le réseau").click());
  expect((await PDFDocument.load(await readFile(await resolveDownload(network)))).getPageCount()).toBe(1);
});

armyTest("CAD06 imports the chosen Dalux plan with its export path, version and separate drawing revision", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ids = await createEstimateViaWizard({ app, screen, browser }, { projectName: `${army.runPrefix}-CAD06`, title: "Plans de consultation" }, army);
  const { client } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(directory, { recursive: true });
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([600, 450]);
  sheet.drawText("N° de plan : ARC-101", { x: 485, y: 66, size: 10 });
  sheet.drawText("Niveau : RDC\nIndice : A", { x: 420, y: 43, size: 10 });
  const bytes = await pdf.save();
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([
    ["Nom du fichier", "Dossier", "Version", "Indice", "Numéro de plan"],
    ["P101_A.pdf", "DCE/PDF", 7, "A", "P101"],
    ["P101_A.dwg", "DCE/DWG", 3, "A", "P101"],
  ]), "Fichiers");
  const archive = path.join(directory, "consultation.zip");
  await writeFile(archive, zipSync({
    "DCE/PDF/P101_A.pdf": bytes, "DCE/DWG/P101_A.dwg": await readFile("src/test/fixtures/cad/libredwg-example-2000.dwg"),
    "Liste des fichiers.xlsx": write(book, { type: "buffer", bookType: "xlsx" }),
  }));
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  // The fiche is edited from the overview: hydration is waited for directly before the hidden file input is set.
  await waitForHydration(browser);
  await screen.getByText("Importer des plans CAO ou Dalux", { exact: true }).click();
  await screen.getByLabel("Origine des plans", { exact: true }).selectOption({ label: "Dalux Box" });
  await screen.getByLabel("Fichiers ou archive ZIP", { exact: true }).setInputFiles(archive);
  await screen.getByRole("button", "Utiliser Liste des fichiers.xlsx", { exact: true }).click();
  await expect(screen.getByText(/Version Dalux 7 · Indice A/)).toBeVisible();
  await expect(screen.getByRole("button", "Importer les plans", { exact: true })).toBeDisabled();
  await screen.getByRole("radio", "DCE/PDF/P101_A.pdf", { exact: true }).check();
  await screen.getByRole("button", "Importer 1 plan", { exact: true }).click();
  const originals = async () => {
    const { data, error } = await client.from("affaire_intake_documents").select("id,file_name,upload_status,content_sha256,extracted_metadata")
      .eq("project_id", ids.projectId);
    if (error) throw error;
    return data;
  };
  await expect.poll(originals, { timeout: 60_000 }).toMatchObject([{ file_name: "P101_A.pdf", upload_status: "uploaded",
    content_sha256: createHash("sha256").update(bytes).digest("hex"), extracted_metadata: { planOrigin: {
      source: "dalux_box", relativePath: "DCE/PDF/P101_A.pdf", daluxVersion: "7", declaredRevision: "A", sheetNumber: "P101",
    } } }]);
  const [original] = await originals();
  const repeated = await browser.evaluate(async ({ projectId, pdfBytes }) => {
    const body = new FormData();
    body.append("files", new Blob([new Uint8Array(pdfBytes)], { type: "application/pdf" }), "P101_A.pdf");
    body.append("planOrigins", JSON.stringify([{ source: "dalux_tender", importId: crypto.randomUUID(),
      relativePath: "Consultation/P101_A.pdf", daluxVersion: "8", declaredRevision: "A" }]));
    const post = async () => {
      const response = await fetch(`/api/affaires/${projectId}/intake/files`, { method: "POST", body });
      const result = await response.json();
      return { status: response.status, file: result.data?.files[0] };
    };
    return Promise.all([post(), post()]);
  }, { projectId: ids.projectId, pdfBytes: Array.from(bytes) });
  for (const result of repeated) expect(result).toMatchObject({ status: 201, file: { documentId: original.id, status: "rejected" } });
  expect(await originals()).toHaveLength(1);
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${original.id}#intake`);
  await screen.getByRole("button", "Détails de P101_A.pdf", { exact: true }).click();
  await expect(screen.getByText("Origine déclarée · Dalux Box", { exact: true })).toBeVisible();
  await expect(screen.getByText("Version Dalux · 7", { exact: true })).toBeVisible();
  await expect(screen.getByText("Indice de la liste · A", { exact: true })).toBeVisible();
  await expect(screen.getByText(/La liste et le cartouche divergent/)).toBeVisible();
  await screen.getByRole("button", "Derniers dépôts identiques", { exact: true }).click();
  await expect(screen.getByText("Origine déclarée · Dalux Tender", { exact: true })).toBeVisible();
  await expect(screen.getByText("Consultation/P101_A.pdf", { exact: true })).toBeVisible();
  await expect(screen.getByText("Version Dalux · 8", { exact: true })).toBeVisible();
  await expect(screen.getByRole("list", "Les 20 derniers dépôts identiques").getByRole("listitem")).toHaveCount(1);
  await recordEvidence(army, "cad-plan-export", { source: "Dalux Box", selected: "DCE/PDF/P101_A.pdf", daluxVersion: "7", drawingRevision: "A", storedOriginals: 1 });
});

armyTest("CAD01 accepts DWG DXF RVT originals without claiming extraction", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-CAD01`, title: "Originaux CAO/BIM" }, army);
  const { client } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(directory, { recursive: true });
  // Transport fixtures only: no claim that these synthetic bytes are valid CAD models.
  const files = [
    { name: "reseaux.DWG", bytes: Buffer.from("AC1032\0fixture-original") },
    { name: "reseaux.dxf", bytes: Buffer.from("0\nSECTION\n2\nHEADER\n0\nENDSEC\n0\nEOF\n") },
    { name: "maquette.rvt", bytes: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 1]) },
  ];
  for (const file of files) await writeFile(path.join(directory, file.name), file.bytes);
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  // The fiche is edited from the overview: hydration is waited for directly before the hidden file input is set.
  await waitForHydration(browser);
  const upload = browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first();
  await expect(upload).toHaveAttribute("accept", /\.dwg.*\.dxf.*\.rvt/);
  await upload.setInputFiles(files.map(file => path.join(directory, file.name)));
  await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
  const documents = async () => {
    const result = await client.from("affaire_intake_documents")
      .select("id,file_name,mime_type,storage_path,upload_status,classification_status,classification_source,document_kind,issues")
      .eq("project_id", ids.projectId);
    if (result.error) throw new Error(`Owned CAD read failed: ${result.error.code}`);
    return result.data;
  };
  await expect.poll(async () => (await documents()).filter(doc => doc.upload_status === "uploaded"
    && doc.classification_status === "ambiguous").length, { timeout: 60_000 }).toBe(3);
  const rows = await documents();
  const model = rows.find(row => row.file_name === "maquette.rvt")!;
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${model.id}#intake`);
  const drawer = screen.getByRole("dialog", "Documents du dossier", { exact: true });
  await drawer.getByRole("button", /^Tous\s*3$/).click();
  for (const file of files) {
    const row = drawer.getByRole("row").filter({ hasText: file.name });
    await expect(row.getByRole("cell", file.name.split(".").at(-1)!.toUpperCase(), { exact: true })).toBeVisible();
    const doc = rows.find(row => row.file_name === file.name)!;
    expect(doc).toMatchObject({ mime_type: "application/octet-stream", document_kind: "plans", classification_source: "heuristic" });
    // A DXF is read in the browser once opened, a DWG once the server has converted it; an RVT is only kept.
    const notice = file.name.endsWith(".dxf") ? "Original DXF conservé" : file.name.endsWith(".DWG") ? "Original DWG conservé" : "Aperçu et métré non disponibles";
    expect(doc.issues).toEqual(expect.arrayContaining([expect.stringContaining(notice)]));
    const stored = await client.storage.from("affaire-intake").download(doc.storage_path!);
    expect(stored.error).toBeNull();
    expect(createHash("sha256").update(Buffer.from(await stored.data!.arrayBuffer())).digest("hex"))
      .toBe(createHash("sha256").update(file.bytes).digest("hex"));
    const source = `/api/affaires/${ids.projectId}/intake/files/${doc.id}/preview`;
    const response = await browser.evaluate(async (url) => {
      const preview = await fetch(url);
      const download = await fetch(`${url}?download=1`);
      return { previewStatus: preview.status, downloadStatus: download.status,
        disposition: download.headers.get("content-disposition"),
        bytes: Array.from(new Uint8Array(await download.arrayBuffer())) };
    }, source);
    expect(response.previewStatus).toBe(400);
    expect(response.downloadStatus).toBe(200);
    expect(response.disposition).toContain("attachment;");
    expect(response.bytes).toEqual([...file.bytes]);
  }
  const types = await app.screenshot("intake-types-cao");
  await recordEvidence(army, "cad-originals", { types, files: rows.map(doc => ({ name: doc.file_name, status: doc.classification_status })),
    scope: "Synthetic binary transport, persistence and download; no native CAD parsing or model validation." });
});

// A fictional plumbing plan in millimetres: 20 m of drains, 12 m of supply, three basins of one block, and its scale written on it.
const FICTIONAL_PLAN = dxfBytes({
  layers: [layer("0"), layer("EU-Evacuations", 1), layer("EF-Alimentation", 5), layer("Appareils", 3), layer("Cartouche", 7)],
  blocks: [{ name: "LAVABO", entities: [circle("0", 0, 0, 250)] }],
  entities: [
    lwpolyline("EU-Evacuations", [[0, 0], [12000, 0], [12000, 8000]]),
    line("EF-Alimentation", 0, 2000, 9000, 2000),
    line("EF-Alimentation", 9000, 2000, 9000, 5000),
    insert("Appareils", "LAVABO", 3000, 2000),
    insert("Appareils", "LAVABO", 6000, 2000),
    insert("Appareils", "LAVABO", 9000, 5000),
    text("Cartouche", 0, -1500, 250, "Plan fictif - Echelle 1/50"),
  ],
});

armyTest("CAD02 reads a DXF of the dossier: layers, quantities and a scaled PDF for the métré", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 240_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-CAD02`, title: "Plan DXF fictif" }, army);
  const { client } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(directory, { recursive: true });
  const fileName = "reseaux-fictifs.dxf", plotName = "reseaux-fictifs (tracé 1-50).pdf";
  await writeFile(path.join(directory, fileName), FICTIONAL_PLAN);
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  // The fiche is edited from the overview: hydration is waited for directly before the hidden file input is set.
  await waitForHydration(browser);
  await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first().setInputFiles(path.join(directory, fileName));
  await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
  const stored = async (name: string) => {
    const result = await client.from("affaire_intake_documents").select("id,mime_type,storage_path,upload_status")
      .eq("project_id", ids.projectId).eq("file_name", name);
    if (result.error) throw new Error(`Owned CAD read failed: ${result.error.code}`);
    return result.data.filter(doc => doc.upload_status === "uploaded");
  };
  await expect.poll(async () => (await stored(fileName)).length, { timeout: 60_000 }).toBe(1);
  const [original] = await stored(fileName);

  // The drawing is read in the browser and drawn in the preview of the dossier.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${original.id}#intake`);
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(screen.getByText("4 calques · 32 m de tracé · 3 blocs", { exact: true })).toBeVisible({ timeout: 60_000 });
  const inked = () => browser.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".document-cad-stage-large > canvas") ?? document.querySelector<HTMLCanvasElement>(".document-cad-stage > canvas");
    const pixels = canvas?.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let at = 0; pixels && at < pixels.length; at += 4) if (pixels[at + 3] > 0 && pixels[at] + pixels[at + 1] + pixels[at + 2] < 720) count += 1;
    return count;
  });
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(200);
  const compact = await app.screenshot("cad02-preview");

  await screen.getByRole("button", "Calques et quantités", { exact: true }).click();
  await expect(screen.getByRole("heading", "Quantités lues", { exact: true })).toBeVisible();
  const totals = () => browser.evaluate(() => Object.fromEntries([...document.querySelectorAll(".document-cad-panel dl > div")]
    .map(row => [row.querySelector("dt")?.textContent ?? "", row.querySelector("dd")?.textContent ?? ""])));
  expect(await totals()).toEqual({ "Tracé": "32 m", "Tracé des blocs": "4,71 m", "Contours fermés": "0,59 m²", "Blocs posés": "3" });
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(200);
  // The picture is taken once the window has finished opening.
  await expect.poll(() => browser.evaluate(() => getComputedStyle(document.querySelector(".document-cad-dialog") ?? document.body).opacity)).toBe("1");
  const large =await app.screenshot("cad02-layers-and-quantities");
  // Hiding a layer takes its length out of what is read, and showing it again brings it back.
  await screen.getByRole("checkbox", /EF-Alimentation/).uncheck();
  await expect.poll(async () => (await totals())["Tracé"]).toBe("20 m");
  await screen.getByRole("button", "Tout afficher", { exact: true }).click();
  await expect.poll(async () => (await totals())["Tracé"]).toBe("32 m");

  // Use the browser's real Excel worker in the CAD preview, even on this plan without door marks.
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([
    ["Repère", "Code de chiffrage", "Vantaux"], ["Fabricant-011", "P01", 2],
  ]), "RDC");
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([["Repère", "Vantaux"], ["P08", 2]]), "Variante");
  const doorSchedule = path.join(directory, "portes-fictives.xlsx");
  await writeFile(doorSchedule, write(workbook, { type: "buffer", bookType: "xlsx" }));
  await screen.getByText("Portes et quincaillerie", { exact: true }).click();
  const doors = screen.getByRole("region", "Portes et quincaillerie", { exact: true });
  await doors.getByLabel("Nomenclature des portes (CSV ou Excel)", { exact: true }).setInputFiles(doorSchedule);
  await expect(doors.getByText(/^Feuille « Variante » · 1 ligne/)).toBeVisible();
  await doors.getByText("Choisir les feuilles et les colonnes", { exact: true }).click();
  await doors.getByRole("group", "Variante", { exact: true }).getByLabel("Importer cette feuille", { exact: true }).uncheck();
  const groundFloor = doors.getByRole("group", "RDC", { exact: true });
  await groundFloor.getByLabel("Choisir les colonnes à la main", { exact: true }).check();
  await groundFloor.getByLabel("repère", { exact: true }).selectOption({ value: "1" });
  await doors.getByRole("button", "Appliquer à l’import", { exact: true }).click();
  await expect(doors.getByText(/^Feuille « RDC » · 1 ligne.*repère « Code de chiffrage »/)).toBeVisible();
  await expect(doors.getByText(/^Feuille « Variante » · 1 ligne/)).toHaveCount(0);

  // The plotted PDF joins the dossier at the scale the plan announces.
  await screen.getByRole("button", "Ajouter le tracé PDF au dossier", { exact: true }).click();
  await expect(screen.getByText(`« ${plotName} » est dans le dossier : 1/50 sur une feuille de 260 × 224 mm.`, { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(screen.getByText("L’échelle est celle que le plan annonce.", { exact: true })).toBeVisible();
  await expect.poll(async () => (await stored(plotName)).length, { timeout: 60_000 }).toBe(1);
  const [plot] = await stored(plotName);
  expect(plot.mime_type).toBe("application/pdf");
  const download = await client.storage.from("affaire-intake").download(plot.storage_path!);
  expect(download.error).toBeNull();
  const pages = (await PDFDocument.load(await download.data!.arrayBuffer())).getPages();
  expect(pages).toHaveLength(1);
  // 260 × 224 mm in points: at 1/50 a millimetre of the sheet is 50 mm of the plan.
  const { width, height } = pages[0].getSize();
  expect(Math.abs(width - 260 * 72 / 25.4)).toBeLessThan(0.5);
  expect(Math.abs(height - 224 * 72 / 25.4)).toBeLessThan(0.5);
  await recordEvidence(army, "cad-drawing", { original: fileName, plot: plotName, sheet_mm: [260, 224], scale: "1/50",
    totals: { length_m: 32, blockLength_m: 4.71, blocks: 3 }, screenshots: [compact, large].map(file => path.basename(file)),
    scope: "Fictional DXF read in the browser: layers, quantities, and its plotted PDF added to the dossier. No DWG or RVT geometry." });
});

armyTest("CAD03 converts a DWG of the dossier and reads it: layers, quantities and a scaled PDF for the métré", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 300_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-CAD03`, title: "Plan DWG" }, army);
  const { client } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(directory, { recursive: true });
  // LibreDWG's own sample drawing (src/test/fixtures/cad/NOTICE.md) as saved in the 2018 and in the 2000 format, and the
  // first bytes of a DWG saved by AutoCAD R12.
  const fileName = "tables-libredwg.dwg", olderName = "tables-libredwg-2000.dwg", oldName = "format-r12.dwg", plotName = "tables-libredwg (tracé 1-5000).pdf";
  await copyFile(path.resolve("src/test/fixtures/cad/libredwg-example-2018.dwg"), path.join(directory, fileName));
  await copyFile(path.resolve("src/test/fixtures/cad/libredwg-example-2000.dwg"), path.join(directory, olderName));
  await writeFile(path.join(directory, oldName), Buffer.concat([Buffer.from("AC1009"), Buffer.alloc(4090)]));
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  // The fiche is edited from the overview: hydration is waited for directly before the hidden file input is set.
  await waitForHydration(browser);
  await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first()
    .setInputFiles([fileName, olderName, oldName].map(name => path.join(directory, name)));
  await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
  const stored = async (name: string) => {
    const result = await client.from("affaire_intake_documents").select("id,mime_type,storage_path,upload_status,issues")
      .eq("project_id", ids.projectId).eq("file_name", name);
    if (result.error) throw new Error(`Owned CAD read failed: ${result.error.code}`);
    return result.data.filter(doc => doc.upload_status === "uploaded");
  };
  await expect.poll(async () => (await stored(fileName)).length + (await stored(olderName)).length + (await stored(oldName)).length, { timeout: 60_000 }).toBe(3);
  const [original] = await stored(fileName), [older] = await stored(olderName), [old] = await stored(oldName);
  // The notice comes with the classification, a moment after the deposit.
  await expect.poll(async () => (await stored(fileName))[0]?.issues ?? [], { timeout: 60_000 })
    .toEqual(expect.arrayContaining([expect.stringContaining("Original DWG conservé")]));

  // The server converts the DWG, and the browser reads its DXF like any other.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${original.id}#intake`);
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(screen.getByText("3 calques · 103,94 m de tracé · 10 blocs", { exact: true })).toBeVisible({ timeout: 120_000 });
  const inked = () => browser.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".document-cad-stage-large > canvas") ?? document.querySelector<HTMLCanvasElement>(".document-cad-stage > canvas");
    const pixels = canvas?.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let at = 0; pixels && at < pixels.length; at += 4) if (pixels[at + 3] > 0 && pixels[at] + pixels[at + 1] + pixels[at + 2] < 720) count += 1;
    return count;
  });
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(200);
  const compact = await app.screenshot("cad03-preview");

  await screen.getByRole("button", "Calques et quantités", { exact: true }).click();
  await expect(screen.getByRole("heading", "Quantités lues", { exact: true })).toBeVisible();
  await expect(screen.getByText("DWG AutoCAD 2018, converti par LibreDWG · 3 calques · 103,94 m de tracé · 10 blocs", { exact: true })).toBeVisible();
  // The spaces of a French number are not those of the keyboard.
  const totals = () => browser.evaluate(() => Object.fromEntries([...document.querySelectorAll(".document-cad-panel dl > div")]
    .map(row => [row.querySelector("dt")?.textContent ?? "", (row.querySelector("dd")?.textContent ?? "").replace(/\s/g, " ")])));
  // The 2018 export supplies spline control points and matches the reference DXF at the displayed precision.
  expect(await totals()).toEqual({ "Tracé": "103,94 m", "Tracé des blocs": "6 019,55 m", "Contours fermés": "133,6 m²", "Hachures": "0,12 m²", "Blocs posés": "10" });
  const splineApproximation = screen.getByText("2 splines sont tracées par leurs points de passage : leur longueur est approchée.", { exact: true });
  await expect(splineApproximation).toHaveCount(0);
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(200);
  await expect.poll(() => browser.evaluate(() => getComputedStyle(document.querySelector(".document-cad-dialog") ?? document.body).opacity)).toBe("1");
  const large = await app.screenshot("cad03-layers-and-quantities");
  await screen.getByRole("checkbox", /Tavolo 2/).uncheck();
  await expect.poll(async () => (await totals())["Tracé"]).toBe("88,64 m");
  await screen.getByRole("button", "Tout afficher", { exact: true }).click();
  await expect.poll(async () => (await totals())["Tracé"]).toBe("103,94 m");

  // The plotted PDF of the converted drawing joins the dossier, to scale.
  await screen.getByRole("button", "Ajouter le tracé PDF au dossier", { exact: true }).click();
  await expect(screen.getByText(`« ${plotName} » est dans le dossier : 1/5000 sur une feuille de 703 × 586 mm.`, { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect.poll(async () => (await stored(plotName)).length, { timeout: 60_000 }).toBe(1);
  const [plot] = await stored(plotName);
  const download = await client.storage.from("affaire-intake").download(plot.storage_path!);
  expect(download.error).toBeNull();
  const pages = (await PDFDocument.load(await download.data!.arrayBuffer())).getPages();
  expect(pages).toHaveLength(1);
  const { width, height } = pages[0].getSize();
  expect(Math.abs(width - 703 * 72 / 25.4)).toBeLessThan(0.5);
  expect(Math.abs(height - 586 * 72 / 25.4)).toBeLessThan(0.5);

  // The 2000 conversion still approximates the two splines and must report the native names of unread objects.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${older.id}#intake`);
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(screen.getByText("3 calques · 103,63 m de tracé · 10 blocs", { exact: true })).toBeVisible({ timeout: 120_000 });
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(200);
  await screen.getByRole("button", "Calques et quantités", { exact: true }).click();
  await expect(screen.getByText("DWG AutoCAD 2000, converti par LibreDWG · 3 calques · 103,63 m de tracé · 10 blocs", { exact: true })).toBeVisible();
  expect(await totals()).toEqual({ "Tracé": "103,63 m", "Tracé des blocs": "6 019,55 m", "Contours fermés": "133,6 m²", "Hachures": "0,12 m²", "Blocs posés": "10" });
  await expect(splineApproximation).toBeVisible();
  await screen.getByText("Objets non lus (14)", { exact: true }).click();
  await expect(screen.getByText("WIPEOUT × 2", { exact: true })).toBeVisible();
  await expect(screen.getByText("ACAD_TABLE × 1", { exact: true })).toBeVisible();
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(200);
  await expect.poll(() => browser.evaluate(() => getComputedStyle(document.querySelector(".document-cad-dialog") ?? document.body).opacity)).toBe("1");
  const olderFormat = await app.screenshot("cad03-format-2000");

  // The conversion is the dossier's: it answers who reads the affaire, says what it does not convert, and nothing else.
  const drawing = (documentId: string) => `/api/affaires/${ids.projectId}/intake/files/${documentId}/drawing`;
  const answers = await browser.evaluate(async ([converted, read, refused, plotted]) => {
    const ask = async (url: string, credentials: RequestCredentials = "same-origin") => {
      const response = await fetch(url, { credentials });
      const body = await response.text();
      return { status: response.status, type: response.headers.get("content-type"), cache: response.headers.get("cache-control"),
        start: body.slice(0, 16), code: response.ok ? null : (JSON.parse(body) as { error?: { code?: string } }).error?.code ?? null };
    };
    return { converted: await ask(converted), read: await ask(read), anonymous: await ask(converted, "omit"), refused: await ask(refused), plotted: await ask(plotted) };
  }, [drawing(original.id), drawing(older.id), drawing(old.id), drawing(plot.id)]);
  expect(answers.converted).toMatchObject({ status: 200, type: expect.stringContaining("text/plain"), cache: "private, no-store", code: null });
  // LibreDWG signs the DXF it writes on its first two lines.
  expect(answers.converted.start.replace(/\s+/g, " ")).toMatch(/^999 LibreDWG/);
  // The DXF of an older format is not LibreDWG's own: it starts with the header the conversion writes.
  expect(answers.read).toMatchObject({ status: 200, type: expect.stringContaining("text/plain"), cache: "private, no-store", code: null });
  expect(answers.read.start.replace(/\s+/g, " ")).toMatch(/^0 SECTION 2 HEAD/);
  expect(answers.anonymous.status).toBe(401);
  expect(answers.refused).toMatchObject({ status: 422, code: "DWG_CONVERSION_OLD_FORMAT", cache: "private, no-store" });
  expect(answers.plotted).toMatchObject({ status: 400, code: "CAD_DRAWING_NOT_DWG" });

  // A DWG the converter does not take keeps what its file says, with the way out.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${old.id}#intake`);
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(screen.getByText("Format DWG AutoCAD R11/R12", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(screen.getByText("Ce DWG est enregistré dans un format antérieur à AutoCAD R13, que MergeOne ne convertit pas. Enregistrez-le au format DWG 2000 ou plus récent, ou en DXF, puis déposez-le à nouveau.", { exact: true })).toBeVisible();
  const refused = await app.screenshot("cad03-old-format");
  await recordEvidence(army, "cad-dwg", { original: fileName, sha256: createHash("sha256").update(await client.storage.from("affaire-intake").download(original.storage_path!).then(async file => Buffer.from(await file.data!.arrayBuffer()))).digest("hex"),
    plot: plotName, sheet_mm: [703, 586], scale: "1/5000",
    totals: { length_m: 103.94, blockLength_m: 6019.55, closedArea_m2: 133.6, hatchArea_m2: 0.12, blocks: 10 },
    autoCad2000: { length_m: 103.63, approximationWarning: true, unread: ["WIPEOUT × 2", "ACAD_TABLE × 1"] },
    screenshots: [compact, large, olderFormat, refused].map(file => path.basename(file)),
    scope: "LibreDWG's sample DWG (AutoCAD 2018) converted on the server in a locked process and read in the browser: layers, quantities, plotted PDF. The same drawing saved in the 2000 format is read by LibreDWG in the same locked process, its DXF written from that reading, with approximate splines and native names for unread entities. A DWG in the R12 format is refused by name. No RVT geometry." });
});

// The image a model carries: 64 × 48 pixels, a blue rectangle on grey, made for this journey.
const FICTIONAL_THUMBNAIL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAEAAAAAwCAIAAAAuKetIAAAAUElEQVR42u3YMQ0AIBAEwTeDMowhkIICAa8CkksmWQPTbu1zoysAAAAAAACAAMCY638AAAAAAAAAAAAAAAAAAAAAAAAA6QBzFwAAAAAA4EUNNR3xf74aap4AAAAASUVORK5CYII=", "base64");

armyTest("CAD04 reads a FreeCAD model of the dossier: objects with their dimensions, sketches measured and plotted", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 300_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-CAD04`, title: "Maquette FreeCAD fictive" }, army);
  const { client } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(directory, { recursive: true });
  // Two fictional documents written in the shape FreeCAD saves, no real model: a boiler room with two sketches
  // (its walls, 4 m by 2 m, and a hole of 250 mm in radius), and the same room without a sketch but with its image.
  const fileName = "chaufferie-fictive.FCStd", plainName = "ballon-fictif.fcstd", plotName = "chaufferie-fictive (tracé 1-20).pdf";
  const bytes = fcstd(documentXml(SKETCHED_ROOM));
  await writeFile(path.join(directory, fileName), bytes);
  await writeFile(path.join(directory, plainName), fcstd(documentXml(BOILER_ROOM), { "thumbnails/Thumbnail.png": FICTIONAL_THUMBNAIL }));
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  // The fiche is edited from the overview: hydration is waited for directly before the hidden file input is set.
  await waitForHydration(browser);
  const upload = browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first();
  await expect(upload).toHaveAttribute("accept", /\.fcstd/);
  await upload.setInputFiles([fileName, plainName].map(name => path.join(directory, name)));
  await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
  const stored = async (name: string) => {
    const result = await client.from("affaire_intake_documents").select("id,mime_type,storage_path,upload_status,document_kind,issues")
      .eq("project_id", ids.projectId).eq("file_name", name);
    if (result.error) throw new Error(`Owned CAD read failed: ${result.error.code}`);
    return result.data.filter(doc => doc.upload_status === "uploaded");
  };
  await expect.poll(async () => (await stored(fileName)).length + (await stored(plainName)).length, { timeout: 60_000 }).toBe(2);
  // The notice comes with the classification, a moment after the deposit.
  await expect.poll(async () => (await stored(fileName))[0]?.issues ?? [], { timeout: 60_000 })
    .toEqual(expect.arrayContaining([expect.stringContaining("Original FreeCAD conservé")]));
  const [original] = await stored(fileName), [plain] = await stored(plainName);
  expect(original).toMatchObject({ mime_type: "application/octet-stream", document_kind: "plans" });
  // The dossier keeps the archive as it was deposited.
  const kept = await client.storage.from("affaire-intake").download(original.storage_path!);
  expect(kept.error).toBeNull();
  expect(createHash("sha256").update(Buffer.from(await kept.data!.arrayBuffer())).digest("hex")).toBe(createHash("sha256").update(bytes).digest("hex"));

  // The sketches are read in the browser and drawn in the preview of the dossier, one layer a sketch.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${original.id}#intake`);
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(screen.getByText("2 calques · 13,57 m de tracé", { exact: true })).toBeVisible({ timeout: 60_000 });
  const inked = () => browser.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".document-cad-stage-large > canvas") ?? document.querySelector<HTMLCanvasElement>(".document-cad-stage > canvas");
    const pixels = canvas?.getContext("2d")?.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let at = 0; pixels && at < pixels.length; at += 4) if (pixels[at + 3] > 0 && pixels[at] + pixels[at + 1] + pixels[at + 2] < 720) count += 1;
    return count;
  });
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(200);
  const compact = await app.screenshot("cad04-sketches-preview");

  await screen.getByRole("button", "Calques et quantités", { exact: true }).click();
  await expect(screen.getByRole("heading", "Quantités lues", { exact: true })).toBeVisible();
  await expect(screen.getByText(/^Esquisses de la maquette FreeCAD 1\.0 · /)).toBeVisible();
  const totals = () => browser.evaluate(() => Object.fromEntries([...document.querySelectorAll(".document-cad-panel dl > div")]
    .map(row => [row.querySelector("dt")?.textContent ?? "", row.querySelector("dd")?.textContent ?? ""])));
  expect(await totals()).toEqual({ "Tracé": "13,57 m", "Contours fermés": "0,2 m²" });
  // What the model holds is listed beside its sketches: the pipe's length is the one FreeCAD wrote, 4 250,5 mm.
  const table = (label: string) => browser.evaluate((name) => [...document.querySelectorAll(`.document-cad-dialog table[aria-label="${name}"] tbody tr`)]
    .map(row => [...row.querySelectorAll("td")].map(cell => (cell.textContent ?? "").replace(/\s/gu, " "))), label);
  expect(await table("Objets par nature")).toEqual([["SketchObject", "2", ""], ["Box", "1", "0,8 m"], ["Pipe Segment", "1", "4,25 m"], ["Wall", "1", ""], ["Wire", "1", ""]]);
  expect(await table("Objets et dimensions")).toEqual(expect.arrayContaining([["Départ chauffage", "Pipe Segment", "Diamètre 33,7 mm · Longueur 4 250,5 mm"]]));
  await expect.poll(inked, { timeout: 15_000 }).toBeGreaterThan(200);
  // The picture is taken once the window has finished opening.
  await expect.poll(() => browser.evaluate(() => getComputedStyle(document.querySelector(".document-cad-dialog") ?? document.body).opacity)).toBe("1");
  const large = await app.screenshot("cad04-sketches-and-objects");
  // A sketch is a layer: hiding the holes leaves the four walls.
  await screen.getByRole("checkbox", /Réservations/).uncheck();
  await expect.poll(async () => (await totals())["Tracé"]).toBe("12 m");
  await screen.getByRole("button", "Tout afficher", { exact: true }).click();
  await expect.poll(async () => (await totals())["Tracé"]).toBe("13,57 m");

  // The sketches are plotted to scale like any drawing, and the PDF joins the dossier.
  await screen.getByRole("button", "Ajouter le tracé PDF au dossier", { exact: true }).click();
  await expect(screen.getByText(`« ${plotName} » est dans le dossier : 1/20 sur une feuille de 220 × 210 mm.`, { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(screen.getByText("Le plan n’annonce pas d’échelle : c’est la plus grande qui tient sur une feuille A0.", { exact: true })).toBeVisible();
  await expect.poll(async () => (await stored(plotName)).length, { timeout: 60_000 }).toBe(1);
  const [plot] = await stored(plotName);
  expect(plot.mime_type).toBe("application/pdf");
  const download = await client.storage.from("affaire-intake").download(plot.storage_path!);
  expect(download.error).toBeNull();
  const pages = (await PDFDocument.load(await download.data!.arrayBuffer())).getPages();
  expect(pages).toHaveLength(1);
  // 220 × 210 mm in points: at 1/20 the room of 4 m is 200 mm wide on the sheet.
  const { width, height } = pages[0].getSize();
  expect(Math.abs(width - 220 * 72 / 25.4)).toBeLessThan(0.5);
  expect(Math.abs(height - 210 * 72 / 25.4)).toBeLessThan(0.5);

  // A model without a sketch shows the image it carries, and lists its objects in the large view.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${plain.id}#intake`);
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(screen.getByText("Maquette FreeCAD 1.0", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(screen.getByText("4 objets", { exact: true })).toBeVisible();
  await expect.poll(() => browser.evaluate(() => document.querySelector<HTMLImageElement>(".document-cad-summary img")?.naturalWidth ?? 0), { timeout: 15_000 }).toBe(64);
  await screen.getByRole("button", "Objets et dimensions", { exact: true }).click();
  await expect(screen.getByRole("heading", "Objets de la maquette", { exact: true })).toBeVisible();
  expect(await table("Objets par nature")).toEqual([["Box", "1", "0,8 m"], ["Pipe Segment", "1", "4,25 m"], ["Wall", "1", ""], ["Wire", "1", ""]]);
  expect(await table("Objets et dimensions")).toEqual(expect.arrayContaining([["Mur étanche", "Wall", "Surface horizontale 1,2 m² · Volume 3 m³ · Angle 90°"]]));
  await expect.poll(() => browser.evaluate(() => getComputedStyle(document.querySelector(".document-cad-dialog") ?? document.body).opacity)).toBe("1");
  const objects = await app.screenshot("cad04-model-objects");
  await recordEvidence(army, "cad-freecad", { originals: [fileName, plainName], plot: plotName, sheet_mm: [220, 210], scale: "1/20",
    totals: { sketches: 2, length_m: 13.57, objects: 6 }, screenshots: [compact, large, objects].map(file => path.basename(file)),
    scope: "Fictional FreeCAD documents read in the browser: objects with the dimensions the file gives, sketches drawn and measured by layer, and their plotted PDF added to the dossier. No solid is measured." });
});

armyTest("CAD05 reads an IFC model of the dossier: 3D view, quantities by class, type and storey, CSV", {
  session: "army", trace: "off", tags: ["critical", "intake-cad", "local"], timeout: 300_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-CAD05`, title: "Maquette IFC fictive" }, army);
  const { client } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
  await mkdir(directory, { recursive: true });
  // One fictional boiler room written by hand in the two schemas a Revit export comes in, no real model: twelve elements
  // on two storeys, pipes and ducts as extruded shapes, a hose as a faceted one, a wall that declares its quantities.
  const fileName = "chaufferie-fictive.ifc", olderName = "chaufferie-fictive-2x3.IFC";
  const bytes = boilerRoomIfc();
  await writeFile(path.join(directory, fileName), bytes);
  await writeFile(path.join(directory, olderName), boilerRoomIfc({ schema: "IFC2X3" }));
  await app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
  // The fiche is edited from the overview: hydration is waited for directly before the hidden file input is set.
  await waitForHydration(browser);
  const upload = browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first();
  await expect(upload).toHaveAttribute("accept", /\.ifc/);
  await upload.setInputFiles([fileName, olderName].map(name => path.join(directory, name)));
  await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
  const stored = async (name: string) => {
    const result = await client.from("affaire_intake_documents").select("id,mime_type,storage_path,upload_status,document_kind,issues")
      .eq("project_id", ids.projectId).eq("file_name", name);
    if (result.error) throw new Error(`Owned CAD read failed: ${result.error.code}`);
    return result.data.filter(doc => doc.upload_status === "uploaded");
  };
  await expect.poll(async () => (await stored(fileName)).length + (await stored(olderName)).length, { timeout: 60_000 }).toBe(2);
  // The notice comes with the classification, a moment after the deposit.
  await expect.poll(async () => (await stored(fileName))[0]?.issues ?? [], { timeout: 60_000 })
    .toEqual(expect.arrayContaining([expect.stringContaining("Maquette IFC conservée")]));
  const [original] = await stored(fileName), [older] = await stored(olderName);
  expect(original).toMatchObject({ mime_type: "application/octet-stream", document_kind: "plans" });
  // The dossier keeps the model as it was deposited.
  const kept = await client.storage.from("affaire-intake").download(original.storage_path!);
  expect(kept.error).toBeNull();
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  expect(createHash("sha256").update(Buffer.from(await kept.data!.arrayBuffer())).digest("hex")).toBe(sha256);

  // The model is read in the browser and drawn in the preview of the dossier.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${original.id}#intake`);
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(screen.getByText("IFC4 · 12 éléments · 2 niveaux", { exact: true })).toBeVisible({ timeout: 90_000 });
  const view = () => browser.locator(".document-cad-stage > canvas").first();
  const triangles = async () => Number(await view().getAttribute("data-triangles") ?? -1);
  // What the view says it drew, then what is on the screen: its picture has pixels that are not its background.
  // (A WebGL canvas gives its pixels to the screen and keeps none to read back.)
  await expect.poll(triangles, { timeout: 30_000 }).toBe(448);
  const painted = async (screenshot: string) => {
    const box = await view().boundingBox();
    if (!box) return -1;
    return browser.evaluate(async ({ png, box }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const scale = image.naturalWidth / window.innerWidth;
      const pixels = context.getImageData(Math.ceil(box.x * scale) + 2, Math.ceil(box.y * scale) + 2, Math.floor(box.width * scale) - 4, Math.floor(box.height * scale) - 4).data;
      // The background of the view is one pale colour: that of its first pixel, in a corner the model does not reach.
      let count = 0;
      for (let at = 0; at < pixels.length; at += 4) if (Math.abs(pixels[at] - pixels[0]) + Math.abs(pixels[at + 1] - pixels[1]) + Math.abs(pixels[at + 2] - pixels[2]) > 24) count += 1;
      return count;
    }, { png: (await readFile(screenshot)).toString("base64"), box });
  };
  const compact = await app.screenshot("cad05-model-preview");
  expect(await painted(compact)).toBeGreaterThan(1_000);

  await screen.getByRole("button", "Vue 3D et quantités", { exact: true }).click();
  await expect(screen.getByRole("heading", "Quantités lues", { exact: true })).toBeVisible();
  await expect(screen.getByText("Écrite par Atelier fictif 1.0 · IFC4 · 12 éléments · 2 niveaux", { exact: true })).toBeVisible();
  // One view at a time: the large one took the place of the small one.
  await expect(browser.locator(".document-cad-stage > canvas")).toHaveCount(1);
  await expect.poll(triangles, { timeout: 30_000 }).toBe(448);
  const shown = () => browser.evaluate(() => document.querySelector(".document-cad-panel dl dd")?.textContent ?? "");
  const table = () => browser.evaluate(() => [...document.querySelectorAll('.document-cad-dialog table[aria-label="Quantités par type"] tbody tr')]
    .map(row => [...row.children].map(cell => (cell.textContent ?? "").replace(/\s/gu, " "))));
  // Runs read in the shapes: three PVC pipes of 4,25 m, 1,75 m and 0,06 m; a duct of 3 m and a stub the ports of which are
  // 0,25 m apart, both 400 × 350 mm; the collector declares 3,1 m; the hose, a faceted shape, is measured: « ≈ ».
  // A class adds up its own lengths; the wall declares its length, its area and its volume.
  expect(await table()).toEqual([
    ["Gaines IfcDuctSegment", "2", "3,25 m"],
    ["Gaine rectangulaire:Soufflage 400 × 350 mm", "2", "3,25 m"],
    ["Raccords de tuyauterie IfcPipeFitting", "2", ""],
    ["Coude PVC:87°", "2", ""],
    ["Tuyaux IfcPipeSegment", "6", "≈ 12,36 m"],
    ["Collecteur:Fonte Ø 160 mm", "1", "3,1 m"],
    ["Flexible:Raccordement", "1", "≈ 1,2 m"],
    ["Tuyau cuivre:Alimentation Ø 40 mm", "1", "2 m"],
    ["Tuyau PVC:Évacuation Ø 110 mm", "3", "6,06 m"],
    ["Appareils sanitaires IfcSanitaryTerminal", "1", ""],
    ["Lavabo:Standard", "1", ""],
    ["Murs IfcWall", "1", "5 m"],
    ["Sans type Surface 13,14 m² · Volume 2,63 m³", "1", "5 m"],
  ]);
  expect(await shown()).toBe("12");
  // The picture is taken once the window has finished opening.
  await expect.poll(() => browser.evaluate(() => getComputedStyle(document.querySelector(".document-cad-dialog") ?? document.body).opacity)).toBe("1");
  const large = await app.screenshot("cad05-model-and-quantities");
  expect(await painted(large)).toBeGreaterThan(1_000);

  // A storey narrows the quantities and the view together: the basement holds the ducts, the copper pipe and the hose.
  const storey = screen.getByRole("combobox", "Niveau", { exact: true });
  await storey.selectOption({ label: "Sous-sol" });
  await expect.poll(shown).toBe("4");
  await expect.poll(table).toEqual([
    ["Gaines IfcDuctSegment", "2", "3,25 m"],
    ["Gaine rectangulaire:Soufflage 400 × 350 mm", "2", "3,25 m"],
    ["Tuyaux IfcPipeSegment", "2", "≈ 3,2 m"],
    ["Flexible:Raccordement", "1", "≈ 1,2 m"],
    ["Tuyau cuivre:Alimentation Ø 40 mm", "1", "2 m"],
  ]);
  await expect.poll(triangles).toBe(76);
  // A class hidden leaves the view and the quantities.
  await screen.getByRole("checkbox", "Gaines (IfcDuctSegment), 2 éléments", { exact: true }).uncheck();
  await expect.poll(triangles).toBe(52);
  await expect.poll(shown).toBe("2");
  const basement = await app.screenshot("cad05-basement-pipes");
  // What is shown is what is exported: the pipes of the basement.
  const file = await browser.waitForDownload(() => screen.getByRole("button", "Exporter les quantités (CSV)", { exact: true }).click(), { timeout: 30_000 });
  // The browser names a download in the encoding of its locale: without a UTF-8 one (LANG=C.UTF-8) it gives up on « é » and calls the file « download ».
  expect(file.suggestedFilename).toBe("chaufferie-fictive - quantités.csv");
  const csv = (await readFile(await resolveDownload(file), "utf8")).replace(/^\uFEFF/u, "").trim().split("\r\n");
  expect(csv).toEqual([
    "Classe IFC;Nature;Type;Section;Niveau;Nombre;Longueur (m);Longueurs approchées;Surface (m²);Volume (m³)",
    "IfcPipeSegment;Tuyaux;Flexible:Raccordement;;Sous-sol;1;1,2;1;;",
    "IfcPipeSegment;Tuyaux;Tuyau cuivre:Alimentation;Ø 40 mm;Sous-sol;1;2;;;",
  ]);
  // The collector is on no storey.
  await screen.getByRole("button", "Tout afficher", { exact: true }).click();
  await storey.selectOption({ label: "Hors niveau" });
  await expect.poll(table).toEqual([["Tuyaux IfcPipeSegment", "1", "3,1 m"], ["Collecteur:Fonte Ø 160 mm", "1", "3,1 m"]]);
  await expect.poll(triangles).toBe(40);
  await storey.selectOption({ label: "Tous les niveaux" });
  await expect.poll(triangles).toBe(448);
  // Closing the large view brings the small one back, on a context of its own, with the whole model.
  await browser.keyboard.press("Escape");
  await expect(screen.getByRole("heading", "Quantités lues", { exact: true })).toBeHidden();
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(browser.locator(".document-cad-stage > canvas")).toHaveCount(1);
  await expect.poll(triangles, { timeout: 30_000 }).toBe(448);
  expect(await painted(await app.screenshot("cad05-model-preview-again"))).toBeGreaterThan(1_000);

  // The same room as Revit 2019 and older write it: the classes are those of IFC2X3, the quantities are the same.
  await app.open(`/dashboard/affaires/${ids.projectId}?intakeDocument=${older.id}#intake`);
  await expect(screen.getByRole("dialog", "Documents du dossier", { exact: true })).toBeVisible();
  await expect(screen.getByText("IFC2X3 · 12 éléments · 2 niveaux", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect.poll(triangles, { timeout: 30_000 }).toBe(448);
  await screen.getByRole("button", "Vue 3D et quantités", { exact: true }).click();
  await expect(screen.getByRole("heading", "Quantités lues", { exact: true })).toBeVisible();
  expect((await table()).filter(row => /^Tuyaux, gaines|^Tuyau PVC|^Gaine/u.test(row[0]))).toEqual([
    ["Tuyaux, gaines et chemins de câbles IfcFlowSegment", "8", "≈ 15,61 m"],
    ["Gaine rectangulaire:Soufflage 400 × 350 mm", "2", "3,25 m"],
    ["Tuyau PVC:Évacuation Ø 110 mm", "3", "6,06 m"],
  ]);
  await recordEvidence(army, "cad-ifc", { originals: [fileName, olderName], sha256, elements: 12, storeys: ["Sous-sol", "Rez-de-chaussée"], triangles: 448,
    totals: { pipes_m: 12.36, ducts_m: 3.25, wall_m: 5, wall_m2: 13.14, wall_m3: 2.63 }, screenshots: [compact, large, basement].map(file => path.basename(file)),
    scope: "Fictional IFC models (IFC4 and IFC2X3) read in the browser by web-ifc: elements counted by class, type and storey, lengths read in the extruded shapes, in the ports or declared, drawn in 3D by the in-house WebGL view, and their CSV. No real model is read here." });
});
