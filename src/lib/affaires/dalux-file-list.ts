import { openZip } from "../cad/zip";
import { isPlanExportDrawing, isPlanExportPath } from "./plan-export-origin";
import { MAX_REGISTER_BYTES } from "./plan-export-inventory";

export type DaluxFileListRow = { name: string; folder?: string; daluxVersion?: string; declaredRevision?: string; sheetNumber?: string };
const HEADERS = {
  name: ["file name", "filename", "nom du fichier", "nom de fichier", "nom"],
  folder: ["folder", "folder path", "file path", "path", "dossier", "chemin", "chemin du dossier", "chemin du fichier"],
  daluxVersion: ["version", "file version", "version du fichier", "version dalux"],
  declaredRevision: ["revision", "indice", "indice de revision"],
  sheetNumber: ["drawing number", "sheet number", "numero de plan", "numero du plan", "n° de plan"],
} as const;
const normalize = (value: string) => value.normalize("NFC").toLowerCase();

function readSheet(rows: string[][]) {
  for (const [index, row] of rows.slice(0, 20).entries()) {
    const headers = row.map(cell => cell.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, ""));
    const column = (key: keyof typeof HEADERS) => headers.findIndex(header => (HEADERS[key] as readonly string[]).includes(header));
    const nameColumn = column("name");
    if (nameColumn < 0) continue;
    const columns = { folder: column("folder"), daluxVersion: column("daluxVersion"),
      declaredRevision: column("declaredRevision"), sheetNumber: column("sheetNumber") };
    const result: DaluxFileListRow[] = [];
    for (const cells of rows.slice(index + 1)) {
      const name = cells[nameColumn]?.trim().replaceAll("\\", "/");
      if (!name || !isPlanExportDrawing(name)) continue;
      const fields: DaluxFileListRow = { name: name.split("/").at(-1)! };
      for (const key of ["folder", "daluxVersion", "declaredRevision", "sheetNumber"] as const) {
        const value = cells[columns[key]]?.trim();
        if (value && value.length <= (key === "folder" ? 1024 : 120) && !/\p{Cc}/u.test(value)) fields[key] = value;
      }
      if (!fields.folder && name.includes("/")) fields.folder = name.slice(0, name.lastIndexOf("/"));
      result.push(fields);
    }
    return result;
  }
  return null;
}

/** Only text and stored values in the export list are needed. Formulas and external links are never followed. */
export async function readDaluxFileList(file: File): Promise<DaluxFileListRow[]> {
  const invalid = "Liste Dalux illisible. Choisissez un export Excel des fichiers ou continuez sans liste.";
  if (file.size > MAX_REGISTER_BYTES) throw new Error("La liste Excel dépasse 4 Mio.");
  const zip = openZip(new Uint8Array(await file.arrayBuffer()), { maxEntries: 256, uniqueNames: true });
  if (!zip) throw new Error(invalid);
  const sheets = zip.names.filter(name => /^xl\/worksheets\/[^/]+\.xml$/i.test(name));
  const stringsName = "xl/sharedStrings.xml";
  const parts = [...sheets, stringsName];
  if (!sheets.length || sheets.length > 12 || parts.reduce((sum, name) => sum + (zip.size(name) ?? 0), 0) > 8 * 1024 * 1024) throw new Error(invalid);
  const xml = async (name: string) => {
    const bytes = await zip.read(name, 3 * 1024 * 1024);
    if (!bytes) throw new Error(invalid);
    const source = new TextDecoder().decode(bytes);
    if (/<!DOCTYPE/i.test(source)) throw new Error(invalid);
    const doc = new DOMParser().parseFromString(source, "application/xml");
    if (doc.getElementsByTagName("parsererror").length) throw new Error(invalid);
    return doc;
  };
  const text = (element: Element) => Array.from(element.getElementsByTagNameNS("*", "t"), node => node.textContent).join("");
  const strings = zip.size(stringsName) === null ? [] : Array.from((await xml(stringsName)).getElementsByTagNameNS("*", "si"), text);
  const result: DaluxFileListRow[] = [];
  let recognized = false;
  for (const name of sheets) {
    const sheet = await xml(name);
    const sheetRows = sheet.getElementsByTagNameNS("*", "row");
    if (sheetRows.length > 10_000) throw new Error(invalid);
    const matrix = Array.from(sheetRows, row => {
      const values: string[] = [];
      for (const cell of row.getElementsByTagNameNS("*", "c")) {
        const ref = /^([A-Z]{1,2})\d+$/.exec(cell.getAttribute("r") ?? "");
        if (!ref || cell.getElementsByTagNameNS("*", "f").length) continue;
        const column = [...ref[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
        const value = cell.getElementsByTagNameNS("*", "v")[0]?.textContent ?? "";
        const type = cell.getAttribute("t");
        values[column] = type === "s" ? strings[Number(value)] ?? "" : type === "inlineStr" ? text(cell) : value;
      }
      return values;
    });
    const rows = readSheet(matrix);
    if (rows !== null) {
      recognized = true;
      result.push(...rows);
    }
  }
  if (!recognized) throw new Error("La liste Excel doit contenir une colonne « Nom du fichier ».");
  return result;
}

/** An explicit folder wins. A bare name only matches when it is unique on both sides. */
export function matchDaluxFiles(rows: DaluxFileListRow[], paths: string[]) {
  const nameCounts = new Map<string, number>();
  const byName = new Map<string, DaluxFileListRow[]>();
  for (const path of paths) {
    const name = normalize(path.split("/").at(-1)!);
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
  }
  for (const row of rows) {
    const name = normalize(row.name);
    const list = byName.get(name) ?? [];
    list.push(row);
    byName.set(name, list);
  }
  const rowMatches = new Map<DaluxFileListRow, number>();
  const matches = paths.map(path => {
    const key = normalize(path);
    const name = key.split("/").at(-1)!;
    const candidates = byName.get(name) ?? [];
    const exact = candidates.filter(row => {
      if (!row.folder) return false;
      const folder = normalize(row.folder).replaceAll("\\", "/").replace(/^\/+|\/+$/g, "");
      const full = folder.split("/").at(-1) === name ? folder : [folder, name].filter(Boolean).join("/");
      return isPlanExportPath(full) && (key === full || key.endsWith("/" + full));
    });
    for (const row of exact) rowMatches.set(row, (rowMatches.get(row) ?? 0) + 1);
    return { path, name, candidates, exact };
  });
  return new Map(matches.map(({ path, name, candidates, exact }) => [path, {
    options: exact.length ? exact : candidates,
    automatic: exact.length === 1 && rowMatches.get(exact[0]) === 1
      || candidates.length === 1 && !candidates[0].folder && nameCounts.get(name) === 1,
  }]));
}
