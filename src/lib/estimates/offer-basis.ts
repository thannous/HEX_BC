// Store the public list inside the version's existing frozen commercial text.
// No client rendering ever reads a live intake, path, URL or draft selection.
export const BASIS_TITLE = "Documents de référence du chiffrage";

export function splitBasis(value: string | null | undefined) {
  const text = value ?? "";
  const original = { references: [] as string[], limits: text };
  if (!text.startsWith(BASIS_TITLE + " (")) return original;
  const lines = text.split(/\r?\n/);
  const match = /^Documents de référence du chiffrage \(([1-9]\d{0,3})\)$/u.exec(lines[0]);
  if (!match) return original;
  const count = Number(match[1]);
  const entries = lines.slice(1, count + 1);
  if (entries.length !== count || entries.some((line) => !/^• \S.* · réf\. [0-9a-f]{12}$/u.test(line)))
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
