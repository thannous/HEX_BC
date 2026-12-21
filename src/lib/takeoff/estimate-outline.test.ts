import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { dialogueSnapshot, annotateDialogue, receivedFor } from "./estimate-outline-dialogue";
import { buildEstimateOutline, type OutlineObservation, type OutlineEstimateRow } from "./estimate-outline";
import { applyOutlineDraft, editOutline, type OutlineDraft } from "./estimate-outline-draft";
import { currentOutlinePrompt, outlinePrompt } from "./estimate-outline-context";
import { separateSuggestions, validateSuggestions } from "./estimate-outline-result";
import { outlineChunk, outlineFragment } from "./estimate-outline-fragments";
import { outlinePreview } from "./estimate-outline-preview-server";
import { controlledPosteCall, posteMeasured } from "./poste-reading.test-fixtures";
import { readPlanAgainstItemList } from "./poste-reading";
import type { Poste } from "./poste-list";
import type { Supabase } from "./processing-context";
import type { TakeoffExchange } from "./types";

const row: OutlineObservation = { id: "a", fileId: "fileA", itemId: null, page: 2, name: "RDC.pdf",
  label: "Vanne V1", unit: "u", quantity: 3, category: "Plomberie › Eau", note: null, stage: "first" };
const empty: OutlineDraft = { sections: [], moves: [] };
const base = (observations: OutlineObservation[], estimate: OutlineEstimateRow[] = []) =>
  buildEstimateOutline({ observations, postes: [], estimate });
const job = { tenant_id: "tenant", id: "job", project_id: "project", processing_lease_token: "request-lease",
  launch_request_id: "request" };
const newKey = () => "a".repeat(24);

