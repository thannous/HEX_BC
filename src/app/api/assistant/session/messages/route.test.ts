import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(), access: vi.fn(), model: vi.fn(), session: vi.fn(), readLine: vi.fn(), readCctp: vi.fn(), prepareMaterial: vi.fn(),
  takeoffRight: vi.fn(), takeoffEnabled: vi.fn(),
}));
vi.mock("@/lib/assistant/takeoff-review-server", () => ({ readAssistantTakeoffRight: mocks.takeoffRight, readAssistantTakeoffGaps: vi.fn() }));
vi.mock("@/lib/takeoff/feature-flags", async (original) => ({ ...await original<object>(), isTakeoffEnabled: mocks.takeoffEnabled }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: mocks.authenticate }));
vi.mock("@/lib/assistant/conversation", async (original) => ({ ...await original<object>(), resolveAssistantAccess: mocks.access }));
vi.mock("@/lib/assistant/model", async (original) => ({ ...await original<object>(), createAssistantModel: mocks.model }));
vi.mock("@/lib/assistant/session-tools", () => ({ prepareSessionTools: mocks.session }));
vi.mock("@/lib/assistant/workflow-server", () => ({
  readAssistantCctpReview: mocks.readCctp, prepareAssistantMaterialDraft: mocks.prepareMaterial,
}));

import type { AssistantModelRequest } from "@/lib/assistant/loop";
import { POST } from "./route";

