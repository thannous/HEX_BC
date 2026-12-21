import { expect, it } from "vitest";
import { buildEstimateOutline } from "./estimate-outline";
import { annotateDialogue, dialogueSnapshot } from "./estimate-outline-dialogue";
import { outlineQuestions } from "./outline-questions";
import { restoreMeasurement } from "./reading-recovery-server";
import type { TakeoffExchange } from "./types";

const raw: TakeoffExchange = { items: [], warnings: [],
  metadata: { level: "C", prompt_version: "test", file_type: "application/pdf", schema_version: "test" } };
const source = (page: number) => page === 1 ? { name: "RDC.pdf", fileId: "pdf", page: 6 } : undefined;
const input = { jobId: "job", part: 2, pages: 2, rows: [], raw, source };
const q = { work: "Siphon S1", outline_section: null, zone: "Est", question: "À inclure ?", page: 1 };

it("rattache l’arbitrage à la famille mesurée sans compter l’appareil en attente", () => {
  const category = "Plomberie › Appareils";
  const item = { id: "a", fileId: "pdf", name: "RDC.pdf", page: 6, label: "Lavabo", unit: "u", category,
    itemId: null, quantity: 1, note: null, stage: "first" as const };
  const rows = outlineQuestions({ ...input, explicit: [{ ...q, category }], rows: [item] });
  const tree = buildEstimateOutline({ observations: [item, ...rows], postes: [], estimate: [] });
  annotateDialogue(tree.sections, { sections: [], moves: [] }, [dialogueSnapshot("job", rows, [])!], new Map());
  expect(tree.count).toBe(1);
  expect(tree.sections[0].children[0].dialogue?.questions[0].work).toBe("Siphon S1");
});

it("garde les arbitrages distincts par ouvrage et zone sans créer de quantité ou recycler une page de contexte", () => {
  const rows = outlineQuestions({ ...input, explicit: [q, q, { ...q, work: "Vanne V1" }, { ...q, zone: "Ouest" }, { ...q, page: 2 }] });
  expect(rows).toHaveLength(3);
  const dialogue = dialogueSnapshot("job", rows, [])!;
  const tree = buildEstimateOutline({ observations: rows, postes: [], estimate: [] });
  annotateDialogue(tree.sections, { sections: [], moves: [] }, [dialogue], new Map([["pdf", "RDC.pdf"]]));
  expect(tree.count).toBe(0);
  expect(tree.sections[0].dialogue?.pending).toBe(3);
  expect(tree.sections[0].dialogue?.questions[0]).toMatchObject({ work: q.work, source: "RDC.pdf", page: 6 });
});

it("extrait une vraie demande dans un avertissement, une seule fois après contrôle", () => {
  const warnings = ["Page 1 : Siphon S1. Question au chiffreur : Quel lot ? À confirmer.",
    "Page 1 : Autre information", "Page 1 : Question au chiffreur : Texte coupé"].map(message =>
    ({ code: "QUANTITE_A_VERIFIER", severity: "warning" as const, message }));
  const rows = outlineQuestions({ ...input, explicit: [], raw: { ...raw, warnings }, checked: { ...raw, warnings } });
  expect(rows).toMatchObject([{ question: "Quel lot ?", page: 6, quantity: null, label: "Siphon S1" }]);
});

it("ne confirme pas la lecture d’une nouvelle consigne en rechargeant un relevé antérieur", () => {
  const included = new Set(["new"]);
  const received = ["today"];
  const saved = restoreMeasurement({ measurement: { items: [] }, included: ["old"], received: ["yesterday"] }, included, received);
  expect(saved).toEqual({ items: [] });
  expect([...included]).toEqual(["old"]);
  expect(received).toEqual(["yesterday"]);
});
