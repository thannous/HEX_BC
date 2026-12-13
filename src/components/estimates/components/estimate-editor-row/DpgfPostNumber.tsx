/** An imported schedule number belongs to the tender, independently of the supplier reference. */
export function DpgfPostNumber({ sourceMetadata }: { sourceMetadata: unknown }) {
  if (!sourceMetadata || typeof sourceMetadata !== "object" || !("dpgf_number" in sourceMetadata)) return null;
  const number = sourceMetadata.dpgf_number;
  if (typeof number !== "string" || !number.trim()) return null;

  return (
    <span className="max-w-24 shrink-0 truncate font-mono text-xs text-foreground-secondary" title={`Poste DPGF ${number}`}>
      <span className="sr-only">Poste DPGF </span>{number}
    </span>
  );
}
