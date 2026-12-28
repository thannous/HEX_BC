// The public text is already captured, sealed and copied with the estimate.
// Never look up a live file to render a saved offer.
export const BASIS_TITLE = "Documents de référence du chiffrage";
export const OFFER_TEXT_MAX_LENGTH = 2_000_000;
export const OFFER_LIMITS_MAX_LENGTH = 5000;

export type DocumentReference = { name: string; marker: string; revision: string; date: string };

export function validDocumentDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/u.test(value) &&
    !value.startsWith("0000") &&
    new Date(value).toJSON()?.slice(0, 10) === value
  );
}

// The commercial template uses Helvetica (WinAnsi). Never approve a name
// with glyphs that would silently disappear in the native PDF.
const printable = /^[ -~¡-¬®-ÿ€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]+$/u;

export function referenceProblem({ name, revision, date }: DocumentReference) {
  if (!name.trim() || !printable.test(name))
    return "Le PDF ne peut pas reproduire ce nom à l’identique. Corrigez le nom du fichier source avant de le citer.";
  if (!revision.trim() || revision.length > 64 || revision.includes("·") || !printable.test(revision))
    return "Indiquez un indice imprimable sans point médian.";
  if (!validDocumentDate(date)) return "Renseignez une date documentaire valide.";
}

export function completeReference(entry: DocumentReference) {
  return !referenceProblem(entry);
}

export function referenceLabel({ name, revision, date }: DocumentReference) {
  return name + ", indice " + revision.trim() + " du " + date.split("-").reverse().join("/");
}

export function freezeReference(entry: DocumentReference) {
  if (!completeReference(entry)) throw new Error("Vérifiez le nom, l’indice et la date de chaque pièce cochée.");
  // Le format de stockage et les marqueurs des copies émises restent stables.
  return entry.name + " · Indice " + entry.revision.trim() + " · Date " + entry.date.split("-").reverse().join("/") + " · doc. " + entry.marker;
}

export function readReference(line: string): DocumentReference | undefined {
  const match = /^(.+) · Indice ([^·]{1,64}) · Date (\d\d)\/(\d\d)\/(\d{4}) · doc\. ([0-9a-f]{12})$/u.exec(line);
  if (!match) return;
  const [, name, revision, day, month, year, marker] = match;
  const entry = { name, revision, date: [year, month, day].join("-"), marker };
  return completeReference(entry) ? entry : undefined;
}

// Older offers printed a content marker. Keep their original presentation.
export function displayReference(line: string) {
  const entry = readReference(line);
  return entry ? referenceLabel(entry) : line;
}

export function splitBasis(value: string | null | undefined) {
  const text = value ?? "";
  const original = { references: [] as string[], limits: text };
  if (!text.startsWith(BASIS_TITLE + " (")) return original;
  const lines = text.split(/\r?\n/);
  const match = /^Documents de référence du chiffrage \(([1-9]\d*)\)$/u.exec(lines[0]);
  if (!match) return original;
  const count = Number(match[1]);
  const entries = lines.slice(1, count + 1);
  if (
    entries.length !== count ||
    entries.some(
      (line) =>
        !line.startsWith("• ") || (!/^• \S.* · réf\. [0-9a-f]{12}$/u.test(line) && !readReference(line.slice(2))),
    )
  )
    return original;
  return {
    references: entries.map((line) => line.slice(2)),
    limits: lines
      .slice(count + 1)
      .join("\n")
      .replace(/^\n/, ""),
  };
}

export function withBasis(references: string[], limits: string) {
  if (!references.length) return limits;
  const header = BASIS_TITLE + " (" + references.length + ")";
  return [header, ...references.map((name) => "• " + name), ...(limits ? ["", limits] : [])].join("\n");
}
