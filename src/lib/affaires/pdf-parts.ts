import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { affaireIntakeDocumentKindSchema, type AffaireIntakeDocumentKind } from "./intake";

const lineageSchema = z.strictObject({
  source: z.uuid(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  count: z.int().min(2).max(1000),
  pages: z.array(z.int().positive()).min(1).max(1000),
  category: affaireIntakeDocumentKindSchema,
});
type Lineage = z.infer<typeof lineageSchema>;
const prefix = "MergeOneSplit/1 ";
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
  const original = await PDFDocument.load(bytes);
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
    const doc = await PDFDocument.create({ updateMetadata: false }),
      manifest: Lineage = { source, sha256, count: categories.length, ...group };
    lineageSchema.parse(manifest);
    for (const page of await doc.copyPages(
      original,
      group.pages.map((p) => p - 1),
    ))
      doc.addPage(page);
    doc.setKeywords([prefix + encodeURIComponent(JSON.stringify(manifest))]);
    parts.push({ ...group, bytes: await doc.save() });
  }
  return parts;
}

export async function reassembleDossierPdf(parts: Uint8Array[]) {
  const docs = await Promise.all(parts.map((b) => PDFDocument.load(b))),
    manifests = docs.map(lineage);
  const first = manifests[0];
  if (
    !first ||
    manifests.some((m) => m.sha256 !== first.sha256 || m.source !== first.source || m.count !== first.count)
  )
    throw new Error("Les pièces doivent provenir du même original.");
  const pages = new Map<number, { doc: PDFDocument; index: number }>();
  for (const [i, m] of manifests.entries()) {
    if (m.pages.length !== docs[i].getPageCount())
      throw new Error("Une pièce a changé depuis la séparation.");
    m.pages.forEach((number, index) => {
      if (number > first.count || pages.has(number))
        throw new Error("Page dupliquée ou hors du document d’origine.");
      pages.set(number, { doc: docs[i], index });
    });
  }
  if (pages.size !== first.count) throw new Error("Il manque des pages pour reconstituer le document.");
  const assembled = await PDFDocument.create();
  for (let n = 1; n <= first.count; n++) {
    const { doc, index } = pages.get(n)!;
    assembled.addPage((await assembled.copyPages(doc, [index]))[0]);
  }
  return assembled.save();
}
