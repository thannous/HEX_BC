import { describe, expect, it } from "vitest";
import { auditSummary, summarizeItemAudit } from "./item-audit";
import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading } from "./item-table.test-fixtures";

describe("audit des postes du métré", () => {
  it("distingue mesure sans page, alternative, absence de mesure et contribution sur un PDF sans vecteurs", () => {
    const noPage = fixtureAnswer("measured", 4);
    noPage.observations[0].page = null;
    const candidate = fixtureAnswer("uncertain", null);
    const lines = fixtureItemTable({
      items: [fixturePoste(1, "Deux plans"), fixturePoste(2, "Scan"), fixturePoste(3, "À vérifier"), fixturePoste(4, "En cours")],
      readings: [
        fixtureReading(1, "plan-rdc", fixtureAnswer("measured", 5)), fixtureReading(1, "plan-r1", noPage),
        fixtureReading(2, "plan-r1", fixtureAnswer("measured", 2)), fixtureReading(3, "plan-r1", candidate),
        fixtureReading(4, "plan-r1", "running"),
      ],
    }).page.lines;
    expect(auditSummary.parse(summarizeItemAudit(lines))).toMatchObject({
      total: 4, preuvesIncompletes: 1, exemplePreuveIncomplete: "Deux plans", sansMesure: 2,
      incertains: 1, exempleIncertain: "À vérifier", lecturesIncompletes: 1, ecarts: 0, plusGrandEcartEnAttente: null,
    });
  });

  it("écarte du classement les unités incompatibles et distingue mesure sans total et preuve incomplète", () => {
    const measured = fixtureAnswer("measured", 12, { anomalies: ["missing_evidence", "unit_mismatch"] });
    const candidate = fixtureAnswer("uncertain", null, { uncertainty: { partial: true, reasons: [] } });
    const lines = fixtureItemTable({
      items: [fixturePoste(1, "Ensemble", { expectedUnit: "ens", referenceQuantity: 1 }), fixturePoste(2, "Surface")],
      readings: [fixtureReading(1, "plan-rdc", measured), fixtureReading(2, "plan-rdc", candidate)],
    }).page.lines;
    expect(summarizeItemAudit(lines)).toMatchObject({
      ecarts: 1, ecartsSansPourcentage: 1, plusGrandEcartEnAttente: null, conflitsUnites: 1, preuvesIncompletes: 1,
      sansMesure: 1, lecturesIncompletes: 1, exempleAnomalie: "Ensemble", exempleConflitUnites: "Ensemble",
    });
    expect(summarizeItemAudit([{ ...lines[0], observed: null }]).sansMesure).toBe(0);
  });

  it("garde le signe du maximum en attente et compte chaque poste une seule fois par indicateur", () => {
    const line = fixtureItemTable({ items: [fixturePoste(1, "Lavabo")] }).page.lines[0];
    const pending = { ...line, decision: "pending" as const, reasons: ["anomaly:x", "anomaly:y", "unit_conflict"] };
    const gap = (percent: number | null) => ({ percent, quantity: 3, requiresReview: true });
    const report = summarizeItemAudit([{ ...pending, gap: gap(-42) }, { ...pending, gap: gap(41) },
      { ...pending, gap: gap(null) }, { ...line, decision: "accepted", gap: gap(70) }]);
    expect(report).toMatchObject({ ecarts: 4, ecartsEnAttente: 3, ecartsSansPourcentage: 1, anomalies: 3,
      conflitsUnites: 3, plusGrandEcartEnAttente: { ecartPct: -42 } });
  });
});
