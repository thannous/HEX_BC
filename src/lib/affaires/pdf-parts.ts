import { PDFDocument, PDFName } from "pdf-lib";
import { copySheetGroup } from "./pdf-part-pages";
import { z } from "zod";
import { affaireIntakeDocumentKindSchema, type AffaireIntakeDocumentKind } from "./intake";

const lineageSchema = z.strictObject({
  source: z.uuid(),
  externalLinks: z.boolean().optional(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  content: z.string().regex(/^[0-9a-f]{64}$/),
  count: z.int().min(2).max(1000),
  pages: z.array(z.int().positive()).min(1).max(1000),
  category: affaireIntakeDocumentKindSchema,
});
type Lineage = z.infer<typeof lineageSchema>;
const prefix = "MergeOneSplit/1 ";
const options = { useObjectStreams: false, updateFieldAppearances: false };
const sha = async (bytes: Uint8Array) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes))), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
async function fingerprint(doc: PDFDocument) {
  doc.setKeywords([""]);
  return sha(await doc.save(options));
}
const lineage = (doc: PDFDocument) => {
  const key = doc.getKeywords() ?? "";
  if (!key.startsWith(prefix)) throw new Error("Cette pièce ne contient pas son ordre de séparation.");
  return lineageSchema.parse(JSON.parse(decodeURIComponent(key.slice(prefix.length))));
};

/** Each original page belongs to exactly one physical part, with its source and ordinal retained in its PDF. */
export async function splitDossierPdf(
  bytes: Uint8Array,
  source: string,
  sha256: string,
  categories: AffaireIntakeDocumentKind[],
) {
  const original = await PDFDocument.load(bytes, { updateMetadata: false });
  if ((await sha(bytes)) !== sha256) throw Error("Le document a changé depuis sa lecture.");
  if (original.getPageCount() !== categories.length || categories.length < 2 || categories.length > 1000)
    throw new Error("La sélection doit couvrir les 2 à 1 000 pages du document.");
  const groups: { category: AffaireIntakeDocumentKind; pages: number[] }[] = [];
  categories.forEach((category, index) => {
    const previous = groups.at(-1);
    if (previous?.category === category) previous.pages.push(index + 1);
    else groups.push({ category, pages: [index + 1] });
  });
  if (groups.length < 2) throw new Error("Choisissez au moins deux parties distinctes.");
  const parts = [];
  for (const group of groups) {
    const doc = await PDFDocument.create({ updateMetadata: false });
    const externalLinks = copySheetGroup(original, doc, group.pages);
    const manifest: Lineage = {
      source,
      sha256,
      content: await fingerprint(doc),
      count: categories.length,
      ...group,
      ...(externalLinks && { externalLinks }),
    };
    lineageSchema.parse(manifest);
    doc.setKeywords([prefix + encodeURIComponent(JSON.stringify(manifest))]);
    parts.push({ ...group, bytes: await doc.save(options) });
  }
  return parts;
}

export async function reassembleDossierPdf(
  parts: Uint8Array[],
  readOriginal?: (documentId: string) => Promise<Uint8Array | null>,
) {
  const docs = await Promise.all(parts.map((b) => PDFDocument.load(b, { updateMetadata: false }))),
    manifests = docs.map(lineage);
  const first = manifests[0];
  if (
    !first ||
    manifests.some((m) => m.sha256 !== first.sha256 || m.source !== first.source || m.count !== first.count)
  )
    throw new Error("Les pièces doivent provenir du même original.");
  const pages = new Map<number, { doc: PDFDocument; index: number }>();
  for (const [i, m] of manifests.entries()) {
    if (m.content !== (await fingerprint(docs[i])) || m.pages.length !== docs[i].getPageCount())
      throw new Error("Une pièce a changé depuis la séparation.");
    m.pages.forEach((number, index) => {
      if (number > first.count || pages.has(number))
        throw new Error("Page dupliquée ou hors du document d’origine.");
      pages.set(number, { doc: docs[i], index });
    });
  }
  if (pages.size !== first.count) throw new Error("Il manque des pages pour reconstituer le document.");
  const original = await readOriginal?.(first.source);
  if (original) {
    if ((await sha(original)) !== first.sha256) throw Error("Le PDF d’origine a changé.");
    return original;
  }
  if (docs.some((d) => d.catalog.has(PDFName.of("OCProperties"))))
    throw Error("Ouvrez le dossier contenant l’original pour reconstituer ses calques.");
  if (manifests.some((m) => m.externalLinks))
    throw Error("Ouvrez le dossier contenant l’original pour restituer les liens entre les pièces.");
  const assembled = await PDFDocument.create();
  for (let n = 1; n <= first.count;) {
    const { doc } = pages.get(n)!;
    const group: number[] = [];
    while (n <= first.count && pages.get(n)!.doc === doc) group.push(pages.get(n++)!.index + 1);
    copySheetGroup(doc, assembled, group);
  }
  return assembled.save();
}
