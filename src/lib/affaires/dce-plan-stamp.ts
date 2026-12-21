// The same test applies to new candidates and to automatic titles saved by older readers.
// Only discard a complete contact line. A plan title may itself include a URL or phone number.
const contactLabel = /(?:^|\s)(?:web(?:site)?|site(?: web| internet)?|internet|url|(?:e-?)?mail|courriel|contact|t[eé]l(?:[eé]phone)?|phone|mobile|portable|fax)\.?[\s:=]+/i;
const address = /^(?:https?:\/\/\S+|www\.\S+|[^@\s]+\s*@\s*[^@\s]+\.[a-z]{2,})$/i;
const domain = /^(?:[a-z0-9-]+\.)+([a-z]{2,})(?:[/?#]\S*)?$/i;
const phone = /^\+?(?:[().\s-]*\d){8,16}$/;

export function isContactLine(title: string) {
  return title.split(/[|;·•]|\s[-–—/]\s/).every(part =>
    part.trim().split(contactLabel).every((value, index) => {
      if (!value || address.test(value) || phone.test(value)) return true;
      // Bare domains can look like technical references (N01.CVC, RDC.EU for eaux usées).
      const suffix = domain.exec(value)?.[1];
      return suffix && (index > 0 || /^(?:org|com|net|info)$/i.test(suffix) || /^(?:fr|be|ch|eu|uk|de|io)$/.test(suffix));
    }));
}

// Read only the bounded text already extracted for a DCE heading. Keep the
// complete reference intact: the final sheet number is not an identity.
const drawingCode = /\b([A-Z0-9]{2,10}-[A-Z0-9]{2,12})-([A-Z0-9]{1,10})-([A-Z0-9]{1,6})-([A-Z0-9]{2,10})-(DR|LA|SD|PL|DWG)-([A-Z]{1,4})-(\d{3,7})(?![A-Z0-9])/gi;

export function drawingReference(text: string) {
  const matches = Array.from(text.toUpperCase().matchAll(drawingCode));
  if (!matches.length || new Set(matches.map(m => m[0])).size !== 1) return;
  const [number, project, building, level, issuer, type, discipline, sheet] = matches[0];
  return { number, project, building, level, issuer, type, discipline, sheet };
}

function isoDate(raw: string) {
  const parts = raw.split(/[./-]/);
  if (parts[0].length !== 4) parts.reverse();
  const [year, month, day] = parts.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year >= 1900 && year < 2200 && date.getUTCMonth() === month - 1 && date.getUTCDate() === day)
    return date.toISOString().slice(0, 10);
}

function unique(values: string[]) {
  const set = new Set(values);
  return set.size === 1 ? values[0] : undefined;
}

// A general title-block date may remain unchanged for several issues.
// Prefer the line for the current index, never just the last date on the page.
export function readIssue(corner: string, text: string, labelled?: string | null) {
  const tokens = [...corner.matchAll(/(?:^|\s)([PC]\d{2,3})(?=\s|$)/gi)].map(m => m[1].toUpperCase());
  const revision = labelled?.toUpperCase() || unique(tokens);
  const phase = unique([...corner.matchAll(/\b(?:WS\d(?:\.\d)?|RIBA\s*\d|DCE|PRO|APS|APD|EXE|DOE)\b/gi)]
    .map(m => m[0].toUpperCase().replace(/\s/g, "")));
  if (!revision) return { phase };
  const header = /(?:^|\n)\s*(?:R[EÉ]V(?:ISION)?|IND(?:ICE)?)\.?\s+DATE\b/i.exec(text);
  const schedule = header ? text.slice(header.index, header.index + 2000) : "";
  const lines = [...schedule.matchAll(/^[ \t]*([A-Z]\d{0,3}|\d{1,3})\s+(\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{2}-\d{2})\b/gim)]
    .filter(m => m[1].toUpperCase() === revision).map(m => m[2]);
  const dates = lines.length ? lines : [...corner.matchAll(/\bDate\s*[:=]\s*(\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{2}-\d{2})\b/gi)].map(m => m[1]);
  const raw = unique(dates);
  return { revision, phase, issueDate: raw && isoDate(raw), datedIndex: !!lines.length && !!raw };
}