describe("Structure provisoire du devis", () => {
  it("distingue les reçus de consignes pour deux PDF de même page et même ouvrage", () => {
    const other = { ...row, fileId: "fileB" };
    const message = dialogueSnapshot(job.id, [{ ...row, received: ["a"] }, { ...other, received: ["b"] }], ["a", "b"]);
    expect(receivedFor(row, message)).toEqual(["a"]);
    expect(receivedFor(other, message)).toEqual(["b"]);
    expect(receivedFor({ ...row, fileId: "fileC" }, message)).toBeUndefined();
  });

  it("sépare les origines, unités, homonymes et lignes de même libellé de la liste", () => {
    const view = base([row, row, { ...row, id: "b", fileId: "fileB", unit: "pce", quantity: 5 },
      { ...row, id: "c", unit: "m" }, { ...row, id: "d", category: "Chauffage › Départ" }]);
    expect(view.count).toBe(3);
    const line = view.sections[0].children[0].lines[0];
    expect(line.overlap).toBe(true);
    expect(line.origins.map(source => source.quantity)).toEqual([3, 5]);
    expect(line).not.toHaveProperty("quantity");
    expect(view.sections[1].title).toBe("Chauffage");
    const postes = ["x", "y"].map((id, i) => ({ id, label: "Lavabo", expectedUnit: "u",
      sections: [{ id, title: "Salle de bain", order: 2 - i }] }));
    const listed = buildEstimateOutline({ postes, estimate: [], observations: [{ ...row, itemId: "x" },
      { ...row, id: "excluded", itemId: "other" }] });
    expect(listed.sections.map(section => section.lines[0].origins.length)).toEqual([0, 1]);
  });

  it("reprend seulement une correspondance univoque du devis lié", () => {
    const chapter = { id: "c", parent_id: null, title: "Réseau", item_type: "section" as const, position: 0, unit_code: null };
    const line = { ...chapter, id: "l", parent_id: "c", title: row.label, item_type: "line" as const, unit_code: "u" };
    expect(base([row], [chapter, line]).sections[0].title).toBe("Réseau");
    expect(base([row], [chapter, line, { ...line, id: "l2" }]).sections[0].children[0].lines[0].ambiguous).toBe(true);
  });

  it("donne priorité au dernier changement et reconnaît les rubriques renommées pendant une lecture", () => {
    const large = Array.from({ length: 150 }, (_, i) => ({ key: String(i).padStart(24, "0"), title: "Lot " + i, parent: null }));
    const draft: OutlineDraft = { sections: [...large, { key: newKey(), title: "Sanitaire", parent: null }], moves: [], focus: newKey() };
    const included = new Set<string>();
    expect(outlinePrompt(draft, 1, false, included)).toContain('"rubrique":"Sanitaire"');
    expect(included.has(newKey())).toBe(true);
    const initial = applyOutlineDraft(base([]), draft);
    const renamed = editOutline(initial.sections, draft, { kind: "rename", key: newKey(), title: "Plomberie" }, newKey);
    const result = applyOutlineDraft(base([{ ...row, category: "Tuyauterie", suggestion: newKey() }]), renamed);
    expect(result.sections).toHaveLength(151);
    expect(result.sections.at(-1)).toMatchObject({ title: "Plomberie", count: 1, lines: [{ title: row.label }] });
    const exchange = { items: [{ designation: "Soupape", quantity: 1, unit: "u", category: "Réseau", outline_section: "inventé" }],
      warnings: [], metadata: { level: "C" as const, prompt_version: "test", file_type: "application/pdf", schema_version: "v1" } };
    validateSuggestions(exchange, included);
    expect(separateSuggestions(exchange)).toEqual([null]);
    expect(exchange.items[0]).not.toHaveProperty("outline_section");
    expect(exchange.items[0].category).toBe("Réseau");
  });

  it("ne déplace pas les homonymes d’autres corps d’état et laisse les ambiguïtés au chiffreur", () => {
    const input = base([row, { ...row, id: "other", category: "Chauffage › Départ", fileId: "fileB" }]);
    const branch = input.sections[0];
    const decision = editOutline(input.sections, empty,
      { kind: "assign", key: branch.children[0].lines[0].key, parent: branch.key }, newKey);
    const after = applyOutlineDraft(input, decision);
    expect(after.sections[0].lines[0].manual).toBe(true);
    expect(after.sections[1].children[0].lines[0]).toMatchObject({ ambiguous: true, manual: false });
    expect(after.count).toBe(2);
  });

  it("conserve le classement humain face au retour tardif, à une interruption et à la consolidation", () => {
    const initial = base([row]);
    const chapter = initial.sections[0], child = chapter.children[0];
    const renamed = editOutline(initial.sections, empty, { kind: "rename", key: child.key, title: "Distribution" }, newKey);
    const created = editOutline(applyOutlineDraft(initial, renamed).sections, renamed,
      { kind: "create", title: "Équipements", parent: chapter.key }, newKey);
    const moved = editOutline(applyOutlineDraft(initial, created).sections, created,
      { kind: "assign", key: child.lines[0].key, parent: newKey() }, newKey);
    const next = applyOutlineDraft(base([{ ...row, id: "published", quantity: 2, stage: "published" },
      { ...row, id: "new", category: "Plomberie › Distribution", label: "Tube cuivre", unit: "ml" },
      { ...row, id: "old", label: "Tube PVC" }]), moved);
    expect(next.sections[0].children.map(section => section.title)).toEqual(["Distribution", "Équipements"]);
    expect(next.sections[0].children[0].lines.map(line => line.title).sort()).toEqual(["Tube PVC", "Tube cuivre"]);
    expect(next.sections[0].children[1].lines[0]).toMatchObject({ title: "Vanne V1", manual: true, origins: [{ quantity: 2 }] });
    expect(applyOutlineDraft(base([]), moved).count).toBe(0);
    expect(applyOutlineDraft(initial, moved).sections[0].children[1].count).toBe(1);
    expect(JSON.stringify(moved)).not.toContain("quantity");
    expect(JSON.stringify(moved)).not.toContain("RDC.pdf");
    expect(() => editOutline(next.sections, moved, { kind: "move", key: chapter.key, parent: newKey() }, newKey)).toThrow();
    const reordered = editOutline(next.sections, moved, { kind: "order", key: newKey(), direction: -1 }, newKey);
    expect(applyOutlineDraft(initial, reordered).sections[0].children[0].key).toBe(newKey());
    const promoted = editOutline(next.sections, moved, { kind: "move", key: newKey(), parent: null }, newKey);
    expect(applyOutlineDraft(initial, promoted).sections[1].lines[0].manual).toBe(true);
  });

  it("garde la consigne et la question après déplacement puis sépare arbitrage local et consigne générale", async () => {
    const source = { ...job, id: "12111111-1111-4111-8111-111111111111" };
    const q = { ...row, question: "Faut-il compter la dérivation ?", zone: "Trémie nord" };
    const message = dialogueSnapshot(source.id, [q, q], [])!;
    expect(message.questions).toHaveLength(1);
    const initial = base([q]);
    const child = initial.sections[0].children[0];
    const branch = child.key;
    let draft = editOutline(initial.sections, empty, { kind: "instruction", key: branch, text: "Ancienne" }, newKey);
    const project = () => {
      const current = applyOutlineDraft(base([q]), draft);
      annotateDialogue(current.sections, draft, [message], new Map([["fileA", "Bâtiment A.pdf"]]));
      return current.sections;
    };
    expect(project()[0].dialogue?.pending).toBe(1);
    draft = editOutline(project(), draft, { kind: "rename", key: branch, title: "Distribution" }, newKey);
    draft = editOutline(project(), draft, { kind: "move", key: branch, parent: null }, newKey);
    draft = editOutline(project(), draft, { kind: "instruction", key: branch, text: "Séparer les départs" }, () => "b".repeat(24));
    const moved = project().at(-1)!;
    expect(moved.dialogue?.questions[0]).toMatchObject({ zone: q.zone, page: 2, source: "Bâtiment A.pdf", work: row.label });
    expect(moved.lines[0].recheck).toBe(true);
    draft = editOutline(project(), draft, { kind: "answer", key: branch, text: "Hors lot au nord",
      question: message.questions[0].key }, () => "c".repeat(24));
    const db = { rpc: (fn: string, args: { p_target_id: string }) => ({
      abortSignal() {
        if (fn === "takeoff_outline_family") return { data: { id: "parent", kind: "request", replaced: [source.id] } };
        expect(args.p_target_id).toBe("parent");
        return { data: { revision: 5, outline: draft } };
      },
    }) } as unknown as Supabase;
    const tokens: string[] = [];
    const prompt = await currentOutlinePrompt(db, source, false, new Set(), tokens);
    expect(prompt).toContain("Hors lot au nord");
    expect(prompt).toContain("Séparer les départs");
    expect(prompt).not.toContain("Ancienne");
    expect(tokens.sort()).toEqual(["b".repeat(24), "c".repeat(24)]);
    expect(project().at(-1)?.dialogue?.pending).toBe(0);
    expect(project().at(-1)?.dialogue?.instruction?.delivered).toBe(false);
    message.delivered = tokens;
    expect(project().at(-1)?.dialogue?.instruction?.delivered).toBe(true);
    const extra = await currentOutlinePrompt(db, { ...source, id: "other", launch_request_id: "added" });
    expect(extra).toContain("Séparer les départs");
    expect(extra).toContain("Distribution");
    expect(extra).not.toContain("Hors lot au nord");
    const resumed = (files: string[]) => currentOutlinePrompt(db, { ...source, id: "new" }, false, new Set(), [], files);
    expect(await resumed(["fileA"])).toContain("Hors lot au nord");
    expect(await resumed(["fileB"])).not.toContain("Hors lot au nord");
    expect(await resumed(["fileA", "fileB"])).not.toContain("Hors lot au nord");
    const grouped = (files: string[]) => currentOutlinePrompt(db, source, false, new Set(), [], files);
    expect(await grouped(["fileA", "fileA"])).toContain("Hors lot au nord");
    expect(await grouped(["fileB"])).not.toContain("Hors lot au nord");
    expect(await grouped(["fileA", "fileB"])).not.toContain("Hors lot au nord");
    const final = applyOutlineDraft(base([]), draft);
    annotateDialogue(final.sections, draft, [], new Map());
    expect(final.sections.at(-1)?.dialogue?.questions[0].answer?.text).toBe("Hors lot au nord");
    expect(final.count).toBe(0);
  });

  it("réécrit le seul fragment vérifié sans empiler les deux chiffres ni reprendre les pages de contexte", async () => {
    const exchange: TakeoffExchange = { items: [1, 2].map(source_page => ({ source_page, designation: row.label, unit: "u", quantity: 3 })),
      warnings: [], metadata: { level: "C", prompt_version: "test", file_type: "application/pdf", schema_version: "v1" } };
    const source = { fileName: "RDC.pdf", mimeType: "application/pdf", bytes: new ArrayBuffer(0), sourcePageNumbersByPage: [4, 9, 13] };
    const chunk = { index: 1, startPage: 2, endPage: 3 };
    const history: unknown[] = [];
    const client = { rpc: (_: string, input: { p_snapshot: unknown }) => ({
      abortSignal() { history.push(input.p_snapshot); return { data: true }; },
    }) } as unknown as Supabase;
    const publish = outlinePreview(client, job);
    await publish("1", () => outlineChunk(job.id, source, chunk, [2], exchange, true));
    await publish("1", () => outlineChunk(job.id, source, chunk, [2], exchange, true,
      { pages: [], readings: [{ id: 1, unit: "u", quantity: 4 }] }));
    expect(history).toMatchObject([{ rows: [{ page: 9, stage: "first" }] },
      { rows: [{ page: 9, quantity: 3, stage: "controlled", note: "Écart au contrôle · 4 u" }] }]);
    await publish("1", () => []);
    expect(history[2]).toEqual({ limited: false, rows: [] });
  });

  it("relit le classement entre deux vrais fragments du même PDF sans appel supplémentaire", async () => {
    const pdf = await PDFDocument.create();
    for (let n = 0; n < 20; n++) pdf.addPage([595, 842]);
    const bytes = await pdf.save();
    const item: Poste = { id: "00000000-0000-4000-8000-000000000001", label: "Vanne V1", expectedUnit: "u",
      measurementBasis: null, qualifiers: {}, sections: [], synonyms: [], referenceQuantity: 9876.5,
      origin: { kind: "manual", intentId: "i1", addedBy: "u1", addedAt: "2026-11-22T08:00:00.000Z", addedInRevision: 1 } };
    const call = controlledPosteCall(entry => posteMeasured(entry, [{ page: 1, quantity: 3 }]));
    let draft: { revision: number; outline: OutlineDraft } | null = null;
    const client = { rpc: (_: string, params: { p_target_id: string }) => ({
      abortSignal() { expect(params.p_target_id).toBe("request"); return { data: draft }; },
    }) } as unknown as Supabase;
    const snapshots: OutlineObservation[][] = [];
    const result = await readPlanAgainstItemList({ job, call, items: [item], model: "controlled", listRevision: 1,
      config: { thresholdPages: 15, chunkSizePages: 10, overlapPages: 2, timeoutMs: 300000, maxTotalTokens: 400000, maxCostCents: 2500 },
      pdf: { fileName: "Plan fictif.pdf", bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer },
      outlineContext: () => currentOutlinePrompt(client, job, true),
      onFragment: async (fragment, views) => {
        snapshots.push(outlineFragment(job.id, "fileA", fragment, { items: [item], views }));
        if (draft) return;
        const initial = base([row]);
        const branch = initial.sections[0];
        const renamed = editOutline(initial.sections, empty,
          { kind: "rename", key: branch.children[0].key, title: "Distribution" }, newKey);
        draft = { revision: 2, outline: editOutline(applyOutlineDraft(initial, renamed).sections, renamed,
          { kind: "assign", key: branch.children[0].lines[0].key, parent: branch.key }, newKey) };
      } });
    expect(result.calls).toBe(3);
    expect(snapshots[0][0]).toMatchObject({ page: 1, quantity: 3 });
    expect(call.received[0].prompt).not.toContain("Distribution");
    expect(call.received[1].prompt).toContain("Plomberie › Distribution");
    expect(call.received[1].prompt).toContain('"rubrique":"Plomberie"');
    expect(call.received[1].prompt).not.toContain("9876.5");
  });
});
