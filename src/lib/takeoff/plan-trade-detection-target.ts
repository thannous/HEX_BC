import { compactSearchText } from "./plan-search";
import { networkOfLegendCode } from "./vectors/vocabulary";

// A poste names one object. Keep every stated constraint, including the distinction
// between printed Ø and DN. A partial match in a specification, note or mixed item
// could otherwise take the reader to a different object.
type Trade = "valve" | "fixture" | "air" | "wall" | "opening";
const families: readonly [Trade, RegExp, string][] = [
  ["valve", /^(?:vanne(?:darret|disolement|desectionnement)?|robinets?darret)/, "Vanne"],
  ["fixture", /^lavabos?/, "Lavabo"],
  ["fixture", /^laves?mains?/, "Lave-mains"],
  ["air", /^bouches?(?:de)?soufflage/, "Bouche de soufflage"],
  ["air", /^bouches?d?extraction/, "Bouche d’extraction"],
  ["air", /^bouches?(?:de)?reprise/, "Bouche de reprise"],
  ["air", /^grilles?(?:de)?soufflage/, "Grille de soufflage"],
  ["air", /^grilles?(?:de)?reprise/, "Grille de reprise"],
  ["air", /^diffuseurs?(?:de)?soufflage/, "Diffuseur de soufflage"],
  ["wall", /^cloisons?/, "Cloison"],
  ["wall", /^murs?/, "Mur"],
  ["wall", /^voiles?/, "Voile"],
  ["opening", /^blocs?portes?/, "Bloc-porte"],
  ["opening", /^portes?fenetres?/, "Porte-fenêtre"],
  ["opening", /^fenetres?/, "Fenêtre"],
  ["opening", /^portes?/, "Porte"],
];

type Target = { family: string; detail?: string; size?: string };

const material: Record<string, string> = {
  beton: "béton", betonarme: "béton armé", maconnerie: "maçonnerie", brique: "brique", porteur: "porteur",
  bois: "bois", pvc: "PVC", alu: "aluminium", aluminium: "aluminium", interieur: "intérieur", exterieur: "extérieur",
  interieure: "intérieure", exterieure: "extérieure",
};

function valveNetwork(code: string) {
  if (code === "eaufroide" || code === "eaufroidesanitaire") return "EF";
  if (code === "eauchaudesanitaire") return "ECS";
  return networkOfLegendCode(code);
}

/** Whole labels only. Unsupported constraints and combinations stay available through literal search. */
export function printedTarget(value: string): Target | null {
  if (value.length > 160 || /[+?=<>]|\d\s*[,./–-]\s*\d/.test(value)) return null;
  // Resolve the plural before removing spaces. The S in "Vanne SPK" starts the network.
  const text = compactSearchText(value.trim().replace(/^vannes\b/i, "vanne").replaceAll("×", "x"));
  const type = families.find(([, match]) => match.test(text));
  if (!type) return null;
  const [trade, match, family] = type;
  const rest = text.replace(match, "");
  if (!rest) return family === "Porte" ? null : { family };

  if (trade === "valve") {
    const size = /(dn|ø)([1-9]\d{0,3})(?:mm)?/.exec(rest);
    if (size && size.index !== 0 && size.index + size[0].length !== rest.length) return null;
    const code = size ? rest.replace(size[0], "") : rest;
    const network = valveNetwork(code);
    if (code && !network) return null;
    return { family, detail: network ?? undefined, size: size ? size[1].toUpperCase() + " " + size[2] : undefined };
  }
  if (trade === "air") {
    const size = /^(ø)?([1-9]\d{1,3}(?:x[1-9]\d{1,3})?)(?:mm)?$/.exec(rest);
    return size ? { family, size: (size[1] ? "Ø " : "") + size[2] } : null;
  }
  if (trade === "fixture") return rest === "pmr" ? { family, detail: "PMR" } : null;

  const dimension = trade === "opening" ? /([1-9]\d{1,3})x([1-9]\d{1,3})(mm|cm)?$/.exec(rest) : null;
  const spec = (dimension ? rest.slice(0, dimension.index) : rest).replace(/^en(?=\w)/, "");
  const size = dimension ? dimension[1] + " × " + dimension[2] + (dimension[3] ? " " + dimension[3] : "") : undefined;
  if (trade === "wall") {
    if (family === "Cloison" && /^ba[1-9]\d$/.test(spec)) return { family, detail: spec.toUpperCase() };
    if (!/^(?:beton(?:arme)?|maconnerie|brique|porteur)$/.test(spec)) return null;
  } else if (spec && !/^(?:bois|pvc|alu(?:minium)?|(?:in|ex)terieure?)$/.test(spec)) return null;
  if (!spec && !size) return null;
  return { family, detail: material[spec], size };
}

export function posteTarget(designation: string) {
  return printedTarget(designation.trim().replace(/^(?:fourniture(?: et pose)?|pose) (?:de |d['’])(?:une? )?/i, ""));
}

export function targetLabel(target: Target) {
  return [target.family, target.detail, target.size].filter(Boolean).join(" ");
}

export function matchesTarget(poste: Target, label: Target) {
  return poste.family === label.family && (!poste.detail || poste.detail === label.detail) && (!poste.size || poste.size === label.size);
}
