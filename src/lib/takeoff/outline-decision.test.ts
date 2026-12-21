import { describe, expect, it } from "vitest";

import { buildEstimateOutline, inferredSectionKey, type OutlineObservation, type OutlinePoste } from "./estimate-outline";
import { outlinePrompt } from "./estimate-outline-context";
import { annotateDialogue, dialogueSnapshot, publishedZone } from "./estimate-outline-dialogue";
import { applyOutlineDraft, draftSchema, editOutline, outlineCommand, type OutlineDraft } from "./estimate-outline-draft";
import { suggestDecision, type OutlineDecision } from "./outline-decision";

const job = "68cc2917-b394-4881-9579-cbda7c140258";
const token = () => "a".repeat(24);
const category = "Appareils sanitaires";
const titles = new Map([["plan", "RDC.pdf"], ["autre", "R+1.pdf"]]);
const empty: OutlineDraft = { moves: [], sections: [] };
const measure: OutlineObservation = {
  id: "1", jobId: job, label: "Lavabo avec mitigeur – LV-A1", fileId: "plan", name: "RDC.pdf",
  page: 1, unit: "u", itemId: null, quantity: 1, stage: "published", note: null, category,
};
const question: OutlineObservation = {
  ...measure, id: "q", questionOnly: true, label: "Lavabo avec mitigeur existant – LV-A2", zone: "Vestiaires",
  question: "Faut-il le conserver ?", quantity: null, unit: null, suggestion: inferredSectionKey(category, "u"),
};
const text = "Remplacer le lavabo existant LV-A2 des vestiaires du RDC par un lavabo neuf avec mitigeur.";
const late = { ...measure, id: "2", label: "Lavabo neuf LV-A2", zone: question.zone };

function project(draft: OutlineDraft, rows = [measure], questions = [question], postes: OutlinePoste[] = []) {
  const snapshot = dialogueSnapshot(job, questions, []);
  const result = applyOutlineDraft(buildEstimateOutline({ observations: rows, postes, estimate: [] }), draft);
  result.count = annotateDialogue(result.sections, draft, snapshot ? [snapshot] : [], titles);
  return result;
}

function reply(decision?: OutlineDecision, q = question, message = text, postes: OutlinePoste[] = []) {
  const { sections } = project(empty, postes.length ? [] : [measure], [q], postes);
  const branch = sections[0].children[0];
  const pending = branch.dialogue!.questions[0];
  return draftSchema.parse(editOutline(sections, empty,
    { kind: "answer", key: branch.key, question: pending.key, text: message, decision }, token));
}

