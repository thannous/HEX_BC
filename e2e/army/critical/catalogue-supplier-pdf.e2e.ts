import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { recordEvidence } from "./fixtures";
import { waitForHydration } from "./hydration-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { expect, nativeTest as test } from "../takeoff/native-ui";

for (const kind of ["vector", "scan", "mixed"] as const) test(`CAT-PDF-${kind} rapproche un tarif fournisseur avec un article et un ouvrage`, {
  session: "army", tags: ["critical", "local"], timeout: 180_000,
}, async ({ ui: page }) => {
  const { app, army, browser } = page;
  const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "CATPDF" });
  const supplier = randomUUID();
  const product = randomUUID();
  const reference = randomUUID();
  const label = "Vanne fictive du catalogue";
  const assembly = "Pose de vanne fictive";
  await querySql(`
    insert into public.suppliers (id,tenant_id,created_by,name) values ('${supplier}','${owner.tenantId}','${owner.userId}','Fournisseur fictif');
    insert into public.products (id,tenant_id,created_by,reference,designation,unit,unit_price_cents)
      values ('${product}','${owner.tenantId}','${owner.userId}','REF-CAT','${label}','u',1200);
    insert into public.supplier_catalog_items(id,tenant_id,created_by,product_id,supplier_id,supplier_sku)
      values ('${reference}','${owner.tenantId}','${owner.userId}','${product}','${supplier}','V-201');
    insert into public.estimate_assemblies (tenant_id,created_by,name,unit) values ('${owner.tenantId}','${owner.userId}','${assembly}','u');
  `);
  const prices = `select count(*) from public.supplier_pricebook where tenant_id='${owner.tenantId}';`;
  const before = await querySql(prices);

  const document = await PDFDocument.create();
  const sheet = document.addPage([760, 420]);
  const cells = [
    ["Référence", "Désignation", "Unité", "Prix HT", "Devise", "Date tarif"],
    ["V-201", "Vanne d'isolement", "u", "12,50", "EUR", "25/11/2026"],
    ["MO-22", assembly, "u", "95,00", "CHF", "25/11/2026"],
  ];
  const columns = [36, 155, 340, 420, 525, 615];
  const isMixedAmount = (row: number, column: number) => kind === "mixed" && row === 2 && column === 3;
  if (kind !== "scan") {
    const font = await document.embedFont(StandardFonts.Helvetica);
    cells.forEach((row, i) => row.forEach((value, j) => {
      if (!isMixedAmount(i, j)) sheet.drawText(value, { x: columns[j], y: 315 - i * 36, size: 14, font });
    }));
  }
  if (kind !== "vector") {
    const canvas = createCanvas(760 * 3, 420 * 3);
    const context = canvas.getContext("2d");
    context.scale(3, 3);
    if (kind === "scan") {
      context.fillStyle = "#fff";
      context.fillRect(0, 0, 760, 420);
    }
    context.fillStyle = "#111";
    cells.forEach((row, i) => {
      context.font = `${i === 0 ? "bold " : ""}15px Arial, sans-serif`;
      row.forEach((value, j) => {
        if (kind === "scan" || isMixedAmount(i, j)) context.fillText(value, columns[j], 105 + i * 36);
      });
    });
    const image = await document.embedPng(await canvas.encode("png"));
    sheet.drawImage(image, { x: 0, y: 0, width: 760, height: 420 });
  }
  const directory = path.resolve(".e2e/army/critical/artifacts/tarifs-pdf", army.runPrefix);
  await mkdir(directory, { recursive: true });
  const filename = `Tarifs fictifs ${kind}.pdf`;
  const data = path.join(directory, filename);
  await writeFile(data, await document.save());

  await app.open("/dashboard/products/import-supplier-base");
  await waitForHydration(browser);
  await page.getByLabel("Classeur Excel ou tarif PDF (4 Mo max.)", { exact: true }).setInputFiles(data);
  await page.getByLabel("Fournisseur (obligatoire)", { exact: true }).fill("Fournisseur fictif");
  await page.getByRole("button", { name: "Lire une zone du PDF", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Lire une zone du PDF", exact: true });
  await expect(dialog.getByRole("img", { name: "Page 1 du PDF", exact: true })).toBeVisible({ timeout: 30_000 });
  for (const [edge, value] of [["Gauche", "3"], ["Haut", "16"], ["Droite", "97"], ["Bas", "61"]]) {
    await dialog.getByLabel(`${edge} (%)`, { exact: true }).fill(value);
  }
  await dialog.getByRole("button", { name: "Lire la zone", exact: true }).click();
  await expect(dialog.getByText(kind === "vector" ? "Couche texte du PDF" : "Reconnaissance OCR", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(dialog.getByRole("table", { name: "Cellules de la zone", exact: true }).getByRole("row")).toHaveCount(3);
  await dialog.getByRole("button", { name: "Valider cette zone", exact: true }).click();
  await page.getByRole("button", { name: "Proposer les rapprochements", exact: true }).click();
  const valve = page.getByRole("row").filter({ hasText: "V-201" });
  await expect(valve).toContainText(label);
  await expect(valve).toContainText(`${filename}, page 1`);
  await expect(valve).toContainText(/12,50\s*€\s*\/\s*u/);
  await expect(valve).toContainText(/25.11.2026/);
  const work = page.getByRole("row").filter({ hasText: "MO-22" });
  await expect(work).toContainText(`Ouvrage · ${assembly}`);
  await expect(work).toContainText("Devise CHF");
  await expect(work).toContainText("95,00");
  expect(await querySql(prices)).toEqual(before);
  await recordEvidence(army, `CAT-PDF-${kind}`, { rows: 2, referenceMatched: true, assemblyMatched: true, sourcePage: 1,
    currency: ["EUR", "CHF"], effectiveDate: "2026-11-25", pricebookUnchanged: true });
});
