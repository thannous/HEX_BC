import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(), access: vi.fn(), model: vi.fn(), session: vi.fn(), readLine: vi.fn(), readCctp: vi.fn(), prepareMaterial: vi.fn(),
  takeoffRight: vi.fn(), takeoffEnabled: vi.fn(), readThread: vi.fn(), project: vi.fn(), createThread: vi.fn(), append: vi.fn(),
  deleteThread: vi.fn(),
}));
vi.mock("@/lib/assistant/threads-server", () => ({
  readAssistantThread: mocks.readThread, requireAssistantProject: mocks.project, createAssistantThread: mocks.createThread,
  appendAssistantMessage: mocks.append, deleteAssistantThread: mocks.deleteThread,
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
import { assistantThreadNotFound } from "@/lib/assistant/thread-errors";
import { conflict } from "@/lib/http/api-response";
import { POST } from "./route";

const owner = { userId: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0001", tenantId: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0002" };
const member = { ...owner, tenantRole: "engineer", supabase: {} };
const projectId = "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0003";
const versionId = "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0004";
const lineId = "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0005";
const report = { items: [{ id: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0006", prescription: "Calfeutrement fictif", citation: null }], nextAfterId: null, canDecide: true };
const usage = { inputTokens: 1, outputTokens: 1, reasoningTokens: 0, totalTokens: 2 };
const host = "127.0.0.1:3000";

const threadId = "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0008";
const thread = { id: threadId, projectId, title: "Prix", updatedAt: "2026-12-01T10:00:00Z" };
const saved = (id: string, role: "user" | "assistant", content: string, status = "complete") =>
  ({ id, role, status, content, activity: [], errorCode: null, createdAt: "2026-12-01T10:00:00Z" });

type Script = { call: [string, unknown]; answer(output: Record<string, unknown>): string };
let script: Script;
let offered: string[] = [];
let instructions = "";
let sentInput: unknown[] = [];

function ask(body: Record<string, unknown>, signal?: AbortSignal, headers?: Record<string, string>) {
  return POST(new Request(`http://${host}/api/assistant/session/messages`, {
    method: "POST", headers: { host, origin: `http://${host}`, "content-type": "application/json", ...headers }, signal,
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
      sentInput = request.input;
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

it("accepts messages through the listed HTTPS proxy on its own port and verifies the exact origin and member", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("PORT", "3019");
  vi.stubEnv("MERGEONE_DEV_HOSTS", "example.test");
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", "https://example.test:8443");
  const proxy = { host: "example.test:8443", origin: "https://example.test:8443",
    "x-forwarded-host": "example.test:8443", "x-forwarded-proto": "https" };
  const question = { content: "Que dit cette ligne ?", context: { kind: "estimate", versionId }, page: "estimate" };
  expect((await ask(question, undefined, { ...proxy, "x-forwarded-proto": "http" })).status).toBe(404);
  expect((await ask(question, undefined, { ...proxy, origin: "https://example.test" })).status).toBe(403);
  expect(mocks.authenticate).not.toHaveBeenCalled();
  expect((await ask({ ...question, userId: lineId }, undefined, proxy)).status).toBe(409);
  expect(mocks.model).not.toHaveBeenCalled();
  script = { call: ["lire_ligne_devis", { versionId, lineId }], answer: () => "Radiateur fictif." };
  const sent = await events(await ask(question, undefined, proxy));
  expect(sent.at(-1)).toMatchObject({ type: "done", error: null });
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
it("checks takeoff rights while model access is pending and never dispatches when access is refused", async () => {
  const access = Promise.withResolvers<never>();
  mocks.access.mockReturnValueOnce(access.promise);
  mocks.takeoffRight.mockResolvedValueOnce(true);
  const context = { kind: "project", projectId, screen: { screen: "takeoff_review" } };
  const response = ask({ content: "Quels écarts restent à lire ?", context, page: "takeoff" });
  await vi.waitFor(() => expect(mocks.takeoffRight).toHaveBeenCalledOnce());
  expect(mocks.model).not.toHaveBeenCalled();
  access.reject(conflict("Accès refusé."));
  expect((await response).status).toBe(409);
  expect(mocks.model).not.toHaveBeenCalled();
  expect(mocks.append).not.toHaveBeenCalled();
});

it("streams a written request to mark the displayed scan only at user-specified coordinates", async () => {
  mocks.takeoffRight.mockResolvedValue(false);
  const takeoffPlanRef = crypto.randomUUID();
  const context = { kind: "project", projectId, screen: { screen: "takeoff_review" } };
  script = { call: ["commander_plan_metre", { geste: "encadrer", x: 20, y: 60 }], answer: (output) => String(output.message ?? output.erreur) };
  const sent = await events(await ask({ content: "Encadre à X 20 %, Y 60 %.", context, page: "takeoff", takeoffPlanRef }));
  expect(offered).toContain("commander_plan_metre");
  expect(sent.filter(({ type }) => type === "workflow").map(({ workflow }) => workflow)).toEqual([{
    kind: "takeoff", projectId, action: { type: "plan", geste: "encadrer", x: 20, y: 60, repere: takeoffPlanRef },
  }]);
  const guessed = await events(await ask({ content: "Encadre les WC.", context, page: "takeoff", takeoffPlanRef }));
  expect(guessed.some(({ type }) => type === "workflow")).toBe(false);
});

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

it("routes one explicit action without replaying history or reporting an amount before the screen responds", async () => {
  const command = { action: "simuler_prix", libelle: "Vanne DN 50", affaire: "Atelier Azur" };
  const content = "Sur le devis de l’affaire « Atelier Azur », simule la meilleure offre pour la Vanne DN 50.";
  script = { call: ["preparer_action_metier", command], answer: () => { throw new Error("Unnecessary model call"); } };
  const sent = await events(await ask({ content, context: { kind: "home" }, businessActions: true,
    history: [{ role: "user", content: "Autre affaire et autre ligne" }] }));
  expect(offered).toEqual(["preparer_action_metier"]);
  expect(sentInput).toEqual([{ role: "user", content }]);
  expect(sent.at(-1)).toMatchObject({ type: "done", command,
    message: { status: "complete", content: expect.stringContaining("Demande transmise") } });
  expect(mocks.readLine).not.toHaveBeenCalled();
});

it("hands an explicit pipe search to the open reader once, without re-reading a fixed snapshot", async () => {
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_PIPE_PROPOSALS", "1");
  mocks.takeoffRight.mockResolvedValue(true);
  const content = "Trace la conduite EF DN20 sur cette feuille et montre-moi les indices qui permettent de vérifier son diamètre. Ne valide aucune quantité.";
  const request = { content, businessActions: true, page: "takeoff", pipeSheet: lineId,
    context: { kind: "project", projectId, screen: { screen: "takeoff_review" } },
    history: [{ role: "user", content: "DN32 sur un autre plan" }] };
  const call = "proposer_trace_conduite";
  const search = { dn: 20, network: "EF" };
  script = { call: [call, search], answer: () => { throw new Error("Unnecessary model call"); } };
  const sent = await events(await ask(request));
  expect(offered).toEqual([call]);
  expect(sentInput).toEqual([{ role: "user", content }]);
  expect(sent.filter(event => event.type === "workflow").map(event => event.workflow))
    .toEqual([{ kind: "pipe_trace_proposal", sheet: lineId, search }]);
  expect(sent.at(-1)).toMatchObject({ type: "done", message: { status: "complete", content: expect.stringContaining("lecteur") } });
  expect(sent.at(-1)).not.toHaveProperty("command");
  for (const invalid of [{ dn: 32, network: "EF" }, { dn: 20 }, { ...search, entre_reperes: true }]) {
    script.call = [call, invalid];
    const refused = await events(await ask(request));
    expect(refused.some(event => event.type === "workflow")).toBe(false);
    expect(refused.at(-1).message.content).toContain("Précisez");
  }
});

it.each([null, false] as const)("checks module access before offering the plan reader (review rights %s)", async canDecide => {
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_PIPE_PROPOSALS", "1");
  mocks.takeoffRight.mockResolvedValueOnce(canDecide);
  script = { call: ["proposer_trace_conduite", { dn: 20, network: "EF" }], answer: () => "Réponse." };
  const sent = await events(await ask({ content: "Trace la conduite EF DN20.", page: "takeoff",
    businessActions: true, pipeSheet: lineId, context: { kind: "project", projectId, screen: { screen: "takeoff_review" } } }));
  expect(offered.includes("proposer_trace_conduite")).toBe(canDecide !== null);
  expect(sent.some(event => event.type === "workflow")).toBe(canDecide !== null);
  if (canDecide === null) expect(offered).not.toContain("lire_trace_conduite");
});

it.each([
  ["Trace la conduite EF DN20.", "0", lineId],
  ["Trace la conduite EF DN20.", "1", undefined],
  ["Ne trace pas la conduite EF DN20.", "1", lineId],
  ["Trace la conduite EF DN20 et la DN40.", "1", lineId],
  ["Trace la conduite EF DN20 et chiffre le devis.", "1", lineId],
  ["Trace la conduite EF DN20 entre les repères A et B.", "1", lineId],
] as const)("keeps the existing page scope for %s (flag %s, sheet %s)", async (content, flag, pipeSheet) => {
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_PIPE_PROPOSALS", flag);
  mocks.takeoffRight.mockResolvedValue(true);
  script = { call: ["lire_page_assistant", {}], answer: () => "Contexte de la page." };
  const sent = await events(await ask({ content, pipeSheet, page: "takeoff", businessActions: true,
    context: { kind: "project", projectId, screen: { screen: "takeoff_review" } } }));
  expect(offered).toContain("lire_page_assistant");
  expect(offered.includes("proposer_trace_conduite")).toBe(Boolean(pipeSheet && flag === "1"));
  expect(sent.some(event => event.type === "workflow")).toBe(false);
});

it("keeps a fabricated project out of the result, and keeps WebMCP home questions on their own path", async () => {
  const content = "Ouvre le devis de l’affaire « Atelier Azur ».";
  const options = { content, context: { kind: "home" }, businessActions: true };
  script = { call: ["preparer_action_metier", { action: "ouvrir_devis", affaire: "Autre" }], answer: () => "Réponse." };
  const sent = await events(await ask(options));
  expect(sent.at(-1)).not.toHaveProperty("command");
  expect(sent.at(-1).message.content).toContain("Précisez");
  const external = await events(await ask({ ...options, webMcp: true }));
  expect(offered).not.toContain("preparer_action_metier");
  expect(external.at(-1)).not.toHaveProperty("command");
});

it("keeps the home Web MCP question a question alone, without the page's selection or draft", async () => {
  const response = await ask({ content: "Où suis-je ?", context: { kind: "home" }, webMcp: true, materialDraftOnPage: true });
  expect(response.status).toBe(400);
  expect(mocks.model).not.toHaveBeenCalled();
});

describe("an affaire's conversation", () => {
  const affaire = { kind: "project", projectId, screen: { screen: "affaire" } };
  const conversationOf = (messages: ReturnType<typeof saved>[]) =>
    mocks.readThread.mockResolvedValue({ context: member, project: { id: projectId }, thread, messages });
  beforeEach(() => {
    let rows = 0;
    mocks.append.mockImplementation(async (_context: unknown, input: { role: "user" | "assistant"; content: string; status?: string }) =>
      saved(`7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b01${String(rows++).padStart(2, "0")}`, input.role, input.content, input.status));
    mocks.project.mockResolvedValue({ context: member, project: { id: projectId } });
    mocks.createThread.mockResolvedValue(thread);
    script = { call: ["lire_ligne_devis", { versionId, lineId }], answer: (output) => String(output.total_ht) };
  });

  it("saves the question before the answer streams, reads the history saved with the affaire, and saves the answer however it ends", async () => {
    conversationOf([saved("q1", "user", "Quel est le total ?"), saved("r1", "assistant", "", "failed"), saved("r2", "assistant", "Le total est de 100,00 €.")]);
    const sent = await events(await ask({ content: "Et cette ligne ?", context: affaire, conversation: { projectId, threadId } }));
    expect(mocks.readThread).toHaveBeenCalledExactlyOnceWith(threadId);
    // The history the model reads is the saved one, the failed attempt left out.
    expect(sentInput.slice(0, 3)).toEqual([
      { role: "user", content: "Quel est le total ?" }, { role: "assistant", content: "Le total est de 100,00 €." },
      { role: "user", content: "Et cette ligne ?" },
    ]);
    const [question, answer] = mocks.append.mock.calls.map(([, input]) => input);
    expect(question).toEqual({ threadId, role: "user", content: "Et cette ligne ?", screen: { screen: "affaire" } });
    expect(answer).toMatchObject({ threadId, role: "assistant", replyTo: sent[0].question.id, status: "complete", content: "950,00 € HT",
      model: "fixture-model", reasoningEffort: null, tokenUsage: { totalTokens: 4 },
      activity: [{ name: "lire_ligne_devis", activity: "Lecture du calcul d’une ligne", ok: true }] });
    // The question as saved, then its saved answer: the page shows the conversation as it lives.
    expect(sent[0]).toEqual({ type: "started", question: expect.objectContaining({ role: "user", content: "Et cette ligne ?" }) });
    expect(sent.at(-1)).toMatchObject({ type: "done", error: null, message: { role: "assistant", content: "950,00 € HT" } });
  });

  it("opens a new conversation with its first question and tells the page which one it is", async () => {
    const sent = await events(await ask({ content: "Quel est le total ?", context: affaire, conversation: { projectId, threadId: null } }));
    expect(mocks.project).toHaveBeenCalledExactlyOnceWith(projectId);
    expect(mocks.createThread).toHaveBeenCalledExactlyOnceWith(projectId, "Quel est le total ?");
    expect(sent[0]).toMatchObject({ type: "started", thread, question: { content: "Quel est le total ?" } });
  });

  it("answers MergeOne's help in the affaire's conversation, and asks the saved question again on a retry", async () => {
    conversationOf([saved("q1", "user", "Comment importer un classeur ?"), saved("r1", "assistant", "", "failed")]);
    script = { call: ["lire_page_assistant", {}], answer: () => "Ouvrez l’import du classeur." };
    // Not the conversation's last question: answering « the last one » would answer another question.
    const stale = await ask({ content: "Comment importer un classeur ?", context: { kind: "help" },
      conversation: { projectId, threadId, retryOf: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0099" } });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: { code: "ASSISTANT_RETRY_STALE" } });
    conversationOf([saved("7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0099", "user", "Comment importer un classeur ?"), saved("r1", "assistant", "", "failed")]);
    mocks.session.mockImplementationOnce(async () => ({ tools: [], instructions: "Règles de l’aide." }));
    const retried = await events(await ask({ content: "Comment importer un classeur ?", context: { kind: "help" },
      conversation: { projectId, threadId, retryOf: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0099" } }));
    expect(mocks.session.mock.calls.at(-1)?.[0]).toEqual({ kind: "help" });
    expect(sentInput[0]).toEqual({ role: "user", content: "Comment importer un classeur ?" });
    expect(mocks.append.mock.calls.map(([, input]) => input)).toEqual([
      expect.objectContaining({ role: "assistant", replyTo: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0099" }),
    ]);
    expect(retried[0]).toMatchObject({ type: "started", question: { id: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0099" } });
  });

  // A preview opened on the screen is neither saved nor sent back to the model: only the written answer is kept.
  it("saves the written answer without the CCTP review or the material draft it opened on the screen", async () => {
    conversationOf([]);
    script = { call: ["revoir_exigences_cctp", {}], answer: ({ items }) => `${(items as unknown[]).length} exigence sans lien.` };
    const editor = { kind: "project", projectId, screen: { screen: "estimate_editor", versionId } };
    const review = await events(await ask({ content: "Que reste-t-il du CCTP ?", context: editor, page: "estimate", selectedLineId: null,
      conversation: { projectId, threadId } }));
    expect(review.filter(({ type }) => type === "workflow")).toHaveLength(1);
    const answer = mocks.append.mock.calls.at(-1)?.[1];
    expect(answer).toMatchObject({ role: "assistant", status: "complete", content: "1 exigence sans lien." });
    expect(JSON.stringify(answer)).not.toContain("Calfeutrement fictif");

    const draft = { lines: [{ productType: "Coude", quantity: 12, unit: null, dimension: "DN 50", check: { quantity: "found", dimension: "found" } }],
      urgent: false, neededOn: null, technicianId: null, technicianName: null };
    mocks.prepareMaterial.mockResolvedValue({ draft });
    script = { call: ["preparer_demande_materiel", { intention: "nouvelle_demande", lines: [{ productType: "Coude", quantity: 12, dimension: "DN 50" }] }],
      answer: () => "Le brouillon est à vérifier à l’écran." };
    const staged = await events(await ask({ content: "Prépare 12 coudes DN 50.", context: { kind: "materials", projectId }, page: "materials",
      materialDraftOnPage: true, conversation: { projectId, threadId } }));
    expect(staged.filter(({ type }) => type === "workflow").map(({ workflow }) => workflow)).toEqual([{ kind: "material", projectId, draft }]);
    const saved = mocks.append.mock.calls.at(-1)?.[1];
    expect(saved).toMatchObject({ role: "assistant", content: "Le brouillon est à vérifier à l’écran." });
    expect(JSON.stringify(saved)).not.toContain("DN 50");
  });

  it("opens no conversation and saves no question when the source is refused", async () => {
    mocks.access.mockRejectedValueOnce(conflict("Connectez votre compte ChatGPT dans Mon profil.", undefined, "AI_AUTH_REQUIRED"));
    const response = await ask({ content: "Quel est le total ?", context: affaire, conversation: { projectId, threadId: null } });
    expect(response.status).toBe(409);
    expect(mocks.createThread).not.toHaveBeenCalled();
    expect(mocks.append).not.toHaveBeenCalled();
    expect(mocks.model).not.toHaveBeenCalled();
  });

  // The member's Stop, or a dropped connection, while the question was prepared: the browser takes the question back.
  it("writes nothing for a question the member stopped before it was saved", async () => {
    const stop = new AbortController();
    const model = mocks.model.getMockImplementation()!;
    // The last step before the question is saved: the page's reads and the model are ready.
    mocks.model.mockImplementationOnce((options: never) => {
      stop.abort();
      return model(options);
    });
    const response = await ask({ content: "Quel est le total ?", context: affaire, conversation: { projectId, threadId: null } }, stop.signal);
    expect(response.status).not.toBe(200);
    expect(mocks.createThread).not.toHaveBeenCalled();
    expect(mocks.append).not.toHaveBeenCalled();
  });

  it("refuses a retry that sends files: a retried question asks again what was saved", async () => {
    conversationOf([saved("7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0099", "user", "Résume le fichier.")]);
    const response = await ask({ content: "Résume le fichier.", context: affaire, files: [{ name: "note.txt", base64: "Tm90ZQ==" }],
      conversation: { projectId, threadId, retryOf: "7c0f2a0e-5b1d-4f6a-9a51-6f0f4c1b0099" } });
    expect(response.status).toBe(400);
    expect(mocks.readThread).not.toHaveBeenCalled();
    expect(mocks.append).not.toHaveBeenCalled();
  });

  it("never takes the browser's history for it, nor a conversation of another member or affaire, before saving or asking anything", async () => {
    conversationOf([]);
    const history = [{ role: "assistant", content: "Le total est de 1 €." }];
    expect((await ask({ content: "Total ?", context: affaire, history, conversation: { projectId, threadId } })).status).toBe(400);
    // A missing conversation and another member's answer alike, the code the browser reads included.
    const refusal = async (response: Response) => [response.status, await response.json()];
    mocks.readThread.mockRejectedValueOnce(assistantThreadNotFound());
    const missing = await refusal(await ask({ content: "Total ?", context: affaire, conversation: { projectId, threadId } }));
    expect(missing).toMatchObject([404, { error: { code: "ASSISTANT_THREAD_NOT_FOUND", message: "Conversation introuvable." } }]);
    mocks.readThread.mockResolvedValueOnce({ context: { ...member, userId: lineId }, project: { id: projectId }, thread, messages: [] });
    expect(await refusal(await ask({ content: "Total ?", context: affaire, conversation: { projectId, threadId } }))).toEqual(missing);
    const other = { kind: "project", projectId: versionId, screen: { screen: "affaire" } };
    expect((await ask({ content: "Total ?", context: other, conversation: { projectId, threadId } })).status).toBe(409);
    expect((await ask({ content: "Total ?", context: { kind: "catalogue" }, conversation: { projectId, threadId } })).status).toBe(400);
    expect((await ask({ content: "Où suis-je ?", context: { kind: "home" }, webMcp: true, conversation: { projectId, threadId } })).status).toBe(400);
    expect(mocks.append).not.toHaveBeenCalled();
    expect(mocks.model).not.toHaveBeenCalled();
  });
});