const owner = { userId: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0001", tenantId: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0002" };
const member = { ...owner, tenantRole: "engineer", supabase: {} };
const projectId = "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0003";
const versionId = "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0004";
const lineId = "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0005";
const report = { items: [{ id: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0006", prescription: "Calfeutrement fictif", citation: null }], nextAfterId: null, canDecide: true };
const usage = { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, totalTokens: 2 };
const host = "127.0.0.1:3000";

type Script = { call: [string, unknown]; answer(output: Record<string, unknown>): string };
let script: Script;
let offered: string[] = [];
let instructions = "";

function ask(body: Record<string, unknown>) {
  return POST(new Request(`http://${host}/api/assistant/session/messages`, {
    method: "POST", headers: { host, origin: `http://${host}`, "content-type": "application/json" },
    body: JSON.stringify({ ...owner, history: [], aiSettings: { source: "chatgpt_plan", model: "fixture-model", effort: null }, ...body }),
  }));
}
async function events(response: Response) {
  expect(response.status).toBe(200);
  return (await response.text()).split("\n\n").filter(Boolean).map((block) => JSON.parse(block.slice("data: ".length)));
}

beforeEach(() => {
  vi.stubEnv("MERGEONE_ASSISTANT", "1");
  vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
  vi.stubEnv("CI", "");
  vi.stubEnv("VERCEL", "");
  mocks.authenticate.mockResolvedValue(member);
  mocks.takeoffEnabled.mockResolvedValue(true);
  mocks.access.mockResolvedValue({ source: "chatgpt_plan", preferences: { model: "fixture-model", reasoningEffort: null } });
  mocks.readCctp.mockResolvedValue(report);
  mocks.session.mockImplementation(async (context: { kind: string }) => context.kind === "materials"
    ? { tools: [], instructions: "Règles de la page." }
    : { projectId, instructions: "Règles de l’affaire.", tools: [{
      name: "lire_ligne_devis", activity: "Lecture du calcul d’une ligne", description: "Lit une ligne.",
      input: z.object({ versionId: z.uuid(), lineId: z.uuid() }).strict(), run: mocks.readLine,
    }] });
  mocks.readLine.mockResolvedValue({ designation: "Radiateur fictif", total_ht: "950,00 € HT" });
  // The model calls the scripted tool once, then answers from what it returned.
  mocks.model.mockImplementation((options: { tools: Array<{ name: string }>; instructions: string }) => {
    offered = options.tools.map(({ name }) => name);
    instructions = options.instructions;
    return { dispatched: () => true, callModel: async (request: AssistantModelRequest) => {
      const output = request.input.find((item): item is { type: string; output: string } =>
        (item as { type?: string }).type === "function_call_output");
      if (!output) return { text: "", usage, replayItems: [],
        toolCalls: [{ callId: "call-1", name: script.call[0], arguments: JSON.stringify(script.call[1]) }] };
      const text = script.answer(JSON.parse(output.output));
      return { text, usage, replayItems: [], toolCalls: [] };
    } };
  });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

it("opens the CCTP review read for the open estimate of the conversation's affaire, apart from the written answer", async () => {
  script = { call: ["revoir_exigences_cctp", {}], answer: ({ items }) => `${(items as unknown[]).length} exigence sans lien.` };
  const sent = await events(await ask({ content: "Que reste-t-il à couvrir du CCTP ?", context: { kind: "estimate", versionId },
    page: "estimate", selectedLineId: null }));
  expect(offered).toEqual(["lire_ligne_devis", "lire_page_assistant", "lire_ligne_selectionnee", "revoir_exigences_cctp"]);
  expect(instructions).toContain("appelle revoir_exigences_cctp");
  expect(mocks.readCctp).toHaveBeenCalledExactlyOnceWith(member, versionId, {}, projectId, expect.any(AbortSignal));
  expect(sent.filter(({ type }) => type === "workflow")).toEqual([{
    type: "workflow", id: expect.any(String), workflow: { kind: "cctp", versionId, report, openFirst: false },
  }]);
  expect(sent.at(-1)).toMatchObject({ type: "done", error: null, message: { content: "1 exigence sans lien.", status: "complete" } });
});

it("keeps guide links for the open page and strips a destination the guide did not offer", async () => {
  script = { call: ["lire_page_assistant", {}], answer: ({ lien }) => `${lien} [[page:prix|Lien inventé]]` };
  const context = { kind: "project", projectId, screen: { screen: "affaire" } };
  const sent = await events(await ask({ content: "Que faire après avoir vérifié ces plans ?", context, page: "affairePlans" }));
  expect(instructions).toContain("appelle lire_page_assistant");
  expect(sent.at(-1)).toMatchObject({ type: "done", error: null,
    message: { content: "[[page:metre|Métrés de l’affaire]] Lien inventé (source non vérifiée)", status: "complete" } });
});

it("guides the member without a Métrés link when their tenant has no takeoff module", async () => {
  mocks.takeoffEnabled.mockResolvedValue(false);
  script = { call: ["lire_page_assistant", {}], answer: ({ description }) => String(description) };
  const sent = await events(await ask({ content: "Comment démarrer ?", page: "project",
    context: { kind: "project", projectId, screen: { screen: "affaire" } } }));
  expect(sent.at(-1)).toMatchObject({ type: "done", error: null, message: {
    content: "Vérifiez les pièces de l’affaire avant d’ouvrir un devis.", status: "complete",
  } });
});

it("stages one material draft checked against the member's question, never against the model's words", async () => {
  const content = "Prépare une demande de 12 coudes DN 50 et 6 vannes.";
  const draft = {
    lines: [{ productType: "Coude", quantity: 12, unit: null, dimension: "DN 50", check: { quantity: "found", dimension: "found" } }],
    urgent: false, neededOn: null, technicianId: null, technicianName: null,
  };
  mocks.prepareMaterial.mockResolvedValue({ draft });
  const args = { intention: "nouvelle_demande", lines: [{ productType: "Coude", quantity: 12, dimension: "DN 50" }] };
  script = { call: ["preparer_demande_materiel", args], answer: ({ message }) => String(message) };
  const sent = await events(await ask({ content, context: { kind: "materials", projectId }, page: "materials", materialDraftOnPage: true }));
  expect(offered).toEqual(["lire_page_assistant", "preparer_demande_materiel"]);
  expect(mocks.prepareMaterial).toHaveBeenCalledExactlyOnceWith(member, projectId, args, content);
  expect(sent.filter(({ type }) => type === "workflow").map(({ workflow }) => workflow)).toEqual([{ kind: "material", projectId, draft }]);
});

// TI-745: on the takeoff page, a written « écarte-le » asks the page to open « Écarter » on the item it showed.
it("asks the takeoff page to open a confirmation on the item shown when the question was written", async () => {
  const itemId = "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0007";
  mocks.takeoffRight.mockResolvedValue(true);
  script = { call: ["preparer_decision_poste", { geste: "ecarter", motif: "doublon" }], answer: (output) => String(output.message ?? output.erreur) };
  const context = { kind: "project", projectId, screen: { screen: "takeoff_review" } };
  const sent = await events(await ask({ content: "Écarte-le, c’est un doublon.", context, page: "takeoff", takeoffItemId: itemId }));
  expect(offered).toEqual(expect.arrayContaining(["lire_ecarts_metre", "revoir_ecarts_metre", "poste_suivant", "preparer_decision_poste"]));
  expect(sent.filter(({ type }) => type === "workflow").map(({ workflow }) => workflow)).toEqual([{
    kind: "takeoff", projectId, action: { type: "prepare", gesture: "set_aside", prefill: { reason: "duplicate" }, itemId },
  }]);
});

it("reads the line the composer's chip names, and asks for one when the page has none selected", async () => {
  script = { call: ["lire_ligne_selectionnee", {}], answer: (output) => String(output.total_ht ?? output.erreur) };
  const context = { kind: "project", projectId, screen: { screen: "estimate_editor", versionId } };
  const selected = await events(await ask({ content: "Pourquoi ce prix pour cette ligne ?", context, page: "estimate", selectedLineId: lineId }));
  expect(selected.at(-1)).toMatchObject({ type: "done", message: { content: "950,00 € HT" } });
  expect(mocks.readLine).toHaveBeenCalledExactlyOnceWith({ versionId, lineId }, expect.any(AbortSignal));
  // The request's member, then the active member re-checked once before the line is read.
  expect(mocks.authenticate).toHaveBeenCalledTimes(2);

  mocks.readLine.mockClear();
  const none = await events(await ask({ content: "Pourquoi ce prix pour cette ligne ?", context, page: "estimate", selectedLineId: null }));
  expect(none.at(-1)).toMatchObject({ type: "done", message: { content: "Sélectionnez une seule ligne dans le devis." } });
  expect(mocks.readLine).not.toHaveBeenCalled();
});

it("dates the page conversation's whole instruction in Paris when Paris is already on the next day", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T23:30:00Z") });
  mocks.session.mockImplementationOnce(async (_context: unknown, _member: unknown, _documents: unknown, _source: unknown, today: unknown) => ({
    projectId, tools: [], instructions: `Règles de l’affaire. Date du jour : ${today}.`,
  }));
  script = { call: ["aide_mergeone", {}], answer: () => "Pour quelle date ?" };
  try {
    await events(await ask({ content: "Prépare 12 coudes DN 50 pour demain.", page: "project", materialDraftOnPage: true,
      context: { kind: "project", projectId, screen: { screen: "affaire" } } }));
  } finally {
    vi.useRealTimers();
  }
  expect(instructions).toContain("Date du jour : 2026-12-02.");
  expect(instructions).toContain("La date à Paris est 2026-12-02");
  expect(instructions).not.toContain("2026-12-01");
});

it("keeps the home Web MCP question a question alone, without the page's selection or draft", async () => {
  const response = await ask({ content: "Où suis-je ?", context: { kind: "home" }, webMcp: true, materialDraftOnPage: true });
  expect(response.status).toBe(400);
  expect(mocks.model).not.toHaveBeenCalled();
});
