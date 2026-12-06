import type { AffaireRegisterSummary } from "@/lib/affaires/register";

/** The section's facts, under its heading: the open points, and those waiting for the client. */
export function RegisterSummaryCards({ summary }: Readonly<{ summary: AffaireRegisterSummary }>) {
  return (
    <p data-testid="register-open-count">
      {summary.openQuestionsCount} point{summary.openQuestionsCount !== 1 ? "s" : ""} ouvert{summary.openQuestionsCount !== 1 ? "s" : ""}
      {summary.clarifyWithClientCount > 0 ? (
        <span> · {summary.clarifyWithClientCount} en attente client</span>
      ) : null}
    </p>
  );
}
