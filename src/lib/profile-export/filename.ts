import { chapterOrder, type Chapter } from "./document/contents";
import { sectionIds, type Section, type Selection } from "./selection";

// Keep customer names, message subjects and database identifiers out of download history.
const archiveLabels: Record<Section, string> = {
  articles: "Articles", assemblies: "Ouvrages-et-compositions", prices: "Tarifs-fournisseurs",
  summary: "Recapitulatif-devis", quotes: "Devis", labor: "Main-oeuvre", supplies: "Fournitures",
  company: "Profil-entreprise", customers: "Clients", suppliers: "Fournisseurs",
  models: "Modeles", outlines: "Gabarits",
};
const wordLabels: Record<Chapter, string> = {
  identity: "Identite", clients: "Clients", suppliers: "Fournisseurs", orders: "Commandes", drafts: "Brouillons",
};

type Export =
  | ({ format: "zip"; incomplete: boolean } & Pick<Selection, "items" | "extras">)
  | { format: "docx"; chapters: readonly Chapter[] };

function subject(selection: Export) {
  if (selection.format === "docx") {
    const titles = chapterOrder.filter(key => selection.chapters.includes(key)).map(key => wordLabels[key]);
    return titles.length === 1 && titles[0] === "Brouillons" ? "Brouillons-fournisseurs" : "Trames-" + titles.join("-");
  }
  const keys = sectionIds.filter(key => selection.items.includes(key));
  const label = keys.length === sectionIds.length ? "Export-toutes-rubriques"
    : keys.join() === "articles,assemblies,prices" ? "Bibliotheque-metier"
    : keys.join() === "articles,assemblies,prices,summary,quotes" ? "Bibliotheque-et-devis"
    : keys.map(key => archiveLabels[key]).join("_");
  const quotes = keys.includes("quotes");
  return label + (quotes && selection.extras.includes("pdf") ? "_PDF" : "")
    + (quotes && selection.extras.includes("internal") ? "_Sous-details-internes" : "")
    + (selection.incomplete ? "_Incomplet" : "");
}

const paris = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

export function exportFilename(selection: Export, date: Date, url: string) {
  const { hostname, port } = new URL(url);
  const environment = ["localhost", "127.0.0.1", "[::1]"].includes(hostname) ? (port ? "DEV-" + port + "_" : "DEV_") : "";
  const parts = Object.fromEntries(paris.formatToParts(date).map(p => [p.type, p.value]));
  const stamp = `${parts.year}-${parts.month}-${parts.day}_${parts.hour}h${parts.minute}m${parts.second}`;
  // Independent of the clock, including parallel downloads and the repeated autumn hour.
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
  return `MG1_${environment}${subject(selection)}_${stamp}_${nonce}.${selection.format}`;
}

export function downloadFilename(response: Response, selection: Export) {
  const disposition = response.headers.get("Content-Disposition");
  const name = disposition?.match(/^attachment; filename="(MG1_[A-Za-z0-9_-]{1,245}\.(?:zip|docx))"$/)?.[1];
  return name?.endsWith("." + selection.format) ? name : exportFilename(selection, new Date(), window.location.href);
}
