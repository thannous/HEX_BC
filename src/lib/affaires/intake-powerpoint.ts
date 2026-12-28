import "server-only";

import { posix } from "node:path";
import { SaxesParser } from "saxes";
import type { OpenAiDecisionImage } from "@/lib/ai/decisions";
import type { AffaireIntakeExtractedMetadata } from "./intake";
import { readXlsxArchiveWithinBudget } from "./intake-office-archive";

const messages = {
  PPTX_INVALID: "Présentation invalide ou endommagée. Réenregistrez-la en PPTX ou exportez-la en PDF.",
  PPTX_LIMIT: "La présentation dépasse les limites de lecture. Scindez-la ou exportez les diapositives utiles en PDF.",
  PPTX_PROTECTED: "Présentation chiffrée ou au format ancien. Enregistrez une copie PPTX sans mot de passe.",
  PPTX_EMPTY: "Aucun texte ni visuel exploitable. Ajoutez un export PDF des diapositives utiles.",
  PPTX_IMAGES_ONLY: "Aucun texte extrait. Pour lire les images, relancez l'analyse avec une source IA compatible.",
};

export class PowerPointReadError extends Error {
  constructor(readonly code: keyof typeof messages) { super(messages[code]); }
}

type Part = { name: string; attr: Record<string, string>; children: Part[]; text: string };
type Archive = Record<string, Uint8Array>;
type Presentation = NonNullable<AffaireIntakeExtractedMetadata["presentation"]>;
const invalid = (): never => { throw new PowerPointReadError("PPTX_INVALID"); };
const limit = (): never => { throw new PowerPointReadError("PPTX_LIMIT"); };

// Only XML inside the checked archive. No DTD, external resolver, macros or embedded documents.
function reader(entries: Archive) {
  let nodes = 0;
  let bytes = 0;
  return (path: string, root: string) => {
    const data = entries[path] ?? invalid();
    bytes += data.length;
    if (data.length > 4_000_000 || bytes > 12_000_000) limit();
    const parser = new SaxesParser({ xmlns: true });
    const stack: Part[] = [{ name: "", children: [], attr: {}, text: "" }];
    parser.on("doctype", invalid);
    parser.on("opentag", tag => {
      if (++nodes > 200_000 || stack.length > 64) limit();
      const attr: Record<string, string> = Object.create(null);
      for (const a of Object.values(tag.attributes)) {
        if (a.value.length > 65_536) limit();
        if (!a.prefix) attr[a.name] = a.value;
        else if (a.uri.endsWith("/relationships")) attr["r:" + a.local] = a.value;
      }
      const part: Part = { name: tag.local, children: [], attr, text: "" };
      stack.at(-1)!.children.push(part);
      stack.push(part);
    });
    const append = (value: string) => {
      const current = stack.at(-1)!;
      if (current.name === "t") current.text += value;
    };
    parser.on("text", append);
    parser.on("cdata", append);
    parser.on("closetag", () => { stack.pop(); });
    parser.write(new TextDecoder("utf8", { fatal: true }).decode(data)).close();
    const part = stack[0].children[0];
    return part?.name === root ? part : invalid();
  };
}

