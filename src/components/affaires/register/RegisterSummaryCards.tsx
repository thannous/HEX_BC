import { CircleCheck } from "lucide-react";
import { getRegisterBlockingCount } from "./registerViewModel";
import { buildAffaireRegisterHubHref, type AffaireRegisterSummary } from "@/lib/affaires/register";

/** The section's facts, under its heading: the open points, and those waiting for the client. */
export function RegisterSummaryCards({ summary, projectId }: Readonly<{ summary: AffaireRegisterSummary; projectId: string }>) {
  return (
    <div className="flex flex-wrap items-center gap-2"><p data-testid="register-open-count">
      {summary.openQuestionsCount} point{summary.openQuestionsCount !== 1 ? "s" : ""} ouvert{summary.openQuestionsCount !== 1 ? "s" : ""}
      {summary.clarifyWithClientCount > 0 ? (
        <span> · {summary.clarifyWithClientCount} en attente client</span>
      ) : null}
    </p>
    {!getRegisterBlockingCount(summary) && <span className="inline-flex items-center gap-1 text-success">
      <CircleCheck size={15} aria-hidden />Aucun blocage du registre pour la remise
    </span>}
    {summary.nonSupplied?.map(item => (
      <a key={item.id} className="text-sm text-primary underline wrap-anywhere"
        href={buildAffaireRegisterHubHref({ projectId, focusEntryId: item.id }) + "#register"}>
        Sans {item.label} · Voir la décision
      </a>
    ))}
    </div>
  );
}
