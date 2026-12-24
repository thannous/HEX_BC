import { expect, it } from "vitest";

import { ESTIMATE_GATING_FLAG_META } from "@/lib/estimates/gating-policy";
import { formatSendBlockerRegisterAction, readFlagExplanation, readRegisterInstruction } from "@/lib/estimates/send-blocker-remedies";

const usual = (key: keyof typeof ESTIMATE_GATING_FLAG_META) => ({ key, description: ESTIMATE_GATING_FLAG_META[key].description });

it("drops the usual sentence only when the label, or the rules listed under it, already says it", () => {
  expect(readFlagExplanation(usual("no_pdf_generated"))).toBeNull();
  expect(readFlagExplanation(usual("rule_violation"))).toBe(ESTIMATE_GATING_FLAG_META.rule_violation.description);
  expect(readFlagExplanation(usual("rule_violation"), true)).toBeNull();
  expect(readFlagExplanation(usual("not_priced_unclassified"), true)).toBe(ESTIMATE_GATING_FLAG_META.not_priced_unclassified.description);
});

it("always shows a sentence the application did not write itself, and an unknown flag's", () => {
  expect(readFlagExplanation({ key: "no_pdf_generated", description: "Consigne de l’entreprise." })).toBe("Consigne de l’entreprise.");
  expect(readFlagExplanation({ key: "rule_violation", description: "Des règles bloquantes n’ont pas pu être vérifiées." }, true))
    .toBe("Des règles bloquantes n’ont pas pu être vérifiées.");
  expect(readFlagExplanation({ key: "autre", description: "À lire." })).toBe("À lire.");
});

it("keeps the register instruction when no link leads there, or when it says more than going there", () => {
  const usualAction = formatSendBlockerRegisterAction({ key: "critical_open_questions" });
  expect(readRegisterInstruction(usualAction, true)).toBeNull();
  expect(readRegisterInstruction(usualAction, false)).toBe("À traiter dans le registre de l’affaire.");
  expect(readRegisterInstruction(formatSendBlockerRegisterAction({ key: "critical_missing_pieces" }), true)).toMatch(/requalifiez-les/);
});
