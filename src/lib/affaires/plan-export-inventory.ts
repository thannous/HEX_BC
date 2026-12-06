import { openZip } from "../cad/zip";
import { AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES } from "./intake";
import { isPlanExportDrawing, isPlanExportPath } from "./plan-export-origin";

const MAX_EXPORT_BYTES = 500 * 1024 * 1024;
const MAX_ENTRIES = 2000;
export const MAX_REGISTER_BYTES = 4 * 1024 * 1024;

export type PlanExportFile = {
  path: string;
  size: number;
  file: () => Promise<File>;
};

/** Inventory first. Only the files the estimator subsequently chooses are inflated. */
export async function inspectPlanExport(files: File[]) {
  const entries: PlanExportFile[] = [];
  let total = 0;
  const paths = new Set<string>();
  const sizeError = "Le lot de plans dépasse 500 Mio décompressés.";
  function add(rawPath: string, size: number, read: () => Promise<File>) {
    total += size;
    if (total > MAX_EXPORT_BYTES) throw new Error(sizeError);
    const path = rawPath.replaceAll("\\", "/").normalize("NFC");
    if (!isPlanExportPath(path)) throw new Error("Un chemin du lot est invalide. Vérifiez le dossier exporté.");
    if (path.split("/").some(part => part.startsWith(".") || part === "__MACOSX")) return;
    if (!isPlanExportDrawing(path) && !/\.xlsx$/i.test(path)) return;
    const key = path.toLowerCase();
    if (paths.has(key)) throw new Error(`Chemin présent plusieurs fois : ${path}. Choisissez le dossier contenant les fichiers.`);
    paths.add(key);
    entries.push({ path, size, file: read });
  }
  if (files.length > MAX_ENTRIES) throw new Error("Un export peut contenir jusqu’à 2 000 entrées.");
  if (files.length === 1 && /\.zip$/i.test(files[0].name) && !files[0].webkitRelativePath) {
    if (files[0].size > MAX_EXPORT_BYTES) throw new Error("L’archive dépasse 500 Mio.");
    const zip = openZip(new Uint8Array(await files[0].arrayBuffer()), { maxEntries: MAX_ENTRIES, uniqueNames: true });
    if (!zip) throw new Error("Archive ZIP illisible, trop volumineuse ou contenant des chemins en double.");
    for (const path of zip.names) {
      if (path.endsWith("/") && zip.size(path) === 0) continue;
      add(path, zip.size(path)!, async () => {
        const limit = /\.xlsx$/i.test(path) ? MAX_REGISTER_BYTES : AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES;
        const data = await zip.read(path, limit);
        if (!data) throw new Error(`Lecture impossible pour « ${path} ». Vérifiez la taille et l’intégrité du fichier.`);
        return new File([new Uint8Array(data)], path.split(/[/\\]/).at(-1)!, {
          type: /\.pdf$/i.test(path) ? "application/pdf" : "application/octet-stream",
        });
      });
    }
  } else {
    if (files.some(file => !file.webkitRelativePath && /\.zip$/i.test(file.name))) {
      throw new Error("Choisissez une archive ZIP à la fois, ou un dossier décompressé.");
    }
    for (const file of files) add(file.webkitRelativePath || file.name, file.size, async () => file);
  }
  const drawings = entries.filter(entry => isPlanExportDrawing(entry.path));
  if (!drawings.length) throw new Error("Aucun plan PDF, DWG ou DXF dans cette sélection.");
  return { drawings, registers: entries.filter(entry => /\.xlsx$/i.test(entry.path)) };
}

export const planExportFolder = (path: string) => path.split("/").slice(0, -1)
  .filter(part => !/^(?:pdf|dwg|dxf|cad|cao)$/i.test(part)).join("/").normalize("NFC").toLowerCase();

/** Present alternative formats together. Identically named files of the same format remain individually selectable. */
export function groupPlanRepresentations<T extends { path: string }>(drawings: T[], metadata: ReadonlyMap<string, { sheetNumber?: string; declaredRevision?: string }>, mode: "inventory" | "deposit" = "inventory") {
  const normalize = (value: string) => value.normalize("NFC").toLowerCase();
  const numbers = new Map<string, Set<string>>();
  const revisions = new Map<string, Set<string>>();
  const stemOf = (path: string) => normalize(path.split("/").at(-1)!.replace(/\.[^.]+$/, ""));
  function remember(index: Map<string, Set<string>>, key: string, value: string) {
    const known = index.get(key);
    if (known) known.add(normalize(value)); else index.set(key, new Set([normalize(value)]));
  }
  if (mode === "inventory") for (const [path, row] of metadata) {
    const stem = JSON.stringify([planExportFolder(path), stemOf(path)]);
    if (row.sheetNumber) remember(numbers, stem, row.sheetNumber);
    if (row.declaredRevision) remember(revisions, JSON.stringify([stem, normalize(row.sheetNumber ?? "")]), row.declaredRevision);
  }
  const unique = (values?: Set<string>) => values?.size === 1 ? values.values().next().value : undefined;
  const groups = new Map<string, T[]>();
  for (const drawing of drawings) {
    const row = metadata.get(drawing.path);
    const stem = stemOf(drawing.path);
    const scope = planExportFolder(drawing.path);
    const base = JSON.stringify([scope, stem]);
    const number = row?.sheetNumber || unique(numbers.get(base));
    const revision = row?.declaredRevision || unique(revisions.get(JSON.stringify([base, normalize(number ?? "")])));
    // A multipart request may contain just one batch of the reviewed inventory.
    // Only fully declared sheet identities or wholly unnamed local alternatives can be verified again from that batch.
    const partial = mode === "deposit" && Boolean(number) !== Boolean(revision);
    const key = partial ? JSON.stringify(["partial", drawing.path]) :
      normalize(JSON.stringify([number && revision ? null : scope, number || stem, revision || ""]));
    const group = groups.get(key) ?? [];
    group.push(drawing);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(group => {
    const formats = new Set(group.map(file => file.path.split(".").at(-1)!.toLowerCase()));
    return formats.size > 1 ? [group] : group.map(file => [file]);
  });
}

export function applyPlanFolderChoices<T extends { path: string }>(groups: T[][], distinctPaths: ReadonlySet<string>) {
  return groups.flatMap(group => {
    if (!group.every(file => distinctPaths.has(file.path))) return [group];
    const folders = new Map<string, T[]>();
    for (const file of group) {
      const key = planExportFolder(file.path);
      const sameFolder = folders.get(key);
      if (sameFolder) sameFolder.push(file); else folders.set(key, [file]);
    }
    return [...folders.values()];
  });
}

/** If a register edit merges previously independent choices, ask again for every affected sheet. */
export function reconcilePlanSelection(groups: { path: string }[][], selected: string[]) {
  const checked = new Set(selected);
  for (const group of groups) {
    const chosen = group.filter(file => checked.has(file.path));
    if (chosen.length > 1) for (const file of chosen) checked.delete(file.path);
  }
  return selected.filter(path => checked.has(path));
}