describe("Effet de l’arbitrage sur la structure provisoire", () => {
  it("retrouve une décision antérieure après clôture, sans mesure, doublon ni réécriture", () => {
    const draft = reply();
    delete draft.answers![0].decision;
    delete draft.answers![0].match;
    const before = structuredClone(draft);
    const { sections, count } = project(draft, [measure], []);
    const branch = sections[0].children[0];
    expect(count).toBe(2);
    expect(branch.count).toBe(2);
    expect(branch.lines[0].origins[0].quantity).toBe(1);
    expect(branch.lines[1]).toMatchObject({ title: "Remplacement · Lavabo avec mitigeur – LV-A2", unit: null, origins: [] });
    expect(branch.dialogue).toMatchObject({ pending: 0, questions: [{ source: "RDC.pdf", zone: "Vestiaires",
      answer: { text, lineKey: branch.lines[1].key, decision: "replace", delivered: false } }] });
    expect(annotateDialogue(sections, draft, [], titles)).toBe(2);
    expect(draft).toEqual(before);
    expect(() => editOutline(sections, draft, { kind: "answer", key: branch.key, question: draft.answers![0].key, text }, token)).toThrow();
  });

  it("respecte la décision choisie et ne reçoit ni montant ni quantité du formulaire", () => {
    expect(project(reply("note")).count).toBe(1);
    expect(project(reply("include", question, "Oui.")).count).toBe(2);
    expect(suggestDecision("On remplace le lavabo par un neuf avec mitigeur.")).toBe("replace");
    expect(suggestDecision("Prévoir le remplacement du lavabo.")).toBe("replace");
    expect(suggestDecision("Ajouter cet ouvrage.")).toBe("include");
    for (const note of ["Ne pas remplacer", "Conserver", "Remplacer si besoin", "Remplacer ?", "Prévoir une vérification", "Hors lot"]) {
      expect(suggestDecision(note)).toBe("note");
    }
    const command = { kind: "answer", key: token(), question: token(), text, decision: "replace" };
    expect(outlineCommand.safeParse(command).success).toBe(true);
    for (const extra of [{ quantity: 1 }, { price: 42 }, { work: "Intrus" }, { decision: "approved" }]) {
      expect(outlineCommand.safeParse({ ...command, ...extra }).success).toBe(false);
    }
  });

  it("conserve l’arbitrage dans la rubrique choisie après déplacement, renommage et arrivée d’une mesure", () => {
    let draft = reply("replace");
    const parent = project(draft).sections[0].key;
    const target = "b".repeat(24);
    const edit = (command: Parameters<typeof editOutline>[2]) => {
      draft = editOutline(project(draft).sections, draft, command, () => target);
    };
    edit({ kind: "create", title: "À changer", parent });
    edit({ kind: "assign", key: project(draft).sections[0].children[0].lines[1].key, parent: target });
    edit({ kind: "rename", key: target, title: "Remplacements" });
    edit({ kind: "instruction", key: target, text: "Vérifier le mitigeur" });
    const answerLine = outlinePrompt(draft, 4, false).split("\n").find(line => line.includes('"arbitrage"'));
    expect(JSON.parse(answerLine!)).toMatchObject({ id: target, rubrique: "Appareils sanitaires › Remplacements", arbitrage: text });
    expect(outlinePrompt({ ...draft, answers: [] }, 4, false)).not.toContain("LV-A2");
    const result = project(draft, [measure, late], []);
    expect(result.count).toBe(2);
    const [original, moved] = result.sections[0].children;
    expect(original.lines).toHaveLength(1);
    expect(moved.lines).toMatchObject([{ manual: true, recheck: true, title: late.label, origins: [{ quantity: 1 }] }]);
    expect(moved.dialogue?.questions[0].answer?.lineKey).toBe(moved.lines[0].key);
    expect(project(draft).sections[0].children[1].lines[0].origins).toHaveLength(0);
  });

  it("ne reporte pas le remplacement sur un autre fichier, une autre page ou une autre zone", () => {
    for (const other of [{ fileId: "autre" }, { page: 2 }, { zone: "Est" }]) {
      const result = project(reply(), [measure, { ...late, ...other }]);
      expect(result.count).toBe(3);
      expect(result.sections[0].children[0].lines[2].origins).toEqual([]);
    }
    const generic = { ...question, label: "Lavabo existant" };
    const draft = reply("replace", generic);
    const result = project(draft, [measure, { ...late, label: "Lavabo neuf" }], [generic]);
    expect(result.sections[0].children[0].dialogue?.questions[0].answer).toMatchObject({ conflict: true });
    const several = project(reply(), [measure, late, { ...late, id: "3", label: "Autre lavabo LV-A2" }]);
    expect(several.count).toBe(3);
    expect(several.sections[0].children[0].dialogue?.questions[0].answer?.conflict).toBe(true);
  });

  it("retrouve la zone du relevé publié et refuse les rapprochements incertains après consolidation", () => {
    const draft = reply();
    const published = { ...late, zone: undefined };
    const east = { ...late, zone: "Est" };
    const message = dialogueSnapshot(job, [east, question], []);
    expect(publishedZone(published, message)).toBe("Est");
    expect(publishedZone({ ...published, fileId: "autre" }, message)).toBeUndefined();
    expect(project(draft, [{ ...published, zone: publishedZone(published, message) }]).count).toBe(2);
    const ambiguous = publishedZone(published, dialogueSnapshot(job, [question, east, late], []));
    expect(ambiguous).toBeNull();
    const unlocated = { ...question, zone: undefined };
    const combined = project(reply("replace", unlocated), [{ ...published, zone: ambiguous }], [unlocated]);
    const unresolved = combined.sections[0].children[0].dialogue?.questions[0].answer;
    expect(unresolved?.conflict).toBe(true);
    expect(unresolved?.lineKey).toBeUndefined();
    expect(publishedZone(published, dialogueSnapshot(job, [{ ...late, questionOnly: true }], ["x"]))).toBeUndefined();
    const result = project(draft, [published]);
    const decision = result.sections[0].children[0].dialogue?.questions[0].answer;
    expect(decision?.conflict).toBe(true);
    expect(decision?.lineKey).toBeUndefined();
  });

  it("évite de compter deux fois le même repère pour deux questions distinctes", () => {
    const draft = reply();
    const another = { ...question, question: "Avec robinet ?" };
    const { sections } = project(draft, [measure], [question, another]);
    const branch = sections[0].children[0];
    const updated = editOutline(sections, draft, { kind: "answer", key: branch.key,
      question: branch.dialogue!.questions.find(q => !q.answer)!.key, text, decision: "include" }, token);
    const result = project(updated, [measure], [question, another]);
    expect(result.count).toBe(2);
    expect(new Set(result.sections[0].children[0].dialogue?.questions.map(q => q.answer?.lineKey)).size).toBe(1);
  });

  it("rattache une réponse au seul poste scellé concerné après consolidation multipage", () => {
    const postes: OutlinePoste[] = ["a", "b"].map(id => ({ id, label: "Lavabo", expectedUnit: "u", sections: [] }));
    const q = { ...question, itemId: "b", label: "Lavabo", page: 2 };
    const draft = reply("replace", q, text, postes);
    const result = project(draft, [{ ...late, itemId: "b", page: null }, { ...measure, itemId: "a", page: 2 }], [], postes);
    const branch = result.sections[0].children[0];
    expect(result.count).toBe(2);
    expect(branch.dialogue?.questions[0].answer?.lineKey).toBe(branch.lines[1].key);
  });
});
