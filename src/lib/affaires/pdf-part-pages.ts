import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFObjectCopier,
  PDFPage,
  PDFPageLeaf,
  PDFRef,
  PDFString,
  type PDFObject,
} from "pdf-lib";

const key = PDFName.of;
function namedDestinations(doc: PDFDocument) {
  const values = new Map<string, PDFObject>();
  const legacy = doc.catalog.lookupMaybe(key("Dests"), PDFDict);
  for (const [name, value] of legacy?.entries() ?? []) values.set(name.decodeText(), value);
  const names = doc.catalog.lookupMaybe(key("Names"), PDFDict);
  const root = names?.lookupMaybe(key("Dests"), PDFDict);
  const pending = root ? [root] : [],
    seen = new Set<PDFDict>();
  while (pending.length) {
    const node = pending.pop()!;
    if (seen.has(node)) continue;
    seen.add(node);
    const entries = node.lookupMaybe(key("Names"), PDFArray);
    for (let i = 0; entries && i + 1 < entries.size(); i += 2) {
      const name = entries.lookup(i);
      if (name instanceof PDFString || name instanceof PDFHexString)
        values.set(name.decodeText(), entries.get(i + 1));
    }
    const kids = node.lookupMaybe(key("Kids"), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) {
      const child = kids.lookup(i);
      if (child instanceof PDFDict) pending.push(child);
    }
  }
  return values;
}

/** All references to a retained sheet use the same indirect object, including internal link destinations. */
export function copySheetGroup(source: PDFDocument, target: PDFDocument, pages: number[]) {
  const copier = PDFObjectCopier.for(source.context, target.context);
  const selected = pages.map((n) => source.getPage(n - 1)),
    refs = new Set(selected.map((p) => p.ref));
  const names = namedDestinations(source),
    restore: (() => void)[] = [];
  let externalLinks = false;
  try {
    for (const page of selected) {
      const annots = page.node.Annots();
      for (let i = 0; annots && i < annots.size(); i++) {
        const annotation = annots.lookup(i);
        if (!(annotation instanceof PDFDict) || annotation.get(key("Subtype")) !== key("Link")) continue;
        const action = annotation.lookupMaybe(key("A"), PDFDict);
        const goTo = action?.get(key("S")) === key("GoTo");
        const owner = goTo ? action! : annotation,
          field = key(goTo ? "D" : "Dest"),
          original = owner.get(field);
        if (!original) continue;
        let destination = source.context.lookup(original);
        if (
          destination instanceof PDFName ||
          destination instanceof PDFString ||
          destination instanceof PDFHexString
        )
          destination = source.context.lookup(names.get(destination.decodeText()));
        if (destination instanceof PDFDict) destination = destination.lookup(key("D"));
        const first = destination instanceof PDFArray ? destination.get(0) : null;
        restore.push(() => owner.set(field, original));
        if (first instanceof PDFRef && refs.has(first) && destination) owner.set(field, destination);
        else {
          owner.delete(field);
          externalLinks = true;
        }
      }
    }
    for (const page of selected) {
      const ref = copier.copy(page.ref),
        node = target.context.lookup(ref);
      if (!(node instanceof PDFPageLeaf)) throw Error("Page PDF illisible lors de la copie.");
      target.addPage(PDFPage.of(node, ref, target));
    }
    const layers = source.catalog.get(key("OCProperties"));
    if (layers) target.catalog.set(key("OCProperties"), copier.copy(layers));
  } finally {
    for (const reset of restore.reverse()) reset();
  }
  return externalLinks;
}