function relationships(read: ReturnType<typeof reader>, path: string, kind: "slide" | "image") {
  const links = new Map<string, string>();
  const dir = posix.dirname(path);
  const rels = read(dir + "/_rels/" + posix.basename(path) + ".rels", "Relationships");
  for (const { attr } of rels.children) {
    if (!attr.Type?.endsWith("/" + kind) || !attr.Id || !attr.Target ||
        (attr.TargetMode && attr.TargetMode !== "Internal")) continue;
    const target = posix.join(attr.Target.startsWith("/") ? "" : dir, attr.Target).replace(/^\//, "");
    if (links.has(attr.Id)) invalid();
    if (kind === "slide" ? /^ppt\/slides\/[^/]+\.xml$/.test(target) : /^ppt\/media\/[^/]+$/.test(target))
      links.set(attr.Id, target);
  }
  return links;
}

const child = (part: Part | undefined, name: string) => part?.children.find(node => node.name === name);

function words(node: Part): string {
  if (node.name === "t") return node.text;
  if (node.name === "br") return "\n";
  const values = node.children.map(words);
  if (node.name === "tr") {
    const cells = values.map(cell => cell.trim());
    return cells.some(Boolean) ? cells.join(" | ") + "\n" : "";
  }
  return values.join("") + (node.name === "p" ? "\n" : "");
}

type Picture = { id: string; crop?: Record<string, string>; position: string };

// Coordinates relate labels and simple vector annotations to the embedded plan.
// They are evidence for the model, not dimensions or a reconstruction of the drawing.
function slideContent(slide: Part, size: Part | undefined) {
  const lines: string[] = [];
  const pictures: Picture[] = [];
  const layout: string[] = [];
  let incomplete = false;
  function collect(node: Part, grouped: boolean) {
    const properties = node.children.find(item => item.name.startsWith("nv"));
    const hidden = child(properties, "cNvPr")?.attr.hidden;
    if (hidden === "1" || hidden === "true") { incomplete = true; return; }
    if (node.name === "grpSp") {
      incomplete = true;
      for (const item of node.children) collect(item, true);
      return;
    }
    const props = child(node, "spPr");
    const transform = child(props, "xfrm") ?? child(node, "xfrm");
    const offset = child(transform, "off")?.attr;
    const extent = child(transform, "ext")?.attr;
    const box = [Number(offset?.x), Number(offset?.y), Number(extent?.cx), Number(extent?.cy)]
      .map((v, i) => Math.round(100 * v / Number(size?.attr[i % 2 ? "cy" : "cx"])));
    const position = !grouped && box.every(n => Number.isFinite(n) && Math.abs(n) <= 200) ? "[" + box.join(",") + "]" : "";
    const text = words(node).trim();
    if (text) lines.push(text);
    const fill = child(node, "blipFill") ?? child(props, "blipFill");
    const blip = child(fill, "blip");
    if (blip?.attr["r:embed"]) {
      pictures.push({ id: blip.attr["r:embed"], crop: child(fill, "srcRect")?.attr, position });
    } else if (blip || node.name === "pic") incomplete = true;
    const geometry = child(props, "prstGeom")?.attr.prst;
    const color = child(child(props, "solidFill"), "srgbClr")?.attr.val;
    if (position && (text || geometry) && layout.length < 60) {
      layout.push([position, geometry?.slice(0, 40), color?.slice(0, 6), text.slice(0, 80)].filter(Boolean).join(" "));
    }
    if ((!text && geometry && !blip) || child(props, "custGeom") || (node.name === "graphicFrame" && !text)) incomplete = true;
  }
  const body = child(slide, "cSld");
  const background = child(child(body, "bg"), "bgPr");
  if (background) collect(background, false);
  for (const node of child(body, "spTree")?.children ?? []) collect(node, false);
  return { text: lines.join("\n"), pictures, layout, incomplete };
}

// Re-encode just the visible raster, discarding metadata and cropped margins.
// Never give an XML/vector file from the archive to a native renderer.
async function image(bytes: Uint8Array, crop: Picture["crop"]): Promise<OpenAiDecisionImage | null> {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!(data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
    (data[0] === 255 && data[1] === 216 && data[2] === 255) ||
    (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP"))) return null;
  try {
    const { default: sharp } = await import("sharp");
    const source = sharp(data, { limitInputPixels: 24_000_000, failOn: "error" });
    const { width, height, format } = await source.metadata();
    if (!["png", "jpeg", "webp"].includes(format)) return null;
    const margin = (key: string, span: number) => Math.max(0, Math.round(Number(crop?.[key] ?? 0) * span / 100000));
    const left = margin("l", width);
    const top = margin("t", height);
    const jpeg = await source.extract({ left, top, width: width - left - margin("r", width), height: height - top - margin("b", height) })
      .resize(1600, 1600, { fit: "inside", withoutEnlargement: true }).flatten({ background: "white" })
      .jpeg({ quality: 85 }).toBuffer();
    if (jpeg.length <= 1_500_000) return { mimeType: "image/jpeg", data: jpeg.toString("base64"), detail: "high" };
  } catch { /* A missing visual does not invalidate the slide's text. */ }
  return null;
}

async function extract(entries: Archive, visuals: boolean) {
  const read = reader(entries);
  const deck = read("ppt/presentation.xml", "presentation");
  const ids = child(deck, "sldIdLst")?.children.filter(node => node.name === "sldId") ?? [];
  if (!ids.length) invalid();
  const links = relationships(read, "ppt/presentation.xml", "slide");
  const presentation: Presentation = { count: ids.length, slides: [] };
  const images: OpenAiDecisionImage[] = [];
  const labels: string[] = [];
  const layouts: string[] = [];
  const seen = new Set<string>();
  let remaining = 12000;
  let attempts = 0;
  let partial = ids.length > 80;
  let omitted = false;
  let hasImages = false;
  for (const [i, id] of ids.slice(0, 80).entries()) {
    const number = i + 1;
    const path = links.get(id.attr["r:id"]) ?? invalid();
    if (seen.has(path)) invalid();
    seen.add(path);
    const slide = read(path, "sld");
    if (["0", "false"].includes(slide.attr.show)) { partial = true; continue; }
    const content = slideContent(slide, child(deck, "sldSz"));
    omitted ||= content.incomplete;
    const text = content.text.slice(0, remaining).toWellFormed();
    remaining -= text.length;
    partial ||= text.length < content.text.length;
    const before = images.length;
    if (content.pictures.length) {
      hasImages = true;
      if (visuals && images.length < 6 && attempts < 12 && entries["ppt/slides/_rels/" + posix.basename(path) + ".rels"]) {
        const media = relationships(read, path, "image");
        for (const picture of content.pictures) {
          if (images.length >= 6 || ++attempts > 12) break;
          const source = media.get(picture.id);
          const file = source && entries[source] && await image(entries[source], picture.crop);
          if (!file) continue;
          images.push(file);
          labels.push(`Image ${images.length} = diapositive ${number} ${picture.position}`);
        }
      }
      omitted ||= images.length - before < content.pictures.length;
    }
    if (!text && images.length === before) partial = true;
    if (text || images.length > before) {
      presentation.slides.push({ number, text, observations: [] });
      if (visuals && text.length === content.text.length && content.layout.length) layouts.push(`Diapositive ${number} : ${content.layout.join(" / ")}`);
    }
  }
  if (!presentation.slides.length) throw new PowerPointReadError(hasImages && !visuals ? "PPTX_IMAGES_ONLY" : "PPTX_EMPTY");
  const issues: string[] = [];
  if (partial) issues.push("Lecture partielle du PPTX (80 diapositives et 12 000 caractères maximum, diapositives masquées exclues).");
  if (omitted || images.length) issues.push(!visuals ? "Lecture du texte et des tableaux uniquement. Les visuels ne sont pas analysés."
    : "Visuels partiels (6 images maximum). Vérifiez les annotations dans le fichier original.");
  const text = [...labels, ...presentation.slides.map(s => `Diapositive ${s.number}\n${s.text}`),
    ...(layouts.length ? ["Positions indicatives [x,y,largeur,hauteur] en % depuis le haut gauche, sans échelle.", layouts.join("\n").slice(0, 4000)] : [])].join("\n");
  return { presentation, images, text, issues };
}

export async function readPowerPoint(bytes: ArrayBuffer, visuals: boolean) {
  const data = Buffer.from(bytes);
  if (data.byteLength > 50 * 1024 ** 2) limit();
  if (data.subarray(0, 8).equals(Buffer.from("d0cf11e0a1b11ae1", "hex"))) throw new PowerPointReadError("PPTX_PROTECTED");
  try {
    return await extract(readXlsxArchiveWithinBudget(data), visuals);
  } catch (error) {
    if (error instanceof PowerPointReadError) throw error;
    if (error instanceof Error && /chiffr/.test(error.message)) throw new PowerPointReadError("PPTX_PROTECTED");
    if (error instanceof Error && /budget|depasse|decompression|ratio/.test(error.message)) limit();
    return invalid();
  }
}
