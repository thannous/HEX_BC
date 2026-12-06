import type { AffaireRegisterSummary } from "@/lib/affaires/register";
import { StateSign } from "@/components/ui/state-sign";
import { UiText } from "@/components/i18n/ui-copy";

import { getRegisterBlockingCount } from "./registerViewModel";

/** What holds the remise back, said as one line of the card: the blocking sign, then the sentence. */
export function RegisterSubmissionBlockers({ summary }: Readonly<{ summary: AffaireRegisterSummary }>) {
  const count = getRegisterBlockingCount(summary);
  if (count === 0) return null;

  return (
    <p className="flex min-h-11 items-center gap-2 border-t border-border-subtle px-6 text-sm font-medium text-foreground">
      <StateSign kind="blocking" />
      <span><UiText value={count > 1 ? "{count} points bloquent la remise" : "{count} point bloque la remise"} values={{ count }} /></span>
    </p>
  );
}
