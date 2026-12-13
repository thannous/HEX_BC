const paris = "Europe/Paris";
const instant = new Intl.DateTimeFormat("sv-SE", {
  timeZone: paris, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
const friendly = new Intl.DateTimeFormat("fr-FR", {
  timeZone: paris, day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit",
});

export function formatSubmissionDeadline(iso?: string | null): string {
  return iso ? friendly.format(new Date(iso)) : "Non fixée";
}

export function deadlineForInput(iso?: string | null): string {
  return iso ? instant.format(new Date(iso)).replace(" ", "T") : "";
}

/** Reject skipped or ambiguous wall times. Browser and server may be outside France. */
export function deadlineFromInput(wallTime: string): string | null | undefined {
  if (!wallTime) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(wallTime)) return undefined;
  const matches = ["+01:00", "+02:00"]
    .map((offset) => Date.parse(wallTime + offset))
    .filter((ms) => Number.isFinite(ms) && deadlineForInput(new Date(ms).toISOString()) === wallTime);
  return matches.length === 1 ? new Date(matches[0]).toISOString() : undefined;
}

export const INVALID_DEADLINE = "Vérifiez la date de remise et choisissez une heure de Paris hors changement d’heure.";
