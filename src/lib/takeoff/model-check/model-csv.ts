/**
 * The export of a BIM model the estimator compares the takeoff to, once measured (« Comparer à la maquette »): per level,
 * network and diameter, a number of elements and a length of pipe. Read in the browser only: the file is never sent to the
 * server, never stored, and never given to a plan reading, a model or the assistant. Its quantities never become a quantity
 * retained or sent to an estimate.
 *
 * Two layouts are read, `;`-separated, with or without the UTF-8 mark, a point (or a comma) as decimal separator:
 * - by network: `niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m`;
 * - by tranche: `niveau;tranche;categorie;reseau;diametre_mm;nombre;longueur_etage_m`.
 */

export const MODEL_CSV_MAX_BYTES = 5 * 1024 * 1024;
export const MODEL_CSV_MAX_ROWS = 50_000;
const MAX_ISSUES = 50;

export type ModelCsvLayout = "network" | "tranche";

export type ModelRow = {
  /** Line of the file (1 for the headings). */
  line: number;
  level: string;
  tranche: string | null;
  /** The category and network as the file writes them, together (« Tube EUH »). */
  label: string;
  /** The category column of the tranche layout (« Tube »), null in the network layout, where the label holds both. */
  category: string | null;
  /** The network column of the tranche layout (« EUH »), null in the network layout. */
  network: string | null;
  /** Diameter, or insulation thickness, in mm. */
  diameter: number | null;
  count: number | null;
  /** Length on the level, in metres. */
  length: number | null;
  /** The `perimetre` column (« oui » / « non »), null when the file has none or leaves it blank. */
  inScope: boolean | null;
};

export type ModelCsvIssue = { line: number; message: string };
export type ModelCsv = { layout: ModelCsvLayout; rows: ModelRow[]; issues: ModelCsvIssue[]; skipped: number };

export class ModelCsvError extends Error {}

const fold = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_")
  .replace(/^_|_$/g, "");

const HEADINGS = {
  level: ["niveau", "level", "etage"],
  tranche: ["tranche"],
  scope: ["perimetre", "dans_perimetre"],
  label: ["categorie_ou_reseau", "categorie_reseau"],
  category: ["categorie"],
  network: ["reseau"],
  diameter: ["diametre_ou_epaisseur_mm", "diametre_mm", "diametre", "dn"],
  count: ["nombre", "nb", "quantite"],
  length: ["longueur_etage_m", "longueur_m", "longueur"],
} as const;

/** The cells of each line of a delimited text: quoted cells may hold the delimiter, a doubled quote or a line break. */
export function splitDelimited(text: string, delimiter: string): string[][] {
  const lines: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quoted) {
      if (char === "\"" && text[index + 1] === "\"") {
        cell += "\"";
        index += 1;
      } else if (char === "\"") quoted = false;
      else cell += char;
      continue;
    }
    if (char === "\"" && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (char === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      cells.push(cell);
      lines.push(cells);
      cells = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || cells.length) {
    cells.push(cell);
    lines.push(cells);
  }
  return lines;
}

/**
 * A quantity of the file: digits with a point or a comma as decimal separator, spaces between thousands allowed. Blank is
 * null; anything else (a sign, a thousands point followed by a decimal comma, a word) is no number.
 */
export function readModelNumber(text: string): number | null | "invalid" {
  const compact = text.replace(/[\s  ]/g, "");
  if (!compact) return null;
  if (!/^\d+(?:[.,]\d+)?$/.test(compact)) return "invalid";
  const value = Number(compact.replace(",", "."));
  return Number.isFinite(value) ? value : "invalid";
}

function readScope(text: string): boolean | null | "invalid" {
  const value = fold(text);
  if (!value) return null;
  if (["oui", "o", "yes", "y", "vrai", "true", "1", "x"].includes(value)) return true;
  if (["non", "n", "no", "faux", "false", "0"].includes(value)) return false;
  return "invalid";
}

function columnOf(headings: string[], names: readonly string[]) {
  return headings.findIndex((heading) => (names as readonly string[]).includes(heading));
}

