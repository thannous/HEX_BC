import { expect, it } from "vitest";
import { resolveBriefContext } from "./brief-context";

const row = {
  project_object: "Bâtiment entier",
  summary: "Ancien inventaire, autres lots",
  received_pieces: ["Plans · Local", "CCTP · Atelier"],
  lots: ["Ventilation (VMC).", "VMC", "Sols"],
  scope: ["Niveau 1"],
  generation_metadata: {
    study_object: "Atelier",
    scope_instruction: { mode: "areas", text: "Ventilation de l’atelier uniquement" },
    ai: { receipt: "fictif" },
  },
};

it("computes the summary from the reviewed scope without leaking generation metadata or stale proposals", () => {
  const resolved = resolveBriefContext(row);
  expect(resolved.summary).toBe("Consigne prioritaire · Ventilation de l’atelier uniquement\n2 pièces reçues\nLots concernés · Ventilation (VMC), Sols");
  expect(resolved.project_object).toBe("Atelier");
  expect(resolved.lots).toEqual(["Ventilation (VMC)", "Sols"]);
  expect(resolved.scope).toEqual(["Niveau 1"]);
  expect(resolved).not.toHaveProperty("generation_metadata");
  expect(row.lots).toHaveLength(3);
});

it("retains a historical team note after the human instruction, and falls back to the object for empty inventories", () => {
  const note = resolveBriefContext({
    ...row, summary: "Accès par la cour", generation_metadata: { ...row.generation_metadata, member_edits: { summary: true } },
  });
  expect(note.summary.split("\n").slice(0, 2)).toEqual([
    "Consigne prioritaire · Ventilation de l’atelier uniquement", "Précision de l’équipe · Accès par la cour",
  ]);
  const empty = resolveBriefContext({ project_object: "Rénovation", lots: [], summary: "Obsolète" });
  expect(empty.summary).toBe("Rénovation");
  expect(empty.project_object).toBe("Rénovation");
});
