import type { AffaireIntakeBriefBlockKey } from "./intake";
import { isAffaireRegisterEntryResolved, type BriefRegisterPoint } from "./register";

const normalized = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();

// Bind only a statement about one known inventory gap. A sentence about
// the contents of a CCTP, for instance, still needs its own technical review.
export function gapCode(text: string) {
  const match = /^(dpgf|cctp|bpu (?:et|\/) dqe|plans?) (?:manquant|absent|non détecté|non identifié|non fourni)e?s?\.?$/i
    .exec(normalized(text).replace(/\s*\/\s*/g, " / "));
  if (!match) return null;
  if (match[1].startsWith("bpu")) return "missing_bpu_dqe";
  return match[1].startsWith("plan") ? "missing_plans" : "missing_" + match[1];
}

export function briefRegisterPoint(
  points: readonly BriefRegisterPoint[] | undefined, block: AffaireIntakeBriefBlockKey, text: string
) {
  if (block === "missing_elements") {
    const code = gapCode(text);
    return code ? points?.find(point => point.code === code) : undefined;
  }
  if (block !== "assumptions" && block !== "vigilance_points") return;
  const matches = points?.filter(point => (!point.code || point.code === "brief_vigilance") &&
    normalized(point.text) === normalized(text));
  // A new control with different evidence takes precedence over its earlier decision.
  return matches?.find(p => !p.covered && !isAffaireRegisterEntryResolved(p.status)) ?? matches?.[0];
}