/** The model's rows, with the lines it could not read; throws when the file is not one of the two layouts. */
export function readModelCsv(input: string): ModelCsv {
  const text = input.replace(/^\uFEFF/, "");
  if (!text.trim()) throw new ModelCsvError("Le fichier est vide.");
  const firstLine = text.slice(0, text.search(/\r|\n|$/));
  const delimiter = firstLine.includes(";") ? ";" : firstLine.includes("\t") ? "\t" : ",";
  const lines = splitDelimited(text, delimiter);
  const headingIndex = lines.findIndex((cells) => cells.some((cell) => cell.trim()));
  const headings = lines[headingIndex].map((cell) => fold(cell));
  const column = Object.fromEntries(Object.entries(HEADINGS).map(([key, names]) => [key, columnOf(headings, names)])) as
    Record<keyof typeof HEADINGS, number>;
  const layout: ModelCsvLayout | null = column.label >= 0 ? "network"
    : column.category >= 0 && column.network >= 0 ? "tranche" : null;
  const missing = [
    column.level < 0 && "niveau",
    !layout && "categorie_ou_reseau (ou categorie et reseau)",
    column.diameter < 0 && "diametre",
    column.count < 0 && column.length < 0 && "nombre ou longueur_etage_m",
  ].filter(Boolean);
  if (!layout || missing.length) {
    throw new ModelCsvError(`Colonnes introuvables : ${missing.join(", ")}. La première ligne doit nommer les colonnes de l’export `
      + "de la maquette, séparées par des points-virgules.");
  }

  const rows: ModelRow[] = [];
  const issues: ModelCsvIssue[] = [];
  let skipped = 0;
  const flag = (line: number, message: string) => {
    skipped += 1;
    if (issues.length < MAX_ISSUES) issues.push({ line, message });
  };
  const cellOf = (cells: string[], index: number) => (index >= 0 ? cells[index] ?? "" : "").trim();

  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const cells = lines[index];
    const line = index + 1;
    if (!cells.some((cell) => cell.trim())) continue;
    if (rows.length >= MODEL_CSV_MAX_ROWS) {
      throw new ModelCsvError(`Le fichier dépasse ${MODEL_CSV_MAX_ROWS.toLocaleString("fr-FR")} lignes : découpez l’export.`);
    }
    const level = cellOf(cells, column.level);
    const category = layout === "tranche" ? cellOf(cells, column.category) : null;
    const network = layout === "tranche" ? cellOf(cells, column.network) : null;
    const label = layout === "tranche" ? [category, network].filter(Boolean).join(" ") : cellOf(cells, column.label);
    if (!level) {
      flag(line, "Niveau absent.");
      continue;
    }
    if (!label) {
      flag(line, layout === "tranche" ? "Catégorie et réseau absents." : "Catégorie ou réseau absent.");
      continue;
    }
    const diameter = readModelNumber(cellOf(cells, column.diameter));
    const count = readModelNumber(cellOf(cells, column.count));
    const length = readModelNumber(cellOf(cells, column.length));
    const scope = column.scope >= 0 ? readScope(cellOf(cells, column.scope)) : null;
    const invalid = [diameter === "invalid" && "diamètre", count === "invalid" && "nombre", length === "invalid" && "longueur",
      scope === "invalid" && "périmètre"].filter(Boolean);
    if (invalid.length) {
      flag(line, `Valeur illisible : ${invalid.join(", ")}.`);
      continue;
    }
    if (count === null && length === null) {
      flag(line, "Ni nombre ni longueur.");
      continue;
    }
    rows.push({ line, level, tranche: column.tranche >= 0 ? cellOf(cells, column.tranche) || null : null, label,
      category: category || null, network: network || null, diameter: diameter as number | null, count: count as number | null,
      length: length as number | null, inScope: scope as boolean | null });
  }
  if (!rows.length) throw new ModelCsvError("Aucune ligne de quantités lisible dans le fichier.");
  return { layout, rows, issues, skipped };
}
