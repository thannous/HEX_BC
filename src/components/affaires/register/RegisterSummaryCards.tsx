import { buildAffaireRegisterSectionHref, type AffaireRegisterSummary } from "@/lib/affaires/register";
import { plural } from "@/lib/text/plural";

/** The open points, and those waiting for the client: the one count of the section, at the end of its filters. */
export function RegisterOpenCount({ summary }: Readonly<{ summary: AffaireRegisterSummary }>) {
  return (
    <span data-testid="register-open-count">
      {plural(summary.openQuestionsCount, "point ouvert", "points ouverts")}
      {summary.clarifyWithClientCount > 0 ? <> · {summary.clarifyWithClientCount} en attente client</> : null}
    </span>
  );
}

/** What the affaire goes on without, each leading to its decision. */
export function RegisterNonSupplied({ items, projectId }: Readonly<{
  items: NonNullable<AffaireRegisterSummary["nonSupplied"]>;
  projectId: string;
}>) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {items.map(item => (
        <a key={item.id} className="text-sm text-primary underline wrap-anywhere"
          href={buildAffaireRegisterSectionHref({ projectId, focusEntryId: item.id })}>
          Sans {item.label} · Voir la décision
        </a>
      ))}
    </div>
  );
}
