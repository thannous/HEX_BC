import { createCanvas } from "@napi-rs/canvas";
import { boilerRoomIfc } from "@/lib/cad/ifc.test-utils";
import { createHash, randomUUID } from "node:crypto";
import { zipSync } from "fflate";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { cmyk, PDFDocument, StandardFonts } from "pdf-lib";
import * as XLSX from "xlsx";

import { buildAffaireIntakeStoragePath } from "@/lib/affaires/intake";
import { duplicateEstimateViaApi, nativeTest as test, expect, localClient, loginWithUi } from "../takeoff/native-ui";
import { querySql } from "../local/calculation-gate-support";
import { pdfText } from "../local/engine-v3-emission-support";
import { recordEvidence } from "./fixtures";
import { waitForHydration } from "./hydration-support";

test("A complete dossier keeps its originals separate until lots and pieces are approved", {
  session: "army", tags: ["critical", "local"], timeout: 120_000,
}, async ({ ui: page }) => {
  await loginWithUi(page);
  const created = await page.request.post("/api/estimates", { data: {
    project: { name: page.army.runPrefix+"-Consultation" }, version: { title: "Dossier fictif", expected_calc_engine_version: 3 },
  } });
  expect(created.status()).toBe(201);
  const {data:{project:{id:projectId}}}=await created.json() as {data:{project:{id:string}}};
  await page.app.open("/dashboard/affaires/"+projectId+"?view=dossier");
  await waitForHydration(page.browser);
  await page.getByRole("button",{name:"Dossier ou ZIP"}).click();
  const longName = "Plan_" + "Ventilation_".repeat(15) + "Rev02.txt";
  const zip=zipSync({"Lot 12_Plumbing/CCTP.txt":Buffer.from("Alimentations sanitaires"),["Lot 18_Ventilation/" + longName]:Buffer.from("Bouches"),"maquette.nwd":Buffer.from("original"),
    "Lot 18_Ventilation/Copie.txt":Buffer.from("Alimentations sanitaires"),
    "Lot 12_Plumbing/PLB-DET-019_Planning-general_Rev02.txt":Buffer.from("Planification des travaux")});
  await page.getByLabel("Archive du dossier").setInputFiles({name:"dossier.zip",mimeType:"application/zip",buffer:Buffer.from(zip)});
  await page.getByRole("checkbox",{name:/Lot 18 - Ventilation/}).uncheck();
  await expect(page.getByRole("button", { name: "Ajouter des pièces complémentaires" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ajoutez le dossier de consultation" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Continuer en manuel" })).toHaveCount(0);
  await page.getByRole("button",{name:"Valider les lots"}).click();
  await expect(page.getByRole("button",{name:"Ajouter la sélection (1)"})).toBeDisabled();
  await page.getByRole("button",{name:"Vue d'ensemble",exact:true}).click();
  await expect(page.getByText("1 pièce à vérifier",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Vérifier les pièces",exact:true}).click();
  await page.getByRole("button",{name:"Écartées 1",exact:true}).click();
  await expect(page.getByText(/^Écartée \(doublon exact\) - pièce \d+$/)).toBeVisible();
  await expect(page.getByRole("combobox",{name:/Décision pour .*Copie.txt/})).toHaveValue("skip");
  await page.getByRole("button",{name:"À vérifier 1",exact:true}).click();
  const search = page.getByRole("searchbox",{name:"Rechercher une pièce"});
  await search.fill("PLB-DET-019");
  await expect(page.getByText("Planning general",{exact:true})).toBeVisible();
  await search.fill("planning general");
  await page.getByRole("button",{name:/Planning general.*Nom d'origine.*PLB-DET-019/}).click();
  await expect(page.getByRole("link",{name:/Télécharger l'original.*Rev02/})).toBeVisible();
  await page.getByRole("button",{name:"Sélectionner ce groupe (1)"}).click();
  await page.getByRole("button",{name:"Garder pour information"}).click();
  await page.getByRole("button",{name:"Annuler le dernier tri"}).click();
  await page.getByRole("combobox",{name:/Décision pour .*PLB-DET-019/}).selectOption({value:"reference"});
  const {client}=await localClient();
  const documents=async()=>client.from("affaire_intake_documents").select("file_name").eq("project_id",projectId);
  expect((await documents()).data).toEqual([]);
  await page.getByRole("button",{name:"Ajouter la sélection (1)"}).click();
  await expect(page.getByText(/pièces? prêtes? dans le dossier/)).toBeVisible({timeout:30000});
  expect((await documents()).data).toEqual([{file_name:"CCTP.txt"}]);
  // Completed imports remain visible in the working folder.
  await page.getByRole("button", { name: "Revoir les lots" }).click();
  await page.getByRole("button", { name: "Originaux 5" }).click();
  await expect(page.getByRole("link",{name:/maquette.nwd/})).toBeVisible();
  const directory = path.resolve(".e2e/army/critical/artifacts/dossier-complet", page.army.runPrefix);
  for (const lot of ["Lot 01.01", "Lot 01.02"]) {
    const subdirectory = path.join(directory, lot);
    await mkdir(subdirectory, { recursive: true });
    await writeFile(path.join(subdirectory, "notice.txt"), lot);
  }
  const source = path.join(directory, "Lot 01.01");
  const plan = await PDFDocument.create();
  const firstSheet = plan.addPage();
  firstSheet.drawText("Plan fictif");
  // Exercise PDF.js colour conversion in the worker, also when the dossier
  // reopens the same page in the preview.
  firstSheet.drawRectangle({
    x: firstSheet.getWidth() / 2 - 60, y: firstSheet.getHeight() / 2 - 60,
    width: 120, height: 120, color: cmyk(0, 1, 0, 0),
  });
  plan.addPage([842, 595]).drawText("Suite");
  plan.addPage([1200, 120]).drawText("Bandeau");
  for (let n = 4; n <= 162; n++) plan.addPage().drawText("Feuille " + n);
  plan.addPage([1200, 100]).drawText("Annexe A");
  plan.addPage([1200, 100]).drawText("Annexe B");
  await mkdir(path.join(source, "Plans généraux"));
  await mkdir(path.join(source, "Détails"));
  await writeFile(path.join(source,"Plans généraux","Dessin.pdf"), await plan.save());
  await writeFile(path.join(source,"Détails","Dessin.dwg"), await readFile("src/test/fixtures/cad/libredwg-example-2018.dwg"));
  await writeFile(path.join(source,"Chaufferie.ifc"), boilerRoomIfc());
  await writeFile(path.join(source,"Photo.png"), createCanvas(40,40).toBuffer("image/png"));
  await writeFile(path.join(source,"Notice.docx"), await readFile("e2e/fixtures/word/intake-word.docx"));
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Collecteur fictif"]]), "Liste");
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Collier fictif"]]), "Autres");
  await writeFile(path.join(source,"Quantites.xlsx"), XLSX.write(book,{type:"buffer",bookType:"xlsx"}));
  await page.getByRole("button", { name: "Gérer les dépôts" }).click();
  await page.getByLabel("Dossier de consultation complet").setInputFiles(directory);
  await page.getByRole("checkbox", { name: /Lot 01\.01/ }).check();
  await page.getByRole("checkbox", { name: /Lot 01\.02/ }).check();
  await page.getByRole("button", { name: "Originaux 13" }).click();
  await expect(page.getByRole("link", { name: /Lot 01\.02\/notice\.txt/ })).toBeVisible();
  await page.getByRole("button",{name:"Valider les lots"}).click();
  await page.getByRole("button",{name:"Plans à étudier 2",exact:true}).click();
  await expect(page.getByRole("button",{name:/1\. Plans d'ensemble/})).toBeVisible();
  await expect(page.getByRole("button",{name:/2\. Détails et coupes/})).toBeVisible();
  await page.getByRole("button",{name:"Commencer la lecture",exact:true}).click();
  await expect(page.getByRole("img",{name:/Dessin.pdf.*page 1/})).toBeVisible({timeout:30000});
  const magentaPatch = () => page.browser.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[aria-label="Dessin.pdf - page 1"]');
    const pixel = canvas?.getContext("2d")?.getImageData(canvas.width >>> 1, canvas.height >>> 1, 1, 1).data;
    // Magenta is [234, 2, 140] with the installed ICC profile. The fallback
    // without that profile or the conversion module produces [251, 49, 153].
    return !!pixel && pixel[0] > 210 && pixel[1] < 23 && pixel[2] > 110 && pixel[2] < 165 && pixel[3] === 255;
  });
  await expect.poll(magentaPatch).toBe(true);
  await expect(page.getByRole("button",{name:"Fichier précédent",exact:true})).toBeDisabled();
  await page.getByRole("button",{name:"Fichier suivant",exact:true}).click();
  await expect(page.getByRole("img",{name:"Plan Dessin.dwg"})).toBeVisible({timeout:60_000});
  await page.getByRole("button",{name:"Fermer l'aperçu",exact:true}).click();
  await page.getByRole("button",{name:"Toutes 13",exact:true}).click();
  const preview=async(name:string)=>{
    await search.fill(name);
    const title = name.split(".")[0];
    await page.getByRole("button",{name:new RegExp("^Aperçu de "+title+" ")}).click();
    return page.getByRole("dialog",{name:title,exact:true});
  };
  const close=()=>page.getByRole("button",{name:"Fermer l'aperçu",exact:true}).click();
  const drawing=await preview("Dessin.dwg");
  await expect(drawing.getByRole("img",{name:"Plan Dessin.dwg"})).toBeVisible({timeout:60_000});
  await drawing.getByRole("button",{name:"Calques",exact:true}).click();
  await drawing.getByRole("button",{name:"Tout masquer",exact:true}).click();
  await expect(drawing.getByText(/Tous les calques sont masqués/)).toBeVisible();
  await drawing.getByRole("button",{name:"Tout afficher",exact:true}).click();
  await drawing.getByRole("button",{name:"Plein écran",exact:true}).click();
  await drawing.getByRole("button",{name:"Zoom avant"}).click();
  await drawing.getByRole("button",{name:"Quitter le plein écran"}).click();
  await expect(drawing.getByRole("button",{name:"Tout afficher",exact:true})).toBeVisible();
  await expect(drawing.getByText(/Tous les calques sont masqués/)).not.toBeVisible();
  await drawing.getByRole("button",{name:"Écarter",exact:true}).click();
  await drawing.getByRole("button",{name:"Plein écran",exact:true}).click();
  await drawing.getByRole("button",{name:"Voir le PDF homonyme"}).click();
  await expect(drawing.getByRole("img",{name:/Dessin.pdf.*page 1/})).toBeVisible({timeout:30000});
  await expect(drawing.getByRole("group",{name:"Décision pour cette pièce"})).toHaveCount(0);
  await drawing.getByRole("button",{name:"Revenir au DWG"}).click();
  await expect(drawing.getByRole("img",{name:"Plan Dessin.dwg"})).toBeVisible({timeout:60_000});
  await drawing.getByRole("button",{name:"Quitter le plein écran"}).click();
  await close();
  await drawing.getByRole("button",{name:"Valider et fermer",exact:true}).click();
  await expect(page.getByRole("combobox",{name:/Décision pour .*Dessin\.dwg/})).toHaveValue("skip");
  await search.fill("Dessin.pdf");
  await expect(page.getByRole("combobox",{name:/Décision pour .*Dessin\.pdf/})).not.toHaveValue("skip");
  const model=await preview("Chaufferie.ifc");
  await expect(model.getByRole("img",{name:"Maquette Chaufferie.ifc"})).toBeVisible({timeout:45_000});
  await model.getByRole("button",{name:"Plein écran",exact:true}).click();
  await model.getByRole("button",{name:"Zoom avant"}).click();
  await model.getByRole("button",{name:"Quitter le plein écran"}).click();
  await expect(model.getByRole("img",{name:"Maquette Chaufferie.ifc"})).toBeVisible();
  await close();
  const pdf=await preview("Dessin.pdf");
  await expect(pdf.getByRole("img",{name:/Dessin.pdf.*page 1/})).toBeVisible({timeout:30000});
  await expect.poll(magentaPatch).toBe(true);
  const counter = (n: number) => pdf.getByText(n + " / 164", { exact: true });
  const next = pdf.getByRole("button", { name: "Page PDF suivante" });
  await expect(pdf.getByRole("img", { name: "Dessin.pdf - page 2", exact: true })).toBeVisible();
  const view = await page.browser.evaluate(() => {
    const frame = document.querySelector('[aria-label="Aperçu PDF"]')!;
    const box = frame.getBoundingClientRect();
    const first = frame.querySelector('[aria-label="Dessin.pdf - page 1"]')!.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2,
      delta: Math.round(first.bottom - box.top - box.height / 2), height: box.height };
  });
  await page.browser.mouse.move(view.x, view.y);
  await page.browser.mouse.wheel(0, view.delta);
  // Both sheets must be on screen at once, not just mounted outside the viewport.
  await expect.poll(() => page.browser.evaluate(() => {
    const frame = document.querySelector('[aria-label="Aperçu PDF"]')!;
    const box = frame.getBoundingClientRect();
    const end = frame.querySelector('[aria-label="Dessin.pdf - page 1"]')?.getBoundingClientRect().bottom;
    const start = frame.querySelector('[aria-label="Dessin.pdf - page 2"]')?.getBoundingClientRect().top;
    return !!end && !!start && box.top < end && end <= start && start < box.bottom;
  })).toBe(true);
  await page.browser.mouse.wheel(0, Math.round(view.height / 3));
  await expect(counter(2)).toBeVisible();
  await page.browser.mouse.wheel(0, -Math.round(view.height / 2));
  await expect(counter(1)).toBeVisible();
  await next.click();
  await expect(counter(2)).toBeVisible();
  await pdf.getByRole("button",{name:"Plein écran",exact:true}).click();
  await expect(counter(2)).toBeVisible();
  await pdf.getByRole("button",{name:"Quitter le plein écran"}).click();
  await expect(counter(2)).toBeVisible();
  await expect(pdf.getByRole("img", { name: "Dessin.pdf - page 3", exact: true })).toBeVisible();
  await next.click();
  await expect(counter(3)).toBeVisible();
  await pdf.getByRole("button", { name: "Agrandir le PDF" }).click();
  await expect(pdf.getByRole("button", { name: "125 %", exact: true })).toBeVisible();
  await pdf.getByRole("region", { name: "Aperçu PDF" }).click();
  await page.browser.keyboard.press("0");
  await expect(pdf.getByRole("button", { name: "100 %", exact: true })).toBeVisible();
  await expect(counter(3)).toBeVisible();
  await page.browser.mouse.move(view.x, view.y);
  await page.browser.mouse.wheel(0, 1_000_000);
  await expect(counter(164)).toBeVisible();
  await expect(pdf.getByRole("img", { name: "Dessin.pdf - page 164", exact: true })).toBeVisible();
  await expect(next).toBeDisabled();
  await expect(pdf.getByRole("img", { name: "Dessin.pdf - page 1", exact: true })).toHaveCount(0);
  // The last two strips can share the same bottom scroll position.
  const previous = pdf.getByRole("button", { name: "Page PDF précédente" });
  await previous.click();
  await expect(counter(163)).toBeVisible();
  await previous.click();
  await expect(counter(162)).toBeVisible();
  await next.click();
  await expect(counter(163)).toBeVisible();
  await next.click();
  await expect(counter(164)).toBeVisible();
  await close();
  const image=await preview("Photo.png");
  await expect(image.getByRole("img",{name:"Photo.png"})).toBeVisible();
  await image.getByRole("button",{name:"Agrandir l'image"}).click();
  await expect(image.getByText("150 %",{exact:true})).toBeVisible();
  await close();
  const word=await preview("Notice.docx");
  await expect(word.getByText(/Tube cuivre DN20/)).toBeVisible({timeout:20000});
  await close();
  const grid=await preview("Quantites.xlsx");
  await expect(grid.getByText("Collecteur fictif")).toBeVisible({timeout:20000});
  await grid.getByRole("combobox").selectOption({value:"1"});
  await expect(grid.getByText("Collier fictif")).toBeVisible({timeout:20000});
  await grid.getByRole("button",{name:"Écarter",exact:true}).click();
  await grid.getByRole("button",{name:"Valider",exact:true}).click();
  await expect(grid.getByRole("button",{name:"Validé",exact:true})).toBeVisible();
  await close();
  await expect(page.getByRole("combobox",{name:/Décision pour .*Quantites/})).toHaveValue("skip");
  expect((await documents()).data).toEqual([{file_name:"CCTP.txt"}]);
  await search.fill("CCTP.txt");
  await expect(page.getByRole("combobox",{name:/Décision pour .*CCTP.txt/})).toHaveValue("keep");
  await page.getByRole("button",{name:"Sélectionner la pièce",exact:true}).click();
  await page.getByRole("button",{name:"Retenir",exact:true}).click();
  await expect(page.getByRole("button",{name:"Base du chiffrage 1"})).toBeVisible();
  await page.getByRole("button",{name:"Références du devis V1"}).click();
  const picker = page.getByRole("dialog", { name: /Documents de référence du chiffrage/ });
  const save = picker.getByRole("button", { name: "Valider la base dans le devis V1" });
  const main = picker.getByRole("checkbox", { name: "CCTP.txt", exact: true });
  await expect(main).not.toBeChecked();
  await main.check();
  await expect(save).toBeDisabled();
  await main.uncheck();
  await picker.getByRole("button", { name: /Tout le dossier/ }).click();
  await picker.getByRole("searchbox").fill("Plan_Ventilation");
  const extra = picker.getByRole("checkbox", { name: longName });
  await extra.check();
  const index = picker.getByLabel("Indice", { exact: true });
  const date = picker.getByLabel("Date du document");
  await expect(index).toHaveValue("02");
  await date.fill("2026-03-01");
  await index.fill("B2");
  await date.fill("2026-03-02");
  await save.click();
  await expect(page.getByText(/Références enregistrées dans le devis/)).toBeVisible({timeout:30000});
  const {data:version}=await client.from("estimate_versions").select("id,exclusions,content_revision").eq("project_id",projectId).single();
  const expected = longName + ", indice B2 du 02/03/2026";
  expect(version?.exclusions).toContain(longName + " · Indice B2 · Date 02/03/2026");
  expect(version?.exclusions).not.toContain("CCTP.txt");
  expect(version?.exclusions).not.toContain("Lot 12_Plumbing");
  await page.reload();
  await page.getByRole("button",{name:"Références du devis V1"}).click();
  await expect(extra).toBeChecked();
  await expect(index).toHaveValue("B2");
  await expect(date).toHaveValue("2026-03-02");
  await expect(picker.getByText("La liste correspond au devis.")).toBeVisible();
  await picker.getByRole("button", { name: "Fermer la liste" }).click();
  const print = "/dashboard/estimates/" + version!.id + "/print";
  await page.app.open(print);
  await expect(page.getByRole("link", { name: "Vérifier les références du devis" })).toBeVisible();
  const printUrl = print + "/pdf?revision=" + version!.content_revision;
  for (const suffix of ["", "&download=1"]) {
    const file = await page.browser.evaluate(async url => {
      const response = await fetch(url);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return { status: response.status, disposition: response.headers.get("content-disposition"),
        body: bytes.toBase64() };
    }, printUrl + suffix);
    expect(file.status).toBe(200);
    expect(file.disposition).toContain(suffix ? "attachment" : "inline");
    const document = await pdfText(Buffer.from(file.body, "base64"));
    expect(document.text.replace(/\s/gu, "")).toContain(expected.replace(/\s/gu, ""));
    expect(document.text).not.toContain("CCTP.txt");
    await recordEvidence(page.army, suffix ? "reference-download" : "reference-print", { sha256: document.sha256, expected });
  }
  await page.getByRole("link", { name: "Vérifier les références du devis" }).click();
  await page.getByRole("button",{name:"Références du devis V1"}).click();
  await expect(extra).toBeChecked();
  await picker.getByRole("button", { name: "Fermer la liste" }).click();
  const copy = await duplicateEstimateViaApi(page, version!.id);
  await page.app.open("/dashboard/estimates/" + copy + "/print");
  await page.getByRole("link", { name: "Vérifier les références du devis" }).click();
  await page.getByRole("button", { name: "Références du devis V2" }).click();
  await expect(extra).toBeChecked();
  await extra.uncheck();
  await picker.getByRole("button", { name: "Retirer les références du devis V2" }).click();
  await expect(page.getByText(/Références enregistrées dans le devis V2/)).toBeVisible({ timeout: 30000 });
  const snapshots = await client.from("estimate_versions").select("id,exclusions").eq("project_id", projectId);
  expect(snapshots.data?.find(row => row.id === copy)?.exclusions).toBeNull();
  expect(snapshots.data?.find(row => row.id === version!.id)?.exclusions).toBe(version!.exclusions);
  await recordEvidence(page.army,"intake-complete-dossier",{projectId,originals:4,folderOriginals:8,working:1});
});

test("DCE regroupe les formats et ouvre chaque original sans lier les décisions", {
  session: "army", tags: ["critical", "local"], timeout: 120_000,
}, async ({ ui: page }) => {
  await loginWithUi(page);
  const created = await page.request.post("/api/estimates", { data: {
    project: { name: page.army.runPrefix + "-Formats" },
    version: { title: "Formats fictifs", expected_calc_engine_version: 3 },
  } });
  expect(created.status()).toBe(201);
  const { data: { project: { id } } } = await created.json() as { data: { project: { id: string } } };
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("Plan fictif");
  const base = "Lot 17 Ventilation/";
  const files = {
    [base + "PDF/Plan général_RevB.pdf"]: await pdf.save(),
    [base + "DWG/Plan général_RevB.dwg"]: await readFile("src/test/fixtures/cad/libredwg-example-2018.dwg"),
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.app.open("/dashboard/affaires/" + id + "?view=dossier");
  await waitForHydration(page.browser);
  await button("Dossier ou ZIP").click();
  await page.getByLabel("Archive du dossier").setInputFiles({
    name: "formats.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync(files)),
  });
  await button("Valider les lots").click();
  await button("Principales 2").click();
  await expect(page.getByText("1 ligne pour 2 fichiers", { exact: true })).toBeVisible();
  await expect(page.getByText("Plan d'ensemble", { exact: true })).toBeVisible();
  await button("Favoris (0/2), principales (2/2) - Plan général_RevB.pdf").click();
  await expect(page.getByRole("button", { name: /Retirer des principales.*\.dwg/ })).toBeVisible();
  await button("Masquer les deux fichiers - Plan général_RevB.pdf").click();
  for (const [file, bytes] of Object.entries(files)) {
    const name = file.split("/").at(-1)!;
    await button("Aperçu de " + name).click();
    const original = await page.browser.waitForDownload(() =>
      page.getByRole("link", { name: "Télécharger l'original", exact: true }).click());
    expect(original.suggestedFilename).toBe(name);
    expect((await readFile(original.absolutePath)).equals(bytes)).toBe(true);
    await button("Fermer l'aperçu").click();
  }
  await button("Retenues 2").click();
  await button("Détailler les deux fichiers - Plan général_RevB.pdf").click();
  await page.getByRole("combobox", { name: /Décision pour .*\.dwg/ }).selectOption({ value: "reference" });
  await expect(button("Retenues 1")).toBeVisible();
  await expect(button("Pour information 1")).toBeVisible();
  await expect(page.getByRole("combobox", { name: /Décision pour .*\.pdf/ })).toHaveValue("keep");
  await recordEvidence(page.army, "dce-formats", { files: 2, lines: 1, downloads: 2 });
});

test("DCE distingue les niveaux malgré la même adresse dans les cartouches PDF", {
  session: "army", tags: ["critical", "local"], timeout: 120_000,
}, async ({ ui: page }) => {
  await page.browser.setViewport({ width: 1680, height: 1200 });
  await loginWithUi(page);
  const created = await page.request.post("/api/estimates", { data: {
    project: { name: page.army.runPrefix + "-Cartouches" },
    version: { title: "Réseaux fictifs", expected_calc_engine_version: 3 },
  } });
  expect(created.status()).toBe(201);
  const { data: { project: { id } } } = await created.json() as { data: { project: { id: string } } };
  const files: Record<string, Uint8Array> = {};
  const plans = [
    { stem: "Niveau 01 Eau froide", title: "Niveau 01 Eau froide sanitaire", drawing: "2018" },
    { stem: "Niveau 02 Évacuation", title: "", drawing: "2000" },
  ];
  for (const { stem, title, drawing } of plans) {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([1200, 900]);
    sheet.drawText("Titre du plan : web: www.example.org", { x: 960, y: 80, size: 10 });
    if (title) sheet.drawText("Titre : " + title, { x: 60, y: 840, size: 12 });
    files["Lot 21 Plomberie/PDF/" + stem + " RevB.pdf"] = await pdf.save();
    files["Lot 21 Plomberie/DWG/" + stem + " RevB.dwg"] = await readFile(
      "src/test/fixtures/cad/libredwg-example-" + drawing + ".dwg");
  }
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.app.open("/dashboard/affaires/" + id + "?view=dossier");
  await waitForHydration(page.browser);
  await button("Dossier ou ZIP").click();
  await page.getByLabel("Archive du dossier").setInputFiles({
    name: "plans.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync(files)),
  });
  await button("Valider les lots").click();
  await button("Retenues 4").click();
  await expect(button("Retenues 4")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("2 lignes pour 4 fichiers", { exact: true })).toBeVisible();
  for (const { stem, title } of plans) {
    const line = button("Détailler les deux fichiers - " + stem + " RevB.pdf");
    await expect(line).toContainText(title || stem);
    await expect(line).toContainText("Indice B");
  }
  await page.app.screenshot("plans-groupes");
  const checkFiles = async (stem: string, title: string) => {
    for (const ext of ["pdf", "dwg"]) {
      const label = ext === "pdf" && title ? title : stem;
      await expect(page.getByRole("button", {
        name: new RegExp(label + ".*Nom d'origine.*" + stem + " RevB[.]" + ext),
      })).toBeVisible();
    }
  };
  for (const { stem, title } of plans) {
    await button("Détailler les deux fichiers - " + stem + " RevB.pdf").click();
    await checkFiles(stem, title);
  }
  await page.app.screenshot("plans-deplies");
  await button("Grouper les formats").click();
  await expect(page.getByRole("button", { name: /les deux fichiers/ })).toHaveCount(0);
  for (const { stem, title } of plans) await checkFiles(stem, title);
  await page.app.screenshot("plans-separes");
  await recordEvidence(page.army, "dce-cartouches", { files: 4, lines: 2, heading: 1, fallback: 1 });
});

test("TI-830 tri, analyse locale multifeuille et validation explicite de treize pièces", {
  session: "army", tags: ["critical", "local"], timeout: 180_000,
}, async ({ ui: page }) => {
  await loginWithUi(page);
  const created = await page.request.post("/api/estimates", { data: {
    project: { name: page.army.runPrefix + "-Lectures" },
    version: { title: "Dossier fictif", expected_calc_engine_version: 3 },
  } });
  expect(created.status()).toBe(201);
  const { data: { project: { id } } } = await created.json() as { data: { project: { id: string } } };
  const path = "/dashboard/affaires/" + id + "?view=dossier";
  const { client } = await localClient();
  const documents = async () => {
    const { data, error } = await client.from("affaire_intake_documents")
      .select("file_name,document_kind,classification_source").eq("project_id", id).eq("upload_status", "uploaded");
    expect(error).toBeNull();
    return data!;
  };
  const pieces: Record<string, Uint8Array> = {};
  const root = "Lot 21 Plomberie/";
  const selection = new Map<string, string>();
  for (let i = 1; i <= 11; i++) {
    const name = "CCTP-zone-" + i + ".txt";
    pieces[root + "Notes techniques/" + name] = Buffer.from(i === 11
      ? "Titre : CCTP des réseaux intérieurs" : "Prescription pour la zone fictive " + i);
    selection.set(name, "cctp");
  }
  for (const rev of ["A", "B"]) {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("Plan de niveau\nEchelle 1/100\nIndice " + rev);
    const name = "PLB-DET-019_Eaux-niveau_Rev" + rev + ".pdf";
    pieces[root + "Dessins/" + name] = await pdf.save();
    if (rev === "B") selection.set(name, "plans");
  }
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Autre lot"]]), "Lot 22");
  for (let i = 2; i <= 4; i++) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Garde"]]), "Notes " + i);
  const sheet = XLSX.utils.aoa_to_sheet(Array.from({ length: 75 }, (_, i) => ["Observation " + i]));
  XLSX.utils.sheet_add_aoa(sheet, [["Matériel", "Qty"], ["Pompe fictive", 2]], { origin: "B76" });
  XLSX.utils.book_append_sheet(book, sheet, "Lot 21 Circulateurs");
  pieces["Besoins DPGF.xlsx"] = XLSX.write(book, { type: "buffer", bookType: "xlsx" });
  selection.set("Besoins DPGF.xlsx", "dpgf");
  pieces["Lot 22 Ventilation/Exclu.txt"] = Buffer.from("Lot distinct");
  await page.app.open(path);
  await waitForHydration(page.browser);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Dossier ou ZIP").click();
  await page.getByLabel("Archive du dossier").setInputFiles({
    name: "exemple.zip", mimeType: "application/zip", buffer: Buffer.from(zipSync(pieces)),
  });
  await page.getByRole("checkbox", { name: /Lot 22 - Ventilation/ }).uncheck();
  await button("Valider les lots").click();
  await expect(button("À vérifier 2")).toBeVisible();
  await button("Principales 12").click();
  await expect(page.getByText("DPGF", { exact: true })).toBeVisible();
  await expect(page.getByText("CCTP", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Aperçu de Besoins DPGF.*Cadre de prix - Onglet « Lot 21 Circulateurs »/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /CCTP des réseaux intérieurs.*En-tête.*Nom d'origine.*CCTP-zone-11/ })).toBeVisible();
  await button("Commencer la lecture").click();
  await button("Marquer comme lue").click();
  await expect(button("Marquer comme non lue")).toBeVisible();
  await button("Fermer l'aperçu").click();
  await page.getByRole("button", { name: /Ajouter aux favoris.*CCTP-zone-1\.txt/ }).click();
  await expect(button("Mes favoris 1")).toBeVisible();
  const firstMark = page.getByRole("button", { name: /Retirer des principales.*CCTP-zone-1\.txt/ });
  const secondMark = page.getByRole("button", { name: /Retirer des principales.*CCTP-zone-2\.txt/ });
  await firstMark.hover();
  await expect(page.getByRole("tooltip").filter({ hasText: "Retirer des principales" })).toBeVisible();
  await firstMark.click();
  await secondMark.click();
  await expect(button("Principales 10")).toBeVisible();
  await button("Annuler").click();
  await expect(secondMark).toBeVisible();
  await expect(button("Principales 11")).toBeVisible();
  await button("Annuler").click();
  await expect(firstMark).toBeVisible();
  await expect(button("Principales 12")).toBeVisible();
  await firstMark.click();
  await expect(button("Principales 11")).toBeVisible();
  await page.browser.reload();
  await waitForHydration(page.browser);
  await expect(button("Principales 11")).toBeVisible();
  await button("Mes favoris 1").click();
  await expect(page.getByRole("button", { name: /Retirer des favoris.*CCTP-zone-1\.txt/ })).toBeVisible();
  await button("Principales 11").click();
  await expect(page.getByText("1 / 11 lues", { exact: true })).toBeVisible();
  await button("Revoir les lots").click();
  await expect(page.getByRole("checkbox", { name: /Lot 22 - Ventilation/ })).not.toBeChecked();
  await button("Valider les lots").click();
  await expect(page.getByRole("button", { name: /Indices à comparer 2/ })).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Rechercher une pièce" });
  const a = page.getByRole("combobox", { name: /Décision pour .*RevA/ });
  const b = page.getByRole("combobox", { name: /Décision pour .*RevB/ });
  await button("Toutes 15").click();
  for (const term of ["Eaux niveau", "PLB-DET-019", "Plomberie/Dessins"]) {
    await search.fill(term);
    await expect(a).toHaveValue("review");
    await expect(b).toHaveValue("review");
  }
  const compare = page.getByRole("button", { name: /Comparer les indices \(2\)/ }).first();
  await compare.click();
  await expect(page.getByText(/Le nom du fichier, la date ou le numéro court/)).toBeVisible();
  await compare.click();
  await b.selectOption({ value: "keep" });
  await a.selectOption({ value: "keep" });
  await expect(page.getByText(/Plusieurs versions de la même pièce/)).toBeVisible();
  await expect(a).toHaveValue("review");
  await compare.click();
  await page.getByRole("button", { name: /Retenir aussi la pièce .* comme distincte/ }).click();
  await expect(a).toHaveValue("keep");
  await expect(b).toHaveValue("keep");
  await button("Annuler le dernier tri").click();
  await expect(a).toHaveValue("review");
  await expect(b).toHaveValue("keep");
  await compare.click();
  await button("Sélectionner ce groupe (2)").click();
  await button("Garder pour information").click();
  await expect(b).toHaveValue("reference");
  await button("Annuler le dernier tri").click();
  await expect(b).toHaveValue("keep");
  await expect(a).toHaveValue("review");
  await a.selectOption({ value: "reference" });
  await expect(button("À vérifier 0")).toBeVisible();
  await page.browser.reload();
  await waitForHydration(page.browser);
  await button("Toutes 15").click();
  await search.fill("Plomberie/Dessins");
  await expect(a).toHaveValue("reference");
  await expect(b).toHaveValue("keep");
  expect(await documents()).toEqual([]);
  await search.fill("Circulateurs");
  await button("Classeurs 1").click();
  await page.getByRole("button", { name: /Aperçu de Besoins.*À recouper/ }).click();
  const dialog = page.getByRole("dialog", { name: "Besoins DPGF", exact: true });
  await expect(dialog.getByText(/5 \/ 5 feuilles lues/)).toBeVisible();
  const tab = dialog.getByRole("combobox", { name: /^Feuille/ });
  await expect(tab).toHaveValue("4");
  await tab.selectOption({ value: "0" });
  await expect(dialog.getByText("Autre lot", { exact: true })).toBeVisible();
  await dialog.getByRole("combobox", { name: "Aller au tableau" }).selectOption({ value: "0" });
  await expect(dialog.getByText("Pompe fictive", { exact: true })).toBeVisible();
  await button("Fermer l'aperçu").click();
  await search.fill("");
  expect(await documents()).toEqual([]);
  await button("Ajouter la sélection (13)").click();
  await expect(page.getByText(/13 pièces prêtes dans le dossier/)).toBeVisible({ timeout: 45000 });
  expect((await documents()).map(r => r.file_name).sort()).toEqual([...selection.keys()].sort());
  await page.browser.reload();
  await waitForHydration(page.browser);
  await button("Toutes 15").click();
  await search.fill("Plomberie/Dessins");
  await expect(a).toHaveValue("reference");
  await expect(b).toHaveValue("keep");
  await expect(button("Retenues 13")).toBeVisible();
  await expect(button("Pour information 2")).toBeVisible();
  await page.getByRole("button", { name: /^Aperçu de .*RevA/ }).click();
  const original = await page.browser.waitForDownload(() =>
    page.getByRole("link", { name: "Télécharger l'original", exact: true }).click());
  const earlier = "PLB-DET-019_Eaux-niveau_RevA.pdf";
  expect(original.suggestedFilename).toBe(earlier);
  expect((await readFile(original.absolutePath)).equals(pieces[root + "Dessins/" + earlier])).toBe(true);
  await button("Fermer l'aperçu").click();
  await page.app.open(path + "#intake");
  const desk = page.getByRole("dialog", { name: "Documents du dossier", exact: true });
  await desk.getByRole("button", { name: "Tous", exact: true }).click();
  await expect(desk.getByRole("checkbox", { name: /^Sélectionner .+\.(txt|pdf|xlsx)$/ })).toHaveCount(13);
  await desk.getByRole("checkbox", { name: "Sélectionner les documents de cette page" }).click();
  for (const [file, value] of selection) {
    await desk.getByLabel("Catégorie de " + file, { exact: true }).selectOption({ value });
  }
  await desk.getByRole("button", { name: "Valider la sélection", exact: true }).click();
  await expect(desk.getByRole("button", { name: /^Validés\s*13$/ })).toBeVisible({ timeout: 45000 });
  await page.browser.reload();
  await waitForHydration(page.browser);
  const saved = await documents();
  expect(saved).toHaveLength(13);
  for (const [file_name, document_kind] of selection) {
    expect(saved.find(r => r.file_name === file_name)).toMatchObject({ document_kind, classification_source: "manual" });
  }
  await recordEvidence(page.army, "dossier-lecture", { total: 15, work: saved.length, sheets: 5, header: "B76" });
});

test("Intake content identity prevents batch, repeated, legacy and concurrent duplicates", {
  session: "army", tags: ["critical", "local"], timeout: 180_000,
}, async ({ ui: page }) => {
  await loginWithUi(page);
  const created = await page.request.post("/api/estimates", { data: {
    project: { name: `${page.army.runPrefix}-Content-identity` }, version: { title: "Dossier fictif", expected_calc_engine_version: 3 },
  } });
  expect(created.status()).toBe(201);
  const { data: { project: { id: projectId } } } = await created.json() as { data: { project: { id: string } } };
  const { client, userId } = await localClient();
  const documents = async () => {
    const result = await client.from("affaire_intake_documents").select("id,file_name,content_sha256,upload_status,storage_path")
      .eq("project_id", projectId).is("deleted_at", null);
    expect(result.error).toBeNull();
    return result.data!;
  };
  const content = "Courrier fictif pour une intervention de plomberie. Version A.";
  const changed = content.replace("Version A", "Version B");
  const payload = (name: string, text = content) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  const directory = path.resolve(".e2e/army/critical/artifacts/content-identity", page.army.runPrefix);
  const selected = [payload("courrier.txt"), payload("copie-renommee.txt"), payload("courrier.txt", changed), payload("encore-renomme.txt")];
  const paths: string[] = [];
  for (const [index, file] of selected.entries()) {
    const folder = path.join(directory, String(index));
    await mkdir(folder, { recursive: true });
    const filePath = path.join(folder, file.name);
    await writeFile(filePath, file.buffer);
    paths.push(filePath);
  }
  const refusal = "Ce document est déjà présent dans le dossier (contenu identique). Aucun nouvel exemplaire n'a été ajouté.";
  await page.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
  // Hydration is fenced before dispatching a hidden-input change (the fiche, edited from the overview, is not here).
  await waitForHydration(page.browser);
  // A fresh affaire exposes its picker directly; later additions use the desk dialog.
  await page.getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(paths.slice(0, 3));
  // The list of pieces keeps the refusal on its own row; the notice above it leaves as soon as the list is there.
  await expect(page.getByRole("row", { name: "Ajout de copie-renommee.txt", exact: true }).getByText(refusal, { exact: true }))
    .toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await documents()).filter(row => row.upload_status === "uploaded").length).toBe(2);
  expect((await documents()).map(row => row.file_name)).toEqual(["courrier.txt", "courrier.txt"]);
  expect(new Set((await documents()).map(row => row.content_sha256)).size).toBe(2);
  await page.getByRole("button", { name: "Ajouter des pièces", exact: true }).click();
  const drawer = page.getByRole("region", { name: "Pièces et aperçu", exact: true });
  const addDialog = page.getByRole("dialog", { name: "Ajouter des documents", exact: true });
  await addDialog.getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(paths[3]);
  await expect(drawer.getByRole("row", { name: "Ajout de encore-renomme.txt", exact: true }).getByText(refusal, { exact: true })).toBeVisible();
  expect((await documents()).length).toBe(2);

  // Pre-migration pieces have no fingerprint. Compare their stored bytes, including renamed copies.
  const uploadId = randomUUID();
  const documentId = randomUUID();
  const project = await client.from("estimate_projects").select("tenant_id").eq("id", projectId).single();
  expect(project.error).toBeNull();
  const tenantId = project.data!.tenant_id;
  const legacyContent = "Ancien courrier fictif conservé sans empreinte.";
  const bytes = Buffer.from(legacyContent);
  const storagePath = buildAffaireIntakeStoragePath({ tenantId, projectId, uploadId, documentId, fileName: "ancien.txt" });
  expect((await client.from("affaire_intake_uploads").insert({ id: uploadId, project_id: projectId, created_by: userId, status: "ready" })).error).toBeNull();
  expect((await client.from("affaire_intake_documents").insert({ id: documentId, upload_id: uploadId, created_by: userId, file_name: "ancien.txt",
    mime_type: "text/plain", size_bytes: bytes.length, storage_path: storagePath, upload_status: "uploaded", classification_status: "classified" })).error).toBeNull();
  expect((await client.storage.from("affaire-intake").upload(storagePath, bytes, { contentType: "text/plain" })).error).toBeNull();
  const legacyResponse = await page.request.post(`/api/affaires/${projectId}/intake/files`, { multipart: { files: payload("ancien-renomme.txt", legacyContent) } });
  expect(legacyResponse.status()).toBe(201);
  const legacyResult = await legacyResponse.json() as { data: { files: { documentId: string; status: string; rejectionReason: string }[] } };
  expect(legacyResult.data.files).toEqual([expect.objectContaining({ documentId, status: "rejected", rejectionReason: refusal })]);
  expect((await documents()).length).toBe(3);

  const concurrent = await page.browser.evaluate(async ({ projectId }) => {
    return Promise.all(["parallel-a.txt", "parallel-b.txt"].map(async name => {
      const body = new FormData();
      body.append("files", new Blob(["Contenu fictif simultané distinct."], { type: "text/plain" }), name);
      const response = await fetch(`/api/affaires/${projectId}/intake/files`, { method: "POST", body });
      return { status: response.status, body: await response.json() };
    }));
  }, { projectId });
  expect(concurrent.map(result => result.status)).toEqual([201, 201]);
  expect(concurrent.map(result => result.body.data.files[0].status).sort()).toEqual(["rejected", "uploaded"]);
  expect((await documents()).length).toBe(4);
  expect((await documents()).filter(row => row.content_sha256 === createHash("sha256").update("Contenu fictif simultané distinct.").digest("hex"))).toHaveLength(1);
  // An interrupted pre-Storage reservation must not prevent every later retry.
  const interruptedId = randomUUID();
  const interruptedContent = "Transfert fictif interrompu avant le stockage.";
  const interruptedHash = createHash("sha256").update(interruptedContent).digest("hex");
  expect((await client.from("affaire_intake_documents").insert({ id: interruptedId, upload_id: uploadId, created_by: userId, file_name: "interrompu.txt",
    mime_type: "text/plain", size_bytes: Buffer.byteLength(interruptedContent), storage_path: `${storagePath}-interrupted`,
    content_sha256: interruptedHash, upload_status: "pending", classification_status: "queued",
    created_at: new Date(Date.now() - 60 * 60_000).toISOString(),
  })).error).toBeNull();
  const retried = await page.request.post(`/api/affaires/${projectId}/intake/files`, { multipart: { files: payload("repris.txt", interruptedContent) } });
  expect(retried.status()).toBe(201);
  expect((await retried.json() as { data: { files: { status: string }[] } }).data.files[0].status).toBe("uploaded");
  const interrupted = (await documents()).find(row => row.id === interruptedId)!;
  expect(interrupted.upload_status).toBe("rejected");
  const lateWriter = await client.from("affaire_intake_documents").update({ upload_status: "uploaded" })
    .eq("id", interruptedId).eq("upload_status", "pending").select("id").single();
  expect(lateWriter.error).not.toBeNull();
  expect(lateWriter.data).toBeNull();
  expect((await documents()).filter(row => row.content_sha256 === interruptedHash && row.upload_status === "uploaded")).toHaveLength(1);

  // Hold a real reservation at the boundary between the document insert and the storage commit.
  const pendingId = randomUUID();
  const pendingUploadId = randomUUID();
  const planName = "Reservation.pdf";
  const plan = await PDFDocument.create();
  plan.addPage().drawText("Plan fictif en cours de depot");
  const planBytes = Buffer.from(await plan.save());
  const planHash = createHash("sha256").update(planBytes).digest("hex");
  const planPath = buildAffaireIntakeStoragePath({ tenantId, projectId, uploadId: pendingUploadId, documentId: pendingId, fileName: planName });
  expect((await client.from("affaire_intake_uploads").insert({ id: pendingUploadId, project_id: projectId, created_by: userId, status: "deposited" })).error).toBeNull();
  expect((await client.from("affaire_intake_documents").insert({ id: pendingId, upload_id: pendingUploadId, created_by: userId, file_name: planName,
    mime_type: "application/pdf", size_bytes: planBytes.length, storage_path: planPath, content_sha256: planHash,
    upload_status: "pending", classification_status: "awaiting_launch" })).error).toBeNull();
  const origin = { importId: randomUUID(), source: "dalux_sync", relativePath: "Livraison/Reservation.pdf", daluxVersion: "5" };
  const delivered = await page.request.post(`/api/affaires/${projectId}/intake/files`, { multipart: {
    files: { name: planName, mimeType: "application/pdf", buffer: planBytes }, planOrigins: JSON.stringify([origin]),
  } });
  expect(delivered.status()).toBe(201);
  expect((await delivered.json() as { data: { files: unknown[] } }).data.files).toMatchObject([{ documentId: pendingId, status: "rejected" }]);
  const receipt = await client.from("affaire_intake_events").select("after_payload").eq("document_id", pendingId)
    .contains("after_payload", { duplicate_plan_export: true }).single();
  expect(receipt.data?.after_payload).toMatchObject({ plan_origin: origin, original_status_at_deposit: "pending" });
  expect((await client.storage.from("affaire-intake").upload(planPath, planBytes, { contentType: "application/pdf" })).error).toBeNull();
  expect((await client.from("affaire_intake_documents").update({ upload_status: "uploaded" }).eq("id", pendingId)
    .eq("upload_status", "pending").select("id").single()).error).toBeNull();
  await page.app.open(`/dashboard/affaires/${projectId}?intakeDocument=${pendingId}#intake`);
  await page.getByRole("button", { name: "Détails de Reservation.pdf", exact: true }).click();
  await page.getByRole("button", { name: "Derniers dépôts identiques", exact: true }).click();
  await expect(page.getByText("Version Dalux - 5", { exact: true })).toBeVisible();
  await recordEvidence(page.army, "intake-content-identity", { projectId, batch: true, renamed: true, differentBytesSameName: true,
    repeated: true, legacy: true, concurrent: true, interruptedTransfer: true, pendingDeliveryReceipt: true,
    uploadedDocumentCount: 6, scope: "Owned local stack; real multipart, RLS, Storage and UI feedback." });
});

test("PLAN-INDICE the intake presents a new index and a same-index re-export of the same drawing", {
  session: "army", tags: ["critical", "local"], timeout: 180_000,
}, async ({ ui: page }) => {
  await loginWithUi(page);
  const created = await page.request.post("/api/estimates", { data: {
    project: { name: `${page.army.runPrefix}-Révisions` }, version: { title: "Révisions du plan", expected_calc_engine_version: 3 },
  } });
  expect(created.status()).toBe(201);
  const { data: { project: { id: projectId } } } = await created.json() as { data: { project: { id: string } } };
  const { client, userId } = await localClient();
  const directory = path.resolve(".e2e/army/critical/artifacts/content-identity", page.army.runPrefix, "indices");
  await mkdir(directory, { recursive: true });
  const fixtures = [
    { name: "Installation initiale.pdf", drawing: "VP 125", revision: "A" },
    { name: "Plan corrigé.pdf", drawing: "VP-125", revision: "B" },
    { name: "Impression corrigée.pdf", drawing: "VP-125", revision: "B" },
    { name: "Autre installation.pdf", drawing: "VP 126", revision: "B" },
  ];
  for (const fixture of fixtures) {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([600, 450]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const upperTitle = fixture.name === "Autre installation.pdf";
    sheet.drawText(`N° de plan : ${fixture.drawing}`, { x: upperTitle ? 42 : 485, y: upperTitle ? 408 : 66, size: 10, font });
    sheet.drawText(`Niveau : RDC\nIndice : ${fixture.revision}`, { x: upperTitle ? 42 : 420, y: upperTitle ? 385 : 43, size: 10, font });
    sheet.drawText(fixture.name, { x: 72, y: 250, size: 12, font });
    await writeFile(path.join(directory, fixture.name), await pdf.save());
  }

  const url = `/dashboard/affaires/${projectId}?view=dossier`;
  await page.app.open(url);
  await waitForHydration(page.browser);
  let originalVersion: string | null = null;
  for (const [index, fixture] of fixtures.entries()) {
    const inputLabel = "Ajouter des pièces à l'affaire";
    if (index === 0) {
      await page.getByLabel(inputLabel, { exact: true }).setInputFiles(path.join(directory, fixture.name));
    } else {
      await page.getByRole("button", { name: "Ajouter des pièces", exact: true }).click();
      await page.getByRole("dialog", { name: "Ajouter des documents", exact: true })
        .getByLabel(inputLabel, { exact: true }).setInputFiles(path.join(directory, fixture.name));
    }
    await expect.poll(async () => {
      const { data, error } = await client.from("affaire_intake_documents").select("upload_status,extracted_metadata")
        .eq("project_id", projectId).eq("file_name", fixture.name).maybeSingle();
      expect(error).toBeNull();
      return data;
    }, { timeout: 15_000 }).toMatchObject({ upload_status: "uploaded", extracted_metadata: {
      planRevisionProof: { source: "title_block", identity: { number: fixture.drawing.toLowerCase(), revision: fixture.revision, level: "rdc" } },
    } });
    if (index === 0) {
      // Simulate an existing document deposited before plan identity was stored.
      await querySql(`update public.affaire_intake_documents set extracted_metadata = '{}'::jsonb
        where project_id = '${projectId}' and file_name = 'Installation initiale.pdf';`);
      const { data: initial } = await client.from("affaire_intake_documents").select("upload_id,tenant_id,created_at,updated_at")
        .eq("project_id", projectId).eq("file_name", fixture.name).single();
      expect(initial).not.toBeNull();
      originalVersion = initial!.updated_at;
      const note = await PDFDocument.create();
      const sheet = note.addPage([600, 450]);
      sheet.drawText("Référence du plan : VP-125\nIndice : C", { x: 45, y: 180, size: 12 });
      const bytes = await note.save();
      for (const ordinal of [1, 2, 3, 4]) {
        const id = randomUUID();
        const fileName = `Notice historique ${ordinal}.pdf`;
        const storagePath = buildAffaireIntakeStoragePath({ tenantId: initial!.tenant_id, projectId, uploadId: initial!.upload_id, documentId: id, fileName });
        expect((await client.from("affaire_intake_documents").insert({ id, upload_id: initial!.upload_id, created_by: userId,
          file_name: fileName, upload_status: "uploaded", mime_type: "application/pdf", size_bytes: bytes.byteLength, storage_path: storagePath,
          created_at: new Date(Date.parse(initial!.created_at) + ordinal).toISOString(),
        })).error).toBeNull();
        expect((await client.storage.from("affaire-intake").upload(storagePath, bytes, { contentType: "application/pdf" })).error).toBeNull();
      }
    }
    if (index === 1) {
      const desk = page.getByRole("region", { name: "Pièces et aperçu", exact: true });
      await expect(desk.getByText("Indice B au dépôt - « Installation initiale.pdf » est à l'indice A", { exact: true }))
        .toBeVisible({ timeout: 20_000 });
      await desk.getByRole("button", { name: "Comparer les indices", exact: true }).click();
      const compare = page.getByRole("dialog", { name: "Comparer les indices", exact: true });
      await expect(compare.getByText(/Différences visibles à cette résolution/)).toBeVisible({ timeout: 30_000 });
      await compare.getByRole("button", { name: "Recaler sur deux repères" }).click();
      for (const [x, y] of [[10,10],[10,10],[80,80],[80,80]]) {
        await compare.getByLabel("X (%)").fill(String(x));
        await compare.getByLabel("Y (%)").fill(String(y));
        await compare.getByRole("button", { name: "Placer le repère" }).click();
      }
      await compare.getByRole("button", { name: "Réglages du calage" }).click();
      await expect(compare.getByRole("button", { name: "Réinitialiser le calage" })).toBeVisible();
      const { data } = await client.from("affaire_intake_documents").select("extracted_metadata,updated_at")
        .eq("project_id", projectId).eq("file_name", fixtures[0].name).single();
      expect(data).toEqual({ extracted_metadata: {}, updated_at: originalVersion });
    }
    await page.app.open(url);
  }

  const table = page.getByRole("table", { name: "Documents reçus", exact: true });
  // A re-export mentions the previous filename too. Identify each row by
  // its own document before checking the notice, independently of its text.
  const rowFor = (name: string) => table.getByRole("row").filter({ has: page.getByRole("button", { name, exact: true }) });
  await expect(rowFor("Autre installation.pdf")).toBeVisible();
  await expect(rowFor("Plan corrigé.pdf")).toContainText("Indice B au dépôt - « Installation initiale.pdf » est à l'indice A");
  await expect(rowFor("Impression corrigée.pdf"))
    .toContainText("Même plan et même indice que « Plan corrigé.pdf » - réexport probable");
  await expect(rowFor("Autre installation.pdf")).not.toContainText(/Indice B au dépôt|réexport probable/);
  const duplicate = await page.request.post(`/api/affaires/${projectId}/intake/files`, { multipart: { files: {
    name: "Photocopie du plan.pdf", mimeType: "application/pdf", buffer: await readFile(path.join(directory, fixtures[1].name)),
  } } });
  expect(duplicate.status()).toBe(201);
  expect(await duplicate.json()).toMatchObject({ data: { files: [{ status: "rejected",
    rejectionReason: expect.stringContaining("contenu identique"),
  }] } });
  await recordEvidence(page.army, "intake-plan-revisions", { projectId, initial: "A", newer: "B", reexport: "B", distinct: "VP-126", exactDuplicateRejected: true });
});

test("DOS01 vérifier six PDF renommés, choisir la catégorie du scan et garder le classement après relecture", {
  session: "army", tags: ["critical", "local"], timeout: 180_000,
}, async ({ ui: page }) => {
  await loginWithUi(page);
  const created = await page.request.post("/api/estimates", { data: {
    project: { name: page.army.runPrefix + "-Pièces" }, version: { title: "Dossier fictif", expected_calc_engine_version: 3 },
  } });
  expect(created.status()).toBe(201);
  const { data: { project: { id } } } = await created.json() as { data: { project: { id: string } } };
  const { client } = await localClient();
  const documents = async () => {
    const { data, error } = await client.from("affaire_intake_documents")
      .select("file_name,classification_status,classification_source,document_kind")
      .eq("project_id", id).eq("upload_status", "uploaded");
    expect(error).toBeNull();
    return data!;
  };
  const dir = path.resolve(".e2e/army/critical/artifacts/content-identity", page.army.runPrefix);
  await mkdir(dir, { recursive: true });
  const fixtures = [
    ["001.pdf", "PLAN D'IMPLANTATION - PLOMBERIE", "Echelle 1/100", "plans"],
    ["Plan-RDC.pdf", "NOMENCLATURE DES EQUIPEMENTS", "Repère   Désignation   Quantité", "annexes"],
    ["002.pdf", "CAHIER DES CLAUSES TECHNIQUES PARTICULIERES", "Lot ventilation", "cctp"],
    ["003.pdf", "BORDEREAU DES PRIX UNITAIRES", "Article   Désignation   Unité   Prix", "bpu_dqe"],
    ["004.pdf", "DECOMPOSITION DU PRIX GLOBAL ET FORFAITAIRE", "Poste   Quantité   Montant", "dpgf"],
    ["Plan-scan.pdf", "NOTICE D'ENTRETIEN", "Chaudière", "annexes"],
  ] as const;
  const paths: string[] = [];
  for (const [name, title, caption] of fixtures) {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([600, 450]);
    if (name === "Plan-scan.pdf") {
      const scan = createCanvas(600, 450);
      const pen = scan.getContext("2d");
      pen.fillStyle = "white";
      pen.fillRect(0, 0, 600, 450);
      pen.fillStyle = "black";
      pen.font = "18px sans-serif";
      pen.fillText(title, 40, 50);
      pen.fillText(caption, 40, 75);
      sheet.drawImage(await pdf.embedPng(scan.toBuffer("image/png")), { x: 0, y: 0, width: 600, height: 450 });
    } else {
      sheet.drawText(title, { x: 40, y: 400, size: 17 });
      sheet.drawText(caption, { x: 40, y: 370, size: 12 });
      if (name === "001.pdf") {
        sheet.drawRectangle({ x: 40, y: 90, width: 400, height: 200, borderWidth: 2 });
        sheet.drawText("N° de plan : PLB-203\nIndice : B", { x: 485, y: 56, size: 9 });
      }
    }
    const file = path.join(dir, name);
    await writeFile(file, await pdf.save());
    paths.push(file);
  }
  const duplicate = path.join(dir, "copie.pdf");
  await writeFile(duplicate, await readFile(paths[0]));
  const url = `/dashboard/affaires/${id}?view=dossier`;
  await page.app.open(url);
  await waitForHydration(page.browser);
  const input = page.getByLabel("Ajouter des pièces à l'affaire", { exact: true });
  const start = performance.now();
  await input.setInputFiles([...paths, duplicate]);
  await expect(page.getByRole("row", { name: "Ajout de copie.pdf", exact: true }).getByText(/^Ce document est déjà présent/))
    .toBeVisible({ timeout: 45_000 });
  // Also available on the dossier itself, before opening the detailed register.
  await expect(page.getByLabel("Catégorie de Plan-RDC.pdf", { exact: true })).toHaveValue("annexes");
  const captureStart = performance.now();
  await page.app.screenshot("DOS01-tableau");
  const captureMs = performance.now() - captureStart;
  await page.app.open(url + "#intake");
  const desk = page.getByRole("dialog", { name: "Documents du dossier", exact: true });
  await desk.getByRole("button", { name: "Tous", exact: true }).click();
  await expect(desk.getByRole("checkbox", { name: /^Sélectionner .+\.pdf$/ })).toHaveCount(6);
  const category = (name: string) => desk.getByLabel("Catégorie de " + name, { exact: true });
  // A plan-like filename cannot supply a category on a scan without readable text.
  const proposed = ["plans", "annexes", "cctp", "bpu_dqe", "dpgf", "a_classer"];
  for (const [index, [name]] of fixtures.entries()) await expect(category(name)).toHaveValue(proposed[index]);
  const proposalsMs = performance.now() - start - captureMs;
  expect((await documents()).every(row => row.document_kind === "a_classer" && row.classification_status === "awaiting_launch")).toBe(true);
  await expect(desk.getByText("Nomenclature p. 1", { exact: true })).toBeVisible();
  await page.app.screenshot("DOS01-propositions");

  let requests = 0;
  let actions = 0;
  let counting = false;
  await page.browser.route(/\/dashboard\/affaires\//, async (route) => {
    if (counting && route.request.method === "POST" &&
      Object.keys(route.request.headers).some(header => header.toLowerCase() === "next-action")) {
      actions++;
      // The dossier can also refresh in the background. Count only classification writes.
      const body = route.request.postData ?? "";
      if (body.includes('"documentId"') && body.includes('"category"')) requests++;
    }
    await route.fallback();
  });
  const review = performance.now();
  let choices = 0;
  await desk.getByRole("checkbox", { name: "Sélectionner les documents de cette page" }).click();
  const validate = desk.getByRole("button", { name: "Valider la sélection", exact: true });
  await expect(validate).toBeDisabled();
  for (const [index, [name, , , kind]] of fixtures.entries()) {
    if (proposed[index] === kind) continue;
    await category(name).selectOption({ value: kind });
    choices++;
  }
  expect(choices).toBe(1);
  const saving = performance.now();
  counting = true;
  await validate.click();
  await expect(desk.getByRole("button", { name: /^Validés\s*6$/ })).toBeVisible({ timeout: 45_000 });
  const saveMs = performance.now() - saving;
  const reviewMs = performance.now() - review;
  counting = false;
  expect(requests).toBe(1);
  await page.browser.reload();
  await waitForHydration(page.browser);
  const register = page.getByRole("table", { name: "Documents reçus", exact: true });
  await expect(register).toBeVisible();
  for (const [name, , , kind] of fixtures) {
    await expect(register.getByLabel("Catégorie de " + name, { exact: true })).toHaveValue(kind);
  }
  await page.app.screenshot("DOS01-relecture");
  const saved = await documents();
  expect(saved).toHaveLength(fixtures.length);
  for (const [name, , , kind] of fixtures) expect(saved.find(row => row.file_name === name))
    .toMatchObject({ document_kind: kind, classification_source: "manual", classification_status: "classified" });
  await recordEvidence(page.army, "dossier-cover", { proposalsMs, reviewMs, totalMs: proposalsMs + reviewMs,
    choices, requests, actions, saveMs, proposed, saved, duplicates: 1 });
});
