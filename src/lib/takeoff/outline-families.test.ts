import { describe, expect, it } from "vitest";

import { buildEstimateOutline, inferredSectionKey, type OutlineObservation } from "./estimate-outline";
import { annotateDialogue, dialogueSnapshot } from "./estimate-outline-dialogue";
import { applyOutlineDraft, editOutline, flattenSections, type OutlineDraft } from "./estimate-outline-draft";
import { groupOutline } from "./outline-families";

const lot = "08 · Plomberie sanitaire";
const family = "Appareils sanitaires";
const long = "Lot 08 — Plomberie sanitaire — Appareils sanitaires";
const short = "Lot 08 – Appareils sanitaires";
const key = (name: string) => inferredSectionKey(name, "u");
const empty: OutlineDraft = { sections: [], moves: [] };
const row = (category: string, id: string): OutlineObservation => ({
  id, fileId: id, name: id + ".pdf", category, page: 1, unit: "u", label: "Lavabo", quantity: 2,
  stage: "published", note: null, itemId: null,
});
const three = [row(family, "RDC"), row(long, "R1"), row(short, "R2")];
const build = (observations = three) => buildEstimateOutline({ observations, postes: [], estimate: [] });
const token = () => "b".repeat(24);

describe("Familles de la structure automatique", () => {
  it("réunit les chapitres des trois plans en gardant les sources et les arbitrages du brouillon existant", () => {
    const base = build();
    const before = flattenSections(base.sections);
    const draft: OutlineDraft = { ...empty, sections: before, focus: key(long),
      instructions: [{ branch: key(short), text: "Vérifier", prior: [], token: token() }],
      answers: [{ branch: key(long), job: "job", file: "R1", key: token(), question: "Garder ?", page: 1,
        work: "Robinet", source: null, token: token(), text: "Conserver" }] };
    const snapshot = structuredClone(draft);
    const grouped = groupOutline(base, draft, lot);
    const current = applyOutlineDraft(grouped.base, grouped.outline);
    const q = { ...three[2], suggestion: key(short), question: "Mesurer ?", label: "Douche", questionOnly: true };
    const message = dialogueSnapshot("job", [q], [])!;
    annotateDialogue(current.sections, grouped.outline, [message], new Map(), grouped.aliases);
    expect(current.sections).toHaveLength(1);
    expect(current.sections[0].children).toHaveLength(1);
    const counts = current.sections[0].children[0];
    expect(counts.key).toBe(key(family));
    expect(counts.count).toBe(3);
    expect(counts.lines.map(line => line.key)).toEqual(base.sections.map(s => s.children[0].lines[0].key));
    expect(counts.lines.map(line => line.origins.map(o => [o.name, o.quantity]))).toEqual([
      [["RDC.pdf", 2]], [["R1.pdf", 2]], [["R2.pdf", 2]],
    ]);
    expect(counts.lines.every(line => line.overlap)).toBe(true);
    expect(counts.dialogue?.questions).toHaveLength(2);
    expect(counts.dialogue?.instruction?.text).toBe("Vérifier");
    expect(counts.dialogue?.pending).toBe(1);
    expect(grouped.outline.focus).toBe(key(family));
    expect(draft).toEqual(snapshot);
  });

  it("conserve un classement manuel, un renommage et la rubrique ouverte pendant la consolidation", () => {
    const start = groupOutline(build([three[1]]), empty, lot);
    const root = start.base.sections[0];
    const renamed = editOutline([root], empty, { kind: "rename", key: root.key, title: "Sanitaires retenus" }, token);
    const moved = editOutline(applyOutlineDraft(start.base, renamed).sections, renamed,
      { kind: "assign", key: root.children[0].lines[0].key, parent: root.key }, token);
    const grouped = groupOutline(build(), moved, lot);
    const result = applyOutlineDraft(grouped.base, grouped.outline);
    expect(result.sections).toHaveLength(1);
    expect(result.sections[0]).toMatchObject({ title: "Sanitaires retenus", key: root.key, count: 3,
      lines: [{ manual: true, origins: [{ name: "R1.pdf" }] }], children: [{ key: key(family), count: 2 }] });
    expect(grouped.aliases.get(key(long))).toBe(key(family));
  });

  it("ne replie pas une ancienne rubrique sur son propre descendant après un déplacement", () => {
    const base = build([three[0], three[2]]);
    const [target, source] = base.sections;
    const moved = editOutline(base.sections, empty, { kind: "move", key: target.key, parent: source.key }, token);
    const tree = applyOutlineDraft(base, moved);
    const assigned = editOutline(tree.sections, moved, { kind: "assign", key: target.children[0].lines[0].key, parent: source.key }, token);
    const projected = groupOutline(base, assigned, lot);
    const result = applyOutlineDraft(projected.base, projected.outline);
    expect(result.sections[0]).toMatchObject({ key: source.key, count: 2, lines: [{ manual: true }] });
    expect(result.sections[0].children.some(child => child.key === target.key)).toBe(true);
  });

  it("ignore une suggestion de rattachement à un autre lot même sans titre générique", () => {
    const older = build([three[2]]);
    const other = { ...row("Lot 09 – Appareils sanitaires", "autre"), suggestion: key(short) };
    const projected = groupOutline(build([three[2], other]), { ...empty, sections: flattenSections(older.sections) }, lot);
    const result = applyOutlineDraft(projected.base, projected.outline);
    expect(result.sections.map(s => s.count)).toEqual([1, 1]);
    expect(result.sections[1].children[0].lines[0]).toMatchObject({ ambiguous: true, origins: [{ name: "autre.pdf" }] });
    const questions = dialogueSnapshot("job", [{ ...other, question: "Le conserver ?" },
      { ...other, fileId: "absent", question: "Un deuxième lavabo ?" }], [])!;
    annotateDialogue(result.sections, projected.outline, [questions], new Map(), projected.aliases);
    expect(result.sections[0].dialogue?.pending).toBe(0);
    expect(result.sections[1].children[0].dialogue?.questions[0]?.question).toBe("Le conserver ?");
    expect(result.sections[2]).toMatchObject({ title: "Questions à classer", dialogue: { pending: 1 } });
    const afterControl = groupOutline(older, empty, lot);
    annotateDialogue(afterControl.base.sections, empty, [questions], new Map(), afterControl.aliases);
    expect(afterControl.base.sections[0].dialogue?.pending).toBe(0);
    expect(afterControl.base.sections[1]).toMatchObject({ title: "Questions à classer", dialogue: { pending: 2 } });
  });

  it("garde les deux lots, la liste imposée et les chapitres du devis distincts", () => {
    const other = row("Lot 09 – Appareils sanitaires", "autre");
    const result = groupOutline(build([...three, other]), empty, lot);
    expect(result.base.sections.map(s => s.title)).toEqual([family, other.category]);
    expect(groupOutline(build(), empty, null).base.sections).toHaveLength(3);
    const estimate = buildEstimateOutline({ observations: [three[0]], postes: [
      { id: "p", label: "Douche", expectedUnit: "u", sections: [{ id: "poste", title: long, order: 0 }] },
    ], estimate: [
      { id: "root", title: short, parent_id: null, position: 1, item_type: "section", unit_code: null },
      { id: "sink", title: "Lavabo", parent_id: "root", position: 1, item_type: "line", unit_code: "u" },
    ] });
    expect(groupOutline(estimate, empty, lot).base.sections.map(s => s.title)).toEqual([long, short]);
  });

  it("ne fusionne pas deux consignes concurrentes ni deux réseaux distincts", () => {
    const base = build();
    const draft: OutlineDraft = { ...empty, sections: flattenSections(base.sections),
      instructions: [family, short].map(name => ({ branch: key(name), text: name, prior: [], token: token() })) };
    const grouped = groupOutline(base, draft, lot);
    expect(new Set(grouped.outline.instructions?.map(note => note.branch)).size).toBe(2);
    expect(grouped.base.sections.some(s => s.children[0].lines.some(line => line.ambiguous))).toBe(true);
    const networks = ["Réseaux – Eau froide", "Lot 08 — Plomberie sanitaire — Réseau EF", "Lot 08 – Réseau eau froide",
      "Réseaux – Eau chaude sanitaire", "Lot 08 – Réseau ECS", "Réseau EF – Robinetterie", "Lot 08 – Robinetterie de réseau EF"];
    const projected = groupOutline(build(networks.map((title, i) => row(title, String(i)))), empty, lot);
    expect(projected.base.sections.map(s => s.count)).toEqual([3, 2, 2]);
  });

  it("reconnaît la ponctuation du lot et garde séparés la production et le réseau", () => {
    const titles = ["Lot 8: Plomberie sanitaire: Production d’eau chaude sanitaire", "Production d'eau chaude sanitaire",
      "Lot 08 - Réseau ECS", "Lot 09 - Réseau ECS"];
    const result = groupOutline(build(titles.map((title, i) => row(title, String(i)))), empty, lot);
    expect(result.base.sections.map(s => s.count)).toEqual([2, 1, 1]);
  });
});
