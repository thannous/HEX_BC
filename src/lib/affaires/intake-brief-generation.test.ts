import { describe, expect, it, vi } from "vitest";

import { AFFAIRE_INTAKE_BRIEF_BLOCK_LABELS, createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import { briefLotLabels, remapLotSources } from "./brief-lots";
import { generateAffaireBriefDraft, mergeGeneratedAffaireBriefWithFallback } from "@/lib/affaires/intake-brief-generation";
import { normalizeAffaireBriefDraftFromRows, normalizeAffaireBriefRow } from "@/lib/affaires/intake-brief-store";

const DOC_ALPHA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const DOC_BETA = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
vi.mock("@/lib/supabase/service-role",()=>({createServiceRoleClient:()=>{
  const query={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:{created_at:"now"}})};
  return {from:()=>query,storage:{from:()=>({download:async()=>({data:new Blob([JSON.stringify({
    id:"c".repeat(64),receipt:"d".repeat(64),date:"2025-02-02T00:00:00.000Z",lots:["Plomberie","Ventilation"]
  })])})})}};
}}));

describe("affaire intake server brief regressions", () => {
  it("keeps contextual documents in the inventory without deriving deadlines, clients or lots from them", async () => {
    const run = vi.fn();
    const metadata = { ...createEmptyAffaireIntakeExtractedMetadata(), detectedLots: ["Archives"], clientName: "Ancien client",
      projectName: "Ancien projet", deadlineAt: "2024-06-02T18:00:00Z",
      dceScopes: [{ id: "c".repeat(64), receipt: "d".repeat(64), date: "2025-02-02T00:00:00.000Z", lots: ["Plomberie", "Ventilation"] }] };
    const documents = (["planning", "methodology", "reference_estimate"] as const).map((documentUse, index) => ({
      id: [DOC_ALPHA, DOC_BETA, "cccccccc-cccc-4ccc-8ccc-cccccccccccc"][index], file_name: documentUse + ".pdf",
      document_kind: "annexes" as const, confidence: 1, issues: [], extracted_metadata: { ...metadata, documentUse },
    }));
    const project = { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Atelier", reference: null,
      client_name: null, is_archived: false };
    const input = { project, documents, uploadId: DOC_ALPHA, missingPieces: [] };
    const draft = await generateAffaireBriefDraft({ ...input, ai: { source: "rules_only", run } });
    expect(draft.receivedPieces).toEqual([expect.stringContaining("Planning / Phasage"),
      expect.stringContaining("Méthodologie / Organisation chantier"), expect.stringContaining("Chiffrage de référence")]);
    expect(draft.lots).toEqual([]);
    expect(draft.summary).not.toContain("Ancien");
    expect(draft.vigilancePoints).toEqual([expect.stringContaining("chevauchements"), expect.stringContaining("levage")]);
    expect(draft.sources.filter(source => source.blockKey === "vigilance_points").map(source => source.sourceDocumentId))
      .toEqual([DOC_ALPHA, DOC_BETA]);
    await generateAffaireBriefDraft({ ...input, documents: [documents[2]], ai: { source: "chatgpt_plan", run } });
    expect(run).not.toHaveBeenCalled();
    const bad = { text: "Ancien lot", sourceDocumentIds: [DOC_ALPHA] };
    run.mockResolvedValue({ data: { summary: bad, projectObject: bad, lots: [bad], scope: [bad], assumptions: [],
      missingElements: [], receivedPieces: [], vigilancePoints: [{ text: "Accès nord à vérifier", sourceDocumentIds: [DOC_BETA] }] } });
    const aiDraft = await generateAffaireBriefDraft({ ...input, ai: { source: "chatgpt_plan", run } });
    expect(run.mock.calls[0][1].prompt).not.toMatch(/Ancien client|reference_estimate|2024-06-02|Archives/);
    expect(aiDraft.lots).toEqual([]);
    expect(aiDraft.scope).toEqual([]);
    expect(aiDraft.summary).not.toContain("Ancien");
    expect(aiDraft.vigilancePoints).toEqual(["Accès nord à vérifier", expect.stringContaining("chevauchements")]);
  });

  it("excludes reclassified historical evidence on refresh and remaps surviving questions without editing the prior draft", async () => {
    const project = { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Essai", reference: null,
      client_name: null, is_archived: false };
    const documents = [DOC_ALPHA, DOC_BETA].map(id => ({
      id, file_name: id + ".pdf", document_kind: "annexes" as const, confidence: 1, issues: [],
      extracted_metadata: createEmptyAffaireIntakeExtractedMetadata(),
    }));
    const input = { project, documents, uploadId: DOC_ALPHA, missingPieces: [] };
    const old = await generateAffaireBriefDraft({ ...input, ai: { source: "rules_only", run: vi.fn() } });
    const blocks = ["project_object", "lots", "scope", "assumptions", "vigilance_points", "missing_elements"] as const;
    const source = { sourceFileName: "Archive.pdf", entryIndex: 0, sourceDocumentId: DOC_ALPHA, rationale: null };
    const previous = { ...old, projectObject: "Projet historique", lots: ["Lot historique"], scope: ["Zone historique"],
      assumptions: ["Hypothèse historique", "Limiter le chiffrage au lot ventilation."], vigilancePoints: ["Risque historique"],
      missingElements: ["Manque historique"], scopeInstruction: { mode: "areas" as const, text: "Atelier actuel" },
      sources: [...blocks.map(blockKey => ({ ...source, blockKey })),
        { ...source, blockKey: "assumptions" as const, sourceDocumentId: DOC_BETA, entryIndex: 1 }] };
    documents[0].extracted_metadata.documentUse = "reference_estimate";
    const entry = { text: "Atelier", sourceDocumentIds: [DOC_BETA] };
    const run = vi.fn().mockResolvedValue({ data: {
      summary: entry, projectObject: entry, scope: [], lots: [], receivedPieces: [], missingElements: [], vigilancePoints: [],
      assumptions: [{ text: "Chiffrer la ventilation.", sameAs: "A1", sourceDocumentIds: [DOC_BETA] }],
    } });
    const decision = { id: DOC_BETA, subject: "Horaires", reason: "Accès confirmé.", status: "validated" as const, source: DOC_BETA };
    const draft = await generateAffaireBriefDraft({ ...input, previous, decisions: [decision], ai: { source: "chatgpt_plan", run } });
    const prompt = run.mock.calls[0][1].prompt;
    expect(prompt).not.toMatch(/historique|Archive.pdf/);
    expect(prompt).toContain("Atelier actuel");
    expect(prompt).toContain(decision.reason);
    expect(prompt).toContain(previous.assumptions[1]);
    expect(draft.assumptions).toEqual([previous.assumptions[1]]);
    expect(previous.sources.at(-1)?.entryIndex).toBe(1);
    expect(previous.assumptions).toHaveLength(2);
  });

  it("passes slide references to the requested brief without including old binary presentations", async () => {
    const run = vi.fn().mockResolvedValue({ data: null });
    const doc = { document_kind: "annexes" as const, confidence: 1, issues: [], extracted_metadata: createEmptyAffaireIntakeExtractedMetadata() };
    await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Atelier", reference: null,
        client_name: null, lot_name: null, is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], ai: { source: "chatgpt_plan", run },
      documents: [{ ...doc, id: DOC_ALPHA, file_name: "Archive.ppt" },
        { ...doc, id: DOC_BETA, file_name: "Phasage.pptx", extracted_metadata: {
          ...doc.extracted_metadata, presentation: { count: 3, slides: [{ number: 2, text: "12 juin | Zone Est", observations: ["Cour fermée"] }] },
        } }],
    });
    const prompt = run.mock.calls[0][1].prompt;
    expect(prompt).not.toContain("Archive.ppt");
    expect(prompt).toContain("diapositive N");
    expect(prompt).toContain("12 juin | Zone Est");
    expect(prompt).toContain("Cour fermée");
  });

  it("keeps qualified lots distinct and never assigns an ambiguous code to one of them", () => {
    const labels = ["Plomberie", "Plomberie – Bâtiment A", "Électricité", "Électricité (extérieur)",
      "Chauffage (CVC)", "Ventilation (CVC)", "CVC", "08 · Sols", "09 · Sols"];
    expect(briefLotLabels(labels)).toEqual(labels);
    const source = { blockKey: "lots" as const, sourceDocumentId: DOC_ALPHA, sourceFileName: "Atelier.pdf",
      entryIndex: 0, rationale: "Justificatif du dossier" };
    expect(remapLotSources(["CVC"], labels.slice(4, 6), [source])).toEqual([]);
    expect(remapLotSources(["CVC"], labels, [source])).toEqual([{ ...source, entryIndex: 6 }]);
  });

  it("maps a unique numbered lot to its discipline, without folding building names or distinct numbers", () => {
    const labels = ["08 · Plomberie", "PLB – Plomberie", "Plomberie", "PLB", "Plomberie (PLB)"];
    expect(briefLotLabels(labels)).toEqual(["08 · Plomberie"]);
    expect(briefLotLabels(["SOLS – Bâtiment A", "Sols", "Bâtiment A", "CVC – Est", "CVC"]))
      .toEqual(["SOLS – Bâtiment A", "Sols", "Bâtiment A", "CVC – Est", "CVC"]);
    expect(briefLotLabels(["08 · Plomberie", "09 · Plomberie", "PLB", "Plomberie"]))
      .toEqual(["08 · Plomberie", "09 · Plomberie", "Plomberie"]);
  });

  it.each(["SS1", "RDC", "Z1"])("does not turn a location (%s) into a trade alias", location => {
    const qualified = `Plomberie (${location})`;
    expect(briefLotLabels(["Plomberie", qualified, "PLB", location])).toEqual(["Plomberie", qualified, location]);
  });

  it("unions the model and inventory by lot with no citation cap or matching by filename", () => {
    const documents = Array.from({ length: 10 }, (_, index) => ({
      id: `cd7d0cf6-37c3-4f98-98c8-${index.toString().padStart(12, "0")}`,
      file_name: "Plan.pdf", document_kind: "plans" as const, confidence: 1, issues: [],
      extracted_metadata: createEmptyAffaireIntakeExtractedMetadata(),
    }));
    const ids = documents.map(doc => doc.id);
    const summary = { text: "Dossier fictif", sourceDocumentIds: [] };
    const common = { summary, projectObject: summary, scope: [], assumptions: [], vigilancePoints: [],
      missingElements: [], receivedPieces: [] };
    const result = mergeGeneratedAffaireBriefWithFallback({
      documents,
      fallback: { ...common, lots: [
        { text: "Sols", sourceDocumentIds: [ids[9]] },
        { text: "Ventilation (VMC)", sourceDocumentIds: ids.slice(3) },
      ] },
      generated: { ...common, lots: [
        { text: "Ventilation (VMC).", sourceDocumentIds: [ids[0], ids[1], DOC_ALPHA] },
        { text: "Lot VMC", sourceDocumentIds: [ids[2], ids[3]] },
      ] },
    });
    expect(result.lots).toEqual([
      { text: "Ventilation (VMC)", sourceDocumentIds: ids },
      { text: "Sols", sourceDocumentIds: [ids[9]] },
    ]);
  });

  it("uses the fiche as the scope and unites trade labels without pricing coordination references", async () => {
    const documents = Array.from({ length: 28 }, (_, i) => ({
      id: `cd7d0cf6-37c3-4f98-98c8-${i.toString().padStart(12, "0")}`,
      file_name: "Atelier.pdf", document_kind: "plans" as const, confidence: 1, issues: [],
      extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(),
        detectedLots: i < 20 ? ["PLB – Plomberie", "Architecture", "CVC"]
          : i < 22 ? ["Plomberie (PLB)", "PLB"] : i < 24 ? ["PLB"] : i === 24 ? ["Cuisine"] : [] },
    }));
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Atelier", reference: null,
        client_name: null, lot_name: "Plomberie", is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], documents, ai: { source: "rules_only", run: vi.fn() },
    });
    expect(draft.lots).toEqual(["Plomberie"]);
    expect(draft.projectObject).not.toContain("CVC");
    expect(draft.sources.filter(s => s.blockKey === "lots").map(s => s.sourceDocumentId))
      .toEqual(documents.slice(0, 24).map(doc => doc.id));
    expect(draft.receivedPieces).toHaveLength(28);
  });

  it("persists every detected piece of a single lot beyond the model citation limit", async () => {
    const documents = Array.from({ length: 9 }, (_, i) => ({
      id: `cd7d0cf6-37c3-4f98-98c8-${i.toString().padStart(12, "0")}`,
      file_name: "Plan.pdf", document_kind: "plans" as const, confidence: 1, issues: [],
      extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(),
        detectedLots: [i % 2 ? "Lot Électricité." : "electricite"] },
    }));
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Atelier", reference: null,
        client_name: null, lot_name: "Électricité", is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], documents, ai: { source: "rules_only", run: vi.fn() },
    });
    expect(draft.lots).toEqual(["Électricité"]);
    expect(draft.sources.filter(source => source.blockKey === "lots").map(source => source.sourceDocumentId))
      .toEqual(documents.map(doc => doc.id));
  });

  it.each([undefined, ["Électricité"], []])("keeps the scope of the fiche or an explicit edit %j even if the model adds trades", async editedLots => {
    const entry = { text: "Atelier", sourceDocumentIds: [] };
    const run = vi.fn().mockResolvedValue({ data: {
      summary: entry, projectObject: entry, scope: [], assumptions: [], vigilancePoints: [], missingElements: [],
      receivedPieces: [], lots: [{ text: "Architecture", sourceDocumentIds: [DOC_ALPHA] }],
    } });
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Atelier", reference: null,
        client_name: null, lot_name: "Plomberie", is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], editedLots,
      documents: [{ id: DOC_ALPHA, file_name: "Plan.pdf", document_kind: "plans", confidence: 1, issues: [],
        extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(), detectedLots: ["PLB", "Architecture"] } }],
      ai: { source: "chatgpt_plan", run },
    });
    const expected = editedLots ?? ["Plomberie"];
    const project = run.mock.calls[0][1].prompt.split("\nPROJET\n")[1].split("\nINVENTAIRE_DOCUMENTS")[0];
    expect(JSON.parse(project).lotsAChiffrer).toEqual(expected);
    expect(draft.lots).toEqual(expected);
    expect(draft.sources.filter(s => s.blockKey === "lots")).toHaveLength(editedLots ? 0 : 1);
  });

  it("synthesizes each human reason in the same call without copying private data or taking over the instruction", async () => {
    const entry = { text: "Atelier", sourceDocumentIds: [] };
    const decision = { id: DOC_ALPHA, status: "validated" as const, source: DOC_BETA,
      subject: "Périmètre", reason: "Le client demande les plafonds." };
    const effect = { id: DOC_ALPHA, target: "takeoff", effect: "Plafonds uniquement.", conflict: null };
    const run = vi.fn().mockResolvedValue({ data: {
      summary: entry, projectObject: entry, scope: [], assumptions: [], vigilancePoints: [], missingElements: [],
      receivedPieces: [], lots: [], pricingScopeProposal: "Atelier", decisionEffects: [effect],
    } });
    const input = {
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Atelier", reference: null,
        client_name: null, lot_name: "Plomberie", is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], pricingNotes: "Zone technique", decisions: [decision],
      documents: [{ id: DOC_BETA, file_name: "Plan.pdf", document_kind: "plans" as const, confidence: 1, issues: [],
        extracted_metadata: createEmptyAffaireIntakeExtractedMetadata() }],
    };
    const previous = await generateAffaireBriefDraft({ ...input, ai: { source: "rules_only", run } });
    expect(run).not.toHaveBeenCalled();
    expect(previous.decisionReview?.method).toBe("manual");
    const prior = { ...previous, scopeInstruction: { text: "Bâtiment nord", mode: "areas" as const }, internal: "Secret interne" };
    const draft = await generateAffaireBriefDraft({ ...input, previous: prior, ai: { source: "chatgpt_plan", run } });
    expect(run).toHaveBeenCalledTimes(1);
    const { prompt, schema } = run.mock.calls[0][1];
    expect(prompt).toContain(decision.reason);
    expect(prompt).toContain("Bâtiment nord");
    expect(prompt).toContain("Zone technique");
    expect(prompt).not.toContain("Secret interne");
    expect(schema.parse((await run.mock.results[0].value).data).decisionEffects).toEqual([effect]);
    expect(draft.decisionReview).toEqual({ method: "ai", items: [{ ...decision, ...effect }] });
    expect(draft.pricingScopeProposal).toBe("Atelier");
    expect(draft.scopeInstruction).toBeUndefined();
  });

  it("links questions before source indexing, even on a refresh without decisions", async () => {
    const project = { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Atelier", reference: null,
      client_name: null, is_archived: false };
    const documents = [DOC_ALPHA, DOC_BETA].map(id => ({ id, file_name: id + ".pdf", document_kind: "plans" as const,
      confidence: 1, issues: [], extracted_metadata: createEmptyAffaireIntakeExtractedMetadata() }));
    const input = { project, documents, uploadId: DOC_ALPHA, missingPieces: [] };
    const first = await generateAffaireBriefDraft({ ...input, ai: { source: "rules_only", run: vi.fn() } });
    const text = "Limiter le chiffrage au lot ventilation.";
    const longPoint = "é".repeat(749) + "B";
    const previous = { ...first, assumptions: [text], sources: [{ blockKey: "assumptions" as const, entryIndex: 0,
      sourceDocumentId: DOC_ALPHA, sourceFileName: "A.pdf", rationale: null }] };
    const entry = { text: "Atelier", sourceDocumentIds: [] };
    const data = { summary: entry, projectObject: entry, lots: [], receivedPieces: [], scope: [], missingElements: [],
      vigilancePoints: [{ text: longPoint, sameAs: null, sourceDocumentIds: [DOC_BETA] }], assumptions: [
        { text: "Chiffrer la ventilation.", sourceDocumentIds: [DOC_ALPHA], sameAs: "A1" },
        { text, sourceDocumentIds: [DOC_ALPHA], sameAs: null },
        { text: "Confirmer les accès.", sourceDocumentIds: [DOC_BETA], sameAs: null },
      ] };
    const run = vi.fn().mockResolvedValue({ data });
    const result = await generateAffaireBriefDraft({ ...input, previous, ai: { source: "chatgpt_plan", run } });
    expect(run).toHaveBeenCalledTimes(1);
    const { schema, prompt } = run.mock.calls[0][1];
    expect(prompt).toContain(text);
    expect(prompt).toContain("750 caractères");
    expect(result.vigilancePoints).toEqual([longPoint]);
    expect(schema.parse(data)).toEqual(data);
    expect(result.assumptions).toEqual([text, "Confirmer les accès."]);
    expect(result.sources.filter(s => s.blockKey === "assumptions")).toMatchObject([
      { entryIndex: 0, sourceDocumentId: DOC_ALPHA }, { entryIndex: 1, sourceDocumentId: DOC_BETA },
    ]);
    for (const field of ["scope", "assumptions", "vigilancePoints", "missingElements"]) {
      const point = { ...entry, ...(["assumptions", "vigilancePoints"].includes(field) && { sameAs: null }) };
      const valid = (size: number) => schema.safeParse({ ...data, [field]: [{ ...point, text: "a".repeat(size) }] }).success;
      expect(valid(750)).toBe(true);
      expect(valid(751)).toBe(false);
    }
  });

  it("does not revive an answered fallback when the new model list is empty", async () => {
    const entry = { text: "Atelier", sourceDocumentIds: [] };
    const decision = { id: DOC_ALPHA, status: "validated" as const, source: DOC_BETA,
      subject: "Le projet semble porté pour Ville fictive.", reason: "Identité déjà confirmée." };
    const run = vi.fn().mockResolvedValue({ data: {
      summary: entry, projectObject: entry, scope: [], assumptions: [], vigilancePoints: [], missingElements: [],
      receivedPieces: [], lots: [], pricingScopeProposal: null,
      decisionEffects: [{ id: DOC_ALPHA, target: "record", effect: "Confirmé.", conflict: null }],
    } });
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Atelier", reference: null,
        client_name: null, is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], decisions: [decision], ai: { source: "chatgpt_plan", run },
      documents: [{ id: DOC_BETA, file_name: "Plan.pdf", document_kind: "plans", confidence: 1, issues: [],
        extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(), clientName: "Ville fictive" } }],
    });
    expect(draft.assumptions).toEqual([]);
    expect(draft.decisionReview?.items).toMatchObject([decision]);
  });

  it.each([undefined, DOC_BETA])("does not ask an answered point of a mail again at each refresh, request %s", async requestDocumentId => {
    const input = { project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Essai", reference: null, client_name: null, is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], requestDocumentId, documents: [{ id: DOC_BETA, file_name: "Demande.eml", document_kind: "emails" as const,
        confidence: 1, issues: [], extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(),
          mailFindings: [{ topic: "Contraintes" as const, quote: "Accès par la cour nord uniquement." }] } }] };
    let previous = await generateAffaireBriefDraft({ ...input, ai: { source: "rules_only", run: vi.fn() } });
    const [subject] = previous.vigilancePoints;
    expect(subject).toContain("cour nord");
    const entry = { text: "Atelier", sourceDocumentIds: [] };
    const run = vi.fn().mockResolvedValue({ data: { summary: entry, projectObject: entry, scope: [], lots: [], receivedPieces: [],
      assumptions: [], vigilancePoints: [], missingElements: [], pricingScopeProposal: null,
      decisionEffects: [{ id: DOC_ALPHA, target: "record", effect: "Accès intégré.", conflict: null }] } });
    for (let refresh = 0; refresh < 2; refresh++) {
      previous = await generateAffaireBriefDraft({ ...input, previous, ai: { source: "chatgpt_plan", run },
        decisions: [{ id: DOC_ALPHA, subject, reason: "Accès intégré.", status: "validated", source: DOC_BETA }] });
      expect(previous.vigilancePoints).toEqual([]);
    }
  });

  it("sends a piece classified by rules to the member's AI, like a piece classified by hand", async () => {
    const run = vi.fn().mockResolvedValue({ data: null });
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Essai", reference: null, client_name: null, is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], ai: { source: "chatgpt_plan", run },
      documents: [{ id: DOC_BETA, file_name: "CCTP.pdf", document_kind: "cctp", confidence: 1, issues: [], extracted_metadata: {
        ...createEmptyAffaireIntakeExtractedMetadata(), detectedLots: ["Ventilation"], contentReading: { status: "unread" } } }],
    });
    expect(run).toHaveBeenCalledOnce();
    expect(run.mock.calls[0][1].prompt).toContain("CCTP.pdf");
    expect(draft.lots).toEqual(["Ventilation"]);
  });

  it("keeps a full client name at the metadata limit when preparing the fallback", async () => {
    const clientName = "X".repeat(255);
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Y".repeat(255), reference: null,
        client_name: null, is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [], ai: { source: "rules_only", run: vi.fn() },
      documents: [{ id: DOC_BETA, file_name: "Plan.pdf", document_kind: "plans", confidence: 1, issues: [],
        extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(), clientName } }],
    });
    expect(draft.assumptions[0]).toContain(clientName);
    expect(draft.assumptions[0].length).toBeLessThanOrEqual(750);
    expect(draft.summary).toContain("1 pièce retenue");
  });

  it("uses the lot from the project without attributing it to an unrelated attachment", async () => {
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "École", reference: null, client_name: null,
        lot_name: "06 · Sols souples", is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [],
      documents: [{ id: DOC_BETA, file_name: "annexe.pdf", document_kind: "cctp", confidence: 1, issues: [],
        extracted_metadata: createEmptyAffaireIntakeExtractedMetadata() }],
      ai: { source: "rules_only", run: vi.fn() },
    });
    expect(draft.lots).toEqual(["06 · Sols souples"]);
    expect(draft.summary).toContain("1 pièce retenue. 1 lot identifié.");
    expect(draft.sources.filter(source => source.blockKey === "lots")).toEqual([]);
  });

  it("does not generate a brief from a partially applied choice", async () => {
    const run=vi.fn();
    await expect(generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Essai", reference: null, client_name: null, is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [],
      documents: [{ id: DOC_BETA, file_name: "note.txt", document_kind: "cctp", confidence: 1, issues: [],
        extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(),
          dceScopes: [{ id:"c".repeat(64), receipt:"f".repeat(64), date:"2025-03-02T00:00:00.000Z", lots:["Électricité"] }] } }],
      ai: { source: "rules_only", run },
    })).rejects.toThrow(/incomplète/);
    expect(run).not.toHaveBeenCalled();
  });
  it.each([[undefined, [1]], ["unread", [1]], ["failed", []]] as const)(
    "keeps the approved scope of pieces read as %s without citing a file as evidence for unrelated lots", async (status, cited) => {
    const contentReading = status && { status };
    const lots = ["Plomberie", "Ventilation"];
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Essai", reference: null, client_name: null, lot_name: "Sols", is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [],
      documents: [{ id: DOC_BETA, file_name: "notice.txt", document_kind: "cctp", confidence: 1, issues: [],
        extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(), detectedLots: ["Ventilation"], contentReading,
          dceScopes: [{ id: "c".repeat(64), receipt:"d".repeat(64), date:"2025-02-02T00:00:00.000Z", lots }] } },
        { id: DOC_ALPHA, file_name: "plan.txt", document_kind: "plans", confidence: 1, issues: [],
          extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(), contentReading,
            dceScopes: [{ id: "c".repeat(64), receipt:"a".repeat(64), date:"2025-01-02T00:00:00.000Z", lots:["Électricité"] }] } }],
      ai: { source: "rules_only", run: async () => { throw new Error("Appel IA inattendu"); } },
    });
    expect(draft.lots).toEqual(lots);
    expect(draft.sources.filter(s => s.blockKey === "lots").map(s => s.entryIndex)).toEqual(cited);
  });

  it("keeps a confirmed RC distinct from ordinary annexes in the brief", async () => {
    const draft = await generateAffaireBriefDraft({
      project: { id: DOC_ALPHA, tenant_id: DOC_ALPHA, user_id: DOC_BETA, name: "Essai", reference: null, client_name: null, is_archived: false },
      uploadId: DOC_ALPHA, missingPieces: [],
      documents: [DOC_ALPHA, DOC_BETA].map((id, i) => ({
        id, file_name: `RC-${i}.pdf`, document_kind: "annexes", confidence: 1, issues: [],
        extracted_metadata: { ...createEmptyAffaireIntakeExtractedMetadata(), consultationRules: i === 0 },
      })),
      ai: { source: "rules_only", run: async () => { throw new Error("Appel IA inattendu"); } },
    });
    expect(draft.receivedPieces).toEqual(["RC · Règlement de consultation · RC-0.pdf", "Annexes · RC-1.pdf"]);
  });

  it("keeps every received piece and its identity across lots and after reloading the brief", async () => {
    const project = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", tenant_id: DOC_ALPHA, user_id: DOC_BETA,
      name: "Dossier fictif", reference: null, client_name: null, is_archived: false,
    };
    const documents = Array.from({ length: 130 }, (_, index) => ({
      id: `cd7d0cf6-37c3-4f98-98c8-${index.toString().padStart(12, "0")}`,
      file_name: index < 2 ? "CCTP.pdf" : `CCTP-${index}.pdf`,
      document_kind: "cctp" as const, confidence: 0.9, issues: [],
      extracted_metadata: createEmptyAffaireIntakeExtractedMetadata(),
    }));
    const generate = (files: typeof documents) => generateAffaireBriefDraft({
      project, uploadId: DOC_ALPHA, documents: files, missingPieces: [],
      ai: { source: "rules_only", run: async () => { throw new Error("Un appel IA a été tenté."); } },
    });
    const first = await generate(documents.slice(0, 42));
    expect(first.receivedPieces).toHaveLength(42);
    const latest = await generate(documents);
    const row = normalizeAffaireBriefRow({
      id: DOC_ALPHA, status: latest.status, summary: latest.summary, project_object: latest.projectObject,
      received_pieces: latest.receivedPieces,
    })!;
    const reloaded = normalizeAffaireBriefDraftFromRows({
      brief: row,
      sources: latest.sources.map((source) => ({
        id: source.sourceDocumentId, tenant_id: project.tenant_id, project_id: project.id,
        brief_id: row.id, created_by: project.user_id, created_at: "",
        block_key: source.blockKey, entry_index: source.entryIndex, source_document_id: source.sourceDocumentId,
        source_file_name: source.sourceFileName, rationale: source.rationale,
      })),
    });
    expect(reloaded.receivedPieces).toEqual(documents.map((document) => `CCTP · ${document.file_name}`));
    expect(reloaded.sources.filter((source) => source.blockKey === "received_pieces")
      .map((source) => [source.entryIndex, source.sourceDocumentId]))
      .toEqual(documents.map((document, index) => [index, document.id]));
  });

  it.each([
    { label: "absent", sourceDocumentIds: [] },
    { label: "invented", sourceDocumentIds: [DOC_BETA] },
  ])("does not substitute fallback sources for $label model attribution", ({ sourceDocumentIds }) => {
    const fallback = {
      summary: { text: "Synthese de repli", sourceDocumentIds: [DOC_ALPHA] },
      projectObject: { text: "Objet de repli", sourceDocumentIds: [DOC_ALPHA] },
      scope: [{ text: "Perimetre de repli", sourceDocumentIds: [DOC_ALPHA] }],
      lots: [], receivedPieces: [], assumptions: [], vigilancePoints: [], missingElements: [],
    };
    const result = mergeGeneratedAffaireBriefWithFallback({
      generated: {
        ...fallback,
        summary: { text: "Affirmation sans preuve", sourceDocumentIds },
        scope: [{ text: "Calorifuge a verifier", sourceDocumentIds }],
      },
      fallback,
      documents: [{
        id: DOC_ALPHA, file_name: "alpha.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
        extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
      }],
    });

    expect(result.summary).toEqual({ text: "Affirmation sans preuve", sourceDocumentIds: [] });
    expect(result.scope).toEqual([{ text: "Calorifuge a verifier", sourceDocumentIds: [] }]);
    expect(result.projectObject.sourceDocumentIds).toEqual([DOC_ALPHA]);
  });

  it("retains only known unique document associations without certifying their content", () => {
    const fallback = {
      summary: { text: "Synthese", sourceDocumentIds: [DOC_ALPHA] },
      projectObject: { text: "Objet", sourceDocumentIds: [DOC_ALPHA] },
      scope: [], lots: [], receivedPieces: [], assumptions: [], vigilancePoints: [], missingElements: [],
    };
    const result = mergeGeneratedAffaireBriefWithFallback({
      generated: { ...fallback, summary: { text: "Association a verifier", sourceDocumentIds: [DOC_BETA, DOC_ALPHA, DOC_ALPHA] } },
      fallback,
      documents: [{
        id: DOC_ALPHA, file_name: "alpha.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
        extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
      }],
    });
    expect(result.summary).toEqual({ text: "Association a verifier", sourceDocumentIds: [DOC_ALPHA] });
  });

  it("filters fallback associations against the same inventory when model text is absent", () => {
    const fallback = {
      summary: { text: "Synthese conservee", sourceDocumentIds: [DOC_BETA] },
      projectObject: { text: "Objet conserve", sourceDocumentIds: [DOC_ALPHA] },
      scope: [{ text: "Perimetre conserve", sourceDocumentIds: [DOC_BETA] }],
      lots: [], receivedPieces: [], assumptions: [], vigilancePoints: [], missingElements: [],
    };
    const result = mergeGeneratedAffaireBriefWithFallback({
      generated: null,
      fallback,
      documents: [{
        id: DOC_ALPHA, file_name: "alpha.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
        extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
      }],
    });
    expect(result.summary).toEqual({ text: "Synthese conservee", sourceDocumentIds: [] });
    expect(result.scope).toEqual([{ text: "Perimetre conserve", sourceDocumentIds: [] }]);
    expect(result.projectObject.sourceDocumentIds).toEqual([DOC_ALPHA]);
  });

  it("preserves trailing fallback rows when the model returns fewer brief entries", () => {
    const result = mergeGeneratedAffaireBriefWithFallback({
      generated: {
        summary: {
          text: "Synthese AI",
          sourceDocumentIds: [DOC_ALPHA],
        },
        projectObject: {
          text: "Objet AI",
          sourceDocumentIds: [DOC_ALPHA],
        },
        scope: [
          {
            text: "Lot Alpha AI",
            sourceDocumentIds: [DOC_ALPHA],
          },
        ],
        lots: [],
        receivedPieces: [],
        assumptions: [],
        vigilancePoints: [],
        missingElements: [],
      },
      fallback: {
        summary: {
          text: "Synthese fallback",
          sourceDocumentIds: [DOC_ALPHA],
        },
        projectObject: {
          text: "Objet fallback",
          sourceDocumentIds: [DOC_ALPHA],
        },
        scope: [
          {
            text: "Lot Alpha fallback",
            sourceDocumentIds: [DOC_ALPHA],
          },
          {
            text: "Lot Beta fallback",
            sourceDocumentIds: [DOC_BETA],
          },
        ],
        lots: [],
        receivedPieces: [],
        assumptions: [],
        vigilancePoints: [],
        missingElements: [],
      },
      documents: [
        {
          id: DOC_ALPHA,
          file_name: "alpha.pdf",
          document_kind: "plans",
          confidence: 0.9,
          issues: [],
          extracted_metadata: {
            projectName: null,
            clientName: null,
            deadlineAt: null,
            detectedLots: [],
            detectedVariants: [],
          },
        },
        {
          id: DOC_BETA,
          file_name: "beta.pdf",
          document_kind: "cctp",
          confidence: 0.8,
          issues: [],
          extracted_metadata: {
            projectName: null,
            clientName: null,
            deadlineAt: null,
            detectedLots: [],
            detectedVariants: [],
          },
        },
      ],
    });

    expect(result.scope).toEqual([
      {
        text: "Lot Alpha AI",
        sourceDocumentIds: [DOC_ALPHA],
      },
      {
        text: "Lot Beta fallback",
        sourceDocumentIds: [DOC_BETA],
      },
    ]);
  });

  describe("French wording of the rules-only brief", () => {
    // Words the brief once showed without their accents or misspelled (dogfood N21/N55).
    const UNACCENTED = /\b(perimetre|porte pour|concernes|etre|verifies|detaille|detecte|identifies|maitre|reste a|reclassifiees|reutiliser|presents|verifiee|metadonnees|etayent|entree|evidence|schema|piece|Synthese|Perimetre)\b|intake\./;
    const project = {
      id: DOC_BETA, tenant_id: DOC_ALPHA, user_id: DOC_BETA,
      name: "Groupe scolaire fictif", reference: null, client_name: null, is_archived: false,
    };
    const rulesOnly = { source: "rules_only" as const, run: async () => { throw new Error("Un appel IA a été tenté."); } };
    const metadata = (overrides: Partial<ReturnType<typeof createEmptyAffaireIntakeExtractedMetadata>>) => ({
      ...createEmptyAffaireIntakeExtractedMetadata(), ...overrides,
    });
    const allTexts = (brief: Awaited<ReturnType<typeof generateAffaireBriefDraft>>) => [
      brief.summary, brief.projectObject, ...brief.scope, ...brief.lots,
      ...brief.assumptions, ...brief.vigilancePoints, ...brief.missingElements,
    ];

    it("writes the client, the open scope and the lots to check with their accents", async () => {
      const brief = await generateAffaireBriefDraft({
        project, uploadId: DOC_ALPHA, missingPieces: [], ai: rulesOnly as never,
        documents: [
          { id: DOC_ALPHA, file_name: "CCTP.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
            extracted_metadata: metadata({ clientName: "Commune fictive" }) },
          { id: DOC_BETA, file_name: "annexe.pdf", document_kind: "a_classer", confidence: 0.4, issues: [],
            extracted_metadata: metadata({}) },
        ],
      });

      expect(brief.scope).toEqual([]);
      expect(brief.assumptions).toEqual(["Le projet semble porté pour Commune fictive."]);
      expect(brief.projectObject).toBe("Groupe scolaire fictif · périmètre à confirmer");
      expect(brief.summary).toBe(
        "Dossier Groupe scolaire fictif. Client détecté : Commune fictive. "
          + "2 pièces retenues. Le lotissement reste à préciser."
      );
      expect(brief.missingElements).toContain("Les lots concernés doivent être vérifiés avant le lancement du chiffrage détaillé.");
      expect(brief.vigilancePoints).toEqual([
        "1 pièce(s) doivent encore être confirmées ou reclassées avant le cadrage final.",
      ]);
      expect(allTexts(brief).filter((text) => UNACCENTED.test(text))).toEqual([]);
    });

    it("writes the client to confirm and the identified lots with their accents", async () => {
      const brief = await generateAffaireBriefDraft({
        project, uploadId: DOC_ALPHA, missingPieces: [], ai: rulesOnly as never,
        documents: [{
          id: DOC_ALPHA, file_name: "CCTP.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
          extracted_metadata: metadata({ detectedLots: ["CVC", "Plomberie"] }),
        }],
      });

      expect(brief.summary).toBe(
        "Dossier Groupe scolaire fictif. Client à confirmer. "
          + "1 pièce retenue. 2 lots identifiés."
      );
      expect(brief.scope).toEqual([]);
      expect(brief.missingElements).toContain("Le client ou maître d'ouvrage reste à confirmer humainement.");
      expect(allTexts(brief).filter((text) => UNACCENTED.test(text))).toEqual([]);
    });

    it("asks the model for accented French in an accented prompt", async () => {
      const prompts: string[] = [];
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        await generateAffaireBriefDraft({
          project, uploadId: DOC_ALPHA, missingPieces: [],
          // A stand-in runner: it records the prompt and answers nothing, so no AI is called.
          ai: { source: "chatgpt_plan", run: async (_stage: string, options: { prompt: string }) => {
            prompts.push(options.prompt);
            throw new Error("Aucun appel IA dans ce test.");
          } } as never,
          documents: [{
            id: DOC_ALPHA, file_name: "CCTP.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
            extracted_metadata: metadata({}),
          }],
        });
      } finally {
        consoleError.mockRestore();
      }

      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("Rédige chaque texte en français correct, avec ses accents et sa ponctuation.");
      const instructions = prompts[0]!.split("\n").filter((line) => !/^[A-Z_]+$/.test(line) && !line.startsWith(" ") && !/^[[{]/.test(line));
      expect(instructions.filter((line) => UNACCENTED.test(line))).toEqual([]);
    });

    it("labels the brief blocks with their accents", () => {
      expect(AFFAIRE_INTAKE_BRIEF_BLOCK_LABELS).toMatchObject({
        summary: "Synthèse", scope: "Périmètre détecté", lots: "Lots concernés",
      });
    });
  });
});
