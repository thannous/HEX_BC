/**
 * Proposer les prix d'un brouillon (TI-808) : les lignes restées sans prix, regroupées par article (désignation, DN,
 * matériau, unité) pour une consultation fournisseur, avec leur quantité cumulée. Pur : sert l'export CSV et la copie.
 */
import { DIMENSION_PATTERNS, normalizeDimensionText } from "@/lib/estimates/price-reuse-matching";
import { measurementUnitToken, normalizeMeasurementUnit } from "@/lib/units/normalize";

export type ConsultationSourceLine = {
  id: string;
  title: string;
  unit_code: string | null;
  quantity: number | null;
  section_path: readonly string[];
};

export type ConsultationArticle = {
  key: string;
  designation: string;
  dn: string | null;
  material: string | null;
  unit: string | null;
  /** Somme des quantités, en millièmes exacts puis rendue en nombre ; nulle si une ligne n'a pas de quantité. */
  quantity: number | null;
  lineIds: string[];
  sections: string[];
};

// Matériaux courants en plomberie et CVC, dans l'ordre de lecture : « multicouche » avant « PER » qu'il contient parfois.
const MATERIALS: ReadonlyArray<[RegExp, string]> = [
  [/\bmulti\s*-?\s*couches?\b/u, "Multicouche"],
  [/\bper\b/u, "PER"],
  [/\bpehd\b/u, "PEHD"],
  [/\bppr?\b|\bpolypropylene\b/u, "PP"],
  [/\bpvc\b/u, "PVC"],
  [/\bcuivre\b|\bcu\b/u, "Cuivre"],
  [/\binox(?:ydable)?\b/u, "Inox"],
  [/\bgalva(?:nise)?\b/u, "Acier galvanisé"],
  [/\bacier\b/u, "Acier"],
  [/\bfonte\b/u, "Fonte"],
  [/\blaiton\b/u, "Laiton"],
  [/\bbronze\b/u, "Bronze"],
];

const folded = (text: string) => text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** DN lu comme la reprise des prix le lit (« DN 20 », « dn20 », « DN-20 »). */
export function consultationDn(title: string): string | null {
  const text = normalizeDimensionText(title);
  const pattern = DIMENSION_PATTERNS.find((entry) => entry.kind === "dn");
  if (!pattern) return null;
  const values = [...new Set([...text.matchAll(new RegExp(pattern.pattern.source, "g"))].map((match) => pattern.value(match)))];
  return values.length > 0 ? values.map((value) => value.replace(/^dn/, "DN ")).join(" / ") : null;
}

export function consultationMaterial(title: string): string | null {
  const text = folded(title);
  for (const [pattern, label] of MATERIALS) if (pattern.test(text)) return label;
  return null;
}

function unitOf(unit: string | null) {
  const raw = unit?.trim();
  if (!raw) return { key: "", label: null };
  const code = normalizeMeasurementUnit(raw).unitCode;
  return { key: code ?? measurementUnitToken(raw), label: code ?? raw };
}

/** Même article : même désignation (casse, accents, espaces et ponctuation de bord ignorés) et même unité. */
function designationKey(title: string) {
  return normalizeDimensionText(title).replace(/[^a-z0-9./x]+/g, " ").trim();
}

function toThousandths(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.round(value * 1000);
}

export function groupConsultationArticles(lines: readonly ConsultationSourceLine[]): ConsultationArticle[] {
  const groups = new Map<string, ConsultationArticle & { thousandths: number | null }>();
  for (const line of lines) {
    const unit = unitOf(line.unit_code);
    const key = JSON.stringify([designationKey(line.title), unit.key]);
    let group = groups.get(key);
    if (!group) {
      group = { key, designation: line.title.trim(), dn: consultationDn(line.title), material: consultationMaterial(line.title),
        unit: unit.label, quantity: null, thousandths: 0, lineIds: [], sections: [] };
      groups.set(key, group);
    }
    group.lineIds.push(line.id);
    const quantity = toThousandths(line.quantity);
    group.thousandths = group.thousandths === null || quantity === null ? null : group.thousandths + quantity;
    const section = line.section_path.join(" › ");
    if (section && !group.sections.includes(section)) group.sections.push(section);
  }
  return [...groups.values()].map(({ thousandths, ...group }) => ({ ...group, quantity: thousandths === null ? null : thousandths / 1000 }))
    .sort((left, right) => left.designation.localeCompare(right.designation, "fr"));
}

const HEADERS = ["Désignation", "DN", "Matériau", "Unité", "Quantité", "Lignes", "Sections"];
const quantityText = (value: number | null) => (value === null ? "" : String(value).replace(".", ","));

function rows(articles: readonly ConsultationArticle[]) {
  return articles.map((article) => [article.designation, article.dn ?? "", article.material ?? "", article.unit ?? "",
    quantityText(article.quantity), String(article.lineIds.length), article.sections.join(" ; ")]);
}

/** CSV pour un tableur français : séparateur « ; », champs entre guillemets au besoin, BOM UTF-8 ajouté par l'appelant. */
export function consultationCsv(articles: readonly ConsultationArticle[]): string {
  const cell = (value: string) => {
    // A cell starting with a formula sign is read as text by the spreadsheet.
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [HEADERS, ...rows(articles)].map((row) => row.map(cell).join(";")).join("\r\n") + "\r\n";
}

/** Texte tabulé à coller dans un tableur ou un courriel de consultation. */
export function consultationTsv(articles: readonly ConsultationArticle[]): string {
  const cell = (value: string) => value.replace(/[\t\r\n]+/g, " ");
  return [HEADERS, ...rows(articles)].map((row) => row.map(cell).join("\t")).join("\n");
}
