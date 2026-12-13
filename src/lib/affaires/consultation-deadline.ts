import { deadlineFromInput } from "./submission-deadline";

export type ConsultationDeadline = { value: string; page: number };

const months = ["janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre", "decembre"];
const weekdays = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const label = /\bdate (?:et heure )?limite (?:de |pour la )(?:remise|reception|depot) (?:des offres|de l'offre)\b|\b(?:remise|reception|depot) (?:des offres|de l'offre) (?:au plus tard|avant le)\b/g;
const date = /^(?:le )?(?:(dimanche|lundi|mardi|mercredi|jeudi|vendredi|samedi) )?(\d{1,2})(?: (\w+) |\/(\d{1,2})\/)(20\d{2})\b/;
const time = /^(?:a |avant )?(\d{1,2})\s*(?::\s*(\d{2})|h(?:eures?)?(?:\s*(\d{2}))?)(?!\w|\s*[:\d])/;

function parseDeadline(line: string): string | null {
  const day = date.exec(line.replace(/^[\s:–—-]*(?:est )?(?:fixee au |fixee le )?/, ""));
  if (!day) return null;
  const clock = time.exec(day.input.slice(day[0].length).replace(/^[\s,]+/, ""));
  if (!clock) return null;
  const after = clock.input.slice(clock[0].length).replace(/^[\s,(]+/, "")
    .replace(/^heure de paris\b[\s),]*/, "");
  if (/^(?:heure |utc|gmt|cet|cest|ou |au lieu |soit |[+-]\d|\/|pour le lot )/.test(after)) return null;
  const month = day[4] ? Number(day[4]) : months.indexOf(day[3]) + 1;
  const calendar = [day[5], String(month).padStart(2, "0"), day[2].padStart(2, "0")].join("-");
  if (day[1] && weekdays[new Date(calendar + "T12:00:00Z").getUTCDay()] !== day[1]) return null;
  const value = calendar + "T" + clock[1].padStart(2, "0") + ":" + (clock[2] ?? clock[3] ?? "00");
  return deadlineFromInput(value) ? value : null;
}

/** Only a labelled, unambiguous wall time. Never infer an hour, a year or a deadline from a questions date. */
export function consultationDeadline(pages: readonly string[]): ConsultationDeadline | null {
  let result: ConsultationDeadline | null = null;
  for (const [index, text] of pages.entries()) {
    const page = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ");
    if (/\b(?:reportee? au|report de la date|prolongee? jusqu|annule et remplace|ancienne date limite)\b/.test(page)) return null;
    for (const match of page.matchAll(label)) {
      const end = match.index + match[0].length;
      const value = parseDeadline(page.slice(end, end + 160));
      if (!value || (result && value !== result.value)) return null;
      result ??= { value, page: index + 1 };
    }
  }
  return result;
}
