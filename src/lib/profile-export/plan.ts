import "server-only";

import { createHash } from "node:crypto";
import { Workbook } from "exceljs";
import { zipSync } from "fflate";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { badRequest, payloadTooLarge } from "@/lib/http/api-error";
import { articles, assemblies, prices } from "./catalogue";
import { customers, labor, suppliers, supplies } from "./directories";
import { personalFiles } from "./personal";
import { estimateFiles } from "./quotes";
import { options, sections, type Inventory, type Preview, type Selection } from "./selection";
import { excel, textFile, type Context, type Output } from "./workbook";

export async function planExport(actor: AuthenticatedTenantContext, selection: Selection) {
  const { items, extras } = selection;
  const ctx: Context = { ...actor, has: key => extras.includes(key) && items.some(k => Object.hasOwn(options[k], key)) };
  const notes: string[] = [];
  const files: Output[] = [];
  if (items.includes("articles")) files.push(excel("Bibliotheque/Articles", "Catalogue et prix de référence", () => articles(ctx)));
  if (items.includes("assemblies")) files.push(excel("Bibliotheque/Ouvrages", "Compositions, articles et sous-ouvrages", () => assemblies(ctx)));
  if (items.includes("prices")) files.push(excel("Bibliotheque/Tarifs", "Prix par fournisseur", () => prices(ctx)));
  let quotes: Inventory["quotes"] = [];
  if (items.includes("summary") || items.includes("quotes")) {
    const estimates = await estimateFiles(ctx, selection, notes);
    files.push(...estimates.files);
    quotes = estimates.quotes;
  }
  if (items.includes("labor")) files.push(excel("Parametres/Main-oeuvre", "Qualifications et taux horaires", () => labor(ctx)));
  if (items.includes("supplies")) files.push(excel("Parametres/Fournitures", "Familles et coefficients", () => supplies(ctx)));
  if (items.includes("customers")) files.push(excel("Annuaires/Clients", "Bibliothèque clients", () => customers(ctx)));
  if (items.includes("suppliers")) files.push(excel("Annuaires/Fournisseurs", "Bibliothèque fournisseurs", () => suppliers(ctx)));
  files.push(...await personalFiles(ctx, items, notes));

  const date = new Date().toISOString();
  const names = files.map(f => f.name);
  const manifest = textFile("Inventaire.txt", "Contenu et contrôles d’intégrité", async () => [
    "MergeOne · Export du " + date, actor.tenantName, items.map(k => sections[k]).join(" · "),
    "", "Contenu de l’archive", ...names, "", ...notes,
    "Export des données enregistrées. Les modifications non enregistrées ne sont pas incluses.",
    "Conservez cette archive confidentielle dans un emplacement protégé.",
  ].join("\n"));
  files.push(manifest);
  const inventory: Inventory = { files: files.map(({ name, detail }) => ({ name, detail })), notes, quotes };
  return { files, inventory, date };
}

// Build the archive only after every requested file succeeds. Never deliver a partial ZIP on error.
export async function archive(files: Output[], signal: AbortSignal) {
  if (files.length === 1) throw badRequest("Aucun fichier disponible dans cette sélection.");
  const entries: Record<string, Uint8Array> = {};
  const checksums = ["", "Empreintes SHA-256"];
  let size = 0;
  for (const file of files) {
    signal.throwIfAborted();
    if (Object.hasOwn(entries, file.name)) throw new Error("Nom de fichier en double.");
    let bytes = await file.read();
    if (!bytes.length) throw new Error("Fichier vide.");
    if (file.name === "Inventaire.txt") {
      bytes = Buffer.concat([bytes, Buffer.from("\n" + checksums.join("\n") + "\n")]);
    } else {
      checksums.push(createHash("sha256").update(bytes).digest("hex") + "  " + file.name);
    }
    size += bytes.byteLength;
    // The compressed workbooks and the final ZIP coexist briefly in the process.
    if (size > 96 * 1024 * 1024) throw payloadTooLarge("Archive trop volumineuse. Exportez les rubriques séparément.");
    entries[file.name] = bytes;
  }
  signal.throwIfAborted();
  return zipSync(entries, { level: 0 });
}

export async function previewWorkbook(bytes: Uint8Array): Promise<Preview> {
  const book = new Workbook();
  await book.xlsx.load(new Uint8Array(bytes).buffer);
  return { sheets: book.worksheets.map(sheet => ({
    name: sheet.name,
    rows: (sheet.getRows(1, Math.min(7, sheet.rowCount)) ?? []).map(row =>
      Array.from({ length: Math.min(16, sheet.columnCount) }, (_, i) => row.getCell(i + 1).text.slice(0, 180))),
  })) };
}
