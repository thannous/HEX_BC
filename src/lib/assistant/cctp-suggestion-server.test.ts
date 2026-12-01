import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { cctpArbitrationHref } from "@/lib/assistant/cctp-suggestion";
import {
  CCTP_SUGGESTION_CALL_RESERVE_TOKENS, CCTP_SUGGESTION_MAX_LINES, CCTP_SUGGESTION_MAX_TOKENS_PER_MEMBER,
  CCTP_SUGGESTION_MAX_TOKENS_PER_REVIEW, resetCctpSuggestionBudgets, suggestAssistantCctpTreatment, uuidBefore,
} from "@/lib/assistant/cctp-suggestion-server";

const TENANT = "5a7c0000-0000-4000-8000-000000000001";
const USER = "5a7c0000-0000-4000-8000-000000000002";
const PROJECT = "5a7c0000-0000-4000-8000-000000000003";
const VERSION = "5a7c0000-0000-4000-8000-000000000004";
const REQUIREMENT = "5a7c0000-0000-4000-8000-0000000000a0";
const SECTION = "5a7c0000-0000-4000-8000-000000000010";
const lineId = (n: number) => `5a7c0000-0000-4000-8000-${String(1_000 + n).padStart(12, "0")}`;

const requirement = {
  id: REQUIREMENT, prescription: "Calorifuge des réseaux ECS : épaisseur 30 mm, classe 3.",
  citation: { copyId: "5a7c0000-0000-4000-8000-000000000020", page: 14, excerpt: "Les réseaux ECS sont calorifugés.", fileName: "CCTP lot 12.pdf" },
};
/** A line as the review's target read returns it: its quantity and hours are there, its price never is. */
const target = (n: number, title: string) => ({
  id: lineId(n), title, kind: "line", components: [],
  fact: { kind: "line", itemId: lineId(n), title, unit: "m", quantity: 120 + n, hours: 7.5, nature: "supply_and_labor",
    productId: null, parentId: SECTION },
});
type Call = { name: string; args: Record<string, unknown> };

/**
 * The member's client: each RPC answers from its name and arguments, and every call is recorded. An unexpected read
 * fails the test.
 */
function member(options: { lines?: number; titleLength?: number; version?: string; requirementRead?: () => { data: unknown; error: unknown } } = {}) {
  const calls: Call[] = [];
  const lines = Array.from({ length: options.lines ?? 2 }, (_, index) => index === 0 ? target(1, "Calorifuge ECS DN 50")
    : target(index + 1, `Tube cuivre ${index + 1}`.padEnd(options.titleLength ?? 0, " calorifugé")));
  const answer = (name: string, args: Record<string, unknown>) => {
    if (name === "read_assistant_cctp_requirements_to_arbitrate") {
      return options.requirementRead?.() ?? { data: { items: [requirement], nextAfterId: null, canDecide: true }, error: null };
    }
    if (name === "get_estimate_source_coverage_targets" && args.p_kind === "line") {
      const start = args.p_after_id ? lines.findIndex(({ id }) => id === args.p_after_id) + 1 : 0;
      const page = lines.slice(start, start + Number(args.p_limit));
      return { data: { items: page, nextAfterId: start + page.length < lines.length ? page.at(-1)!.id : null }, error: null };
    }
    if (name === "get_estimate_source_coverage_targets" && args.p_kind === "section") {
      return { data: { items: [{ id: SECTION, title: "Plomberie", kind: "section", fact: null, components: [] }], nextAfterId: null }, error: null };
    }
    throw new Error(`Unexpected RPC ${name}`);
  };
  const from = (table: string) => {
    expect(table).toBe("estimate_versions");
    const filters: Record<string, unknown> = {};
    const query = {
      select: () => query,
      eq: (column: string, value: unknown) => { filters[column] = value; return query; },
      maybeSingle: async () => {
        calls.push({ name: "estimate_versions", args: filters });
        return filters.id === (options.version ?? VERSION) && filters.tenant_id === TENANT ? { data: { project_id: PROJECT }, error: null } : { data: null, error: null };
      },
    };
    return query;
  };
  const supabase = {
    from,
    rpc(name: string, args: Record<string, unknown>) {
      calls.push({ name, args });
      const result = Promise.resolve().then(() => answer(name, args));
      return Object.assign(result, { abortSignal: () => result });
    },
  };
  return { context: { userId: USER, tenantId: TENANT, tenantRole: "engineer", supabase } as never, calls };
}

type Probabilities = Record<string, number>;
/** Decisions' answer: the most probable value of each question, with every probability as given. */
function decisions(treatments: Probabilities, lines: Probabilities = {}, usage = 3_000) {
  const answer = (name: string, probabilities: Probabilities) => {
    const [choice] = Object.entries(probabilities).sort(([, a], [, b]) => b - a)[0];
    return { name, type: "choice", choice, confidence: probabilities[choice],
      probabilities: Object.entries(probabilities).map(([value, probability]) => ({ value, probability })) };
  };
  return Response.json({ model: "gpt-6-luna", usage: { input_tokens: usage, output_tokens: 0, total_tokens: usage },
    answers: [answer("traitement", treatments), ...Object.keys(lines).length ? [answer("ligne", lines)] : []] });
}

const fetchMock = vi.fn<typeof fetch>();

/**
 * Decisions holding every answer until `release`, so that requests are in flight together. A call's usage is the size
 * of its request at 3.5 bytes a token, the ratio of a typical call (7 KB, about 2 000 tokens).
 */
function heldDecisions() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const usages: number[] = [];
  fetchMock.mockImplementation(async (_url, init) => {
    const usage = Math.ceil(Buffer.byteLength(String(init?.body)) / 3.5);
    usages.push(usage);
    await gate;
    return decisions({ excluded: 0.9, other_lot: 0.1 }, {}, usage);
  });
  return { release, usages, spent: () => usages.reduce((sum, usage) => sum + usage, 0) };
}
/** Sends `count` requests together on an estimate of `lines` lines with titles at their full length. */
function launchTogether(version: string, lines: number, count: number) {
  let settled = 0;
  const answers = Array.from({ length: count }, () => suggestAssistantCctpTreatment(
    member({ version, lines, titleLength: 200 }).context, version, REQUIREMENT).finally(() => { settled += 1; }));
  return { answers, settled: () => settled };
}
const estimateVersion = (n: number) => `5a7c0000-0000-4000-8000-${String(3_000 + n).padStart(12, "0")}`;
/** What each call sent to Decisions. */
const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as {
  input: { role: string; content: { type: string; data?: unknown; text?: string }[] }[];
  questions: { name: string; instructions: string; choices: { value: string }[] }[];
});
const evidenceOf = (body: ReturnType<typeof sent>[number]) =>
  body.input.find(({ role }) => role === "user")!.content.find(({ type }) => type === "input_json")!.data;

describe("suggested treatment of a CCTP requirement", () => {
  beforeEach(() => {
    resetCctpSuggestionBudgets();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("MERGEONE_OPENAI_DECISIONS", "1");
    vi.stubEnv("OPENAI_DECISIONS_API_KEY", "decisions-fictive");
    vi.stubEnv("MERGEONE_ASSISTANT_CCTP_DECISIONS", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("sends the requirement, its excerpt and the line titles with their section, and no price, amount or quantity", async () => {
    fetchMock.mockResolvedValueOnce(decisions({ priced: 0.82, included: 0.11, other_lot: 0.05, excluded: 0.02 }, { l1: 0.9, l2: 0.06, aucune: 0.04 }));
    const { context, calls } = member();
    await suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT);
    const [body] = sent();
    expect(evidenceOf(body)).toEqual({
      tache: "arbitrage_exigence_cctp",
      exigence: { prescription: requirement.prescription, extrait: requirement.citation.excerpt },
      lignes: [
        { choix: "l1", designation: "Calorifuge ECS DN 50", section: "Plomberie" },
        { choix: "l2", designation: "Tube cuivre 2", section: "Plomberie" },
      ],
    });
    // The requirement's words travel as evidence only, never inside a question.
    expect(body.questions.map(({ name, choices }) => [name, choices.map(({ value }) => value)])).toEqual([
      ["traitement", ["priced", "included", "excluded", "other_lot", "provisional", "unresolved"]],
      ["ligne", ["l1", "l2", "aucune"]],
    ]);
    expect(JSON.stringify(body.questions)).not.toContain("ECS");
    // The requirement is read again by the member, exactly that one: the page's words are never trusted.
    expect(calls[0]).toEqual({ name: "read_assistant_cctp_requirements_to_arbitrate",
      args: { p_version_id: VERSION, p_limit: 1, p_after_id: uuidBefore(REQUIREMENT) } });
  });

  it("returns the probabilities Decisions gave, the proposal first, and links the preselection to the review", async () => {
    fetchMock.mockResolvedValueOnce(decisions({ priced: 0.82, included: 0.11, other_lot: 0.05, excluded: 0.02 }, { l1: 0.9, l2: 0.06, aucune: 0.04 }));
    const suggestion = await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT);
    expect(suggestion).toEqual({
      status: "suggested",
      treatments: [{ treatment: "priced", probability: 0.82 }, { treatment: "included", probability: 0.11 }, { treatment: "other_lot", probability: 0.05 }],
      line: { id: lineId(1), title: "Calorifuge ECS DN 50", probability: 0.9 }, preselection: true, note: null,
    });
    expect(cctpArbitrationHref(VERSION, REQUIREMENT, suggestion)).toBe(`/dashboard/estimates/${VERSION}/source-review/requirements`
      + `?requirementId=${REQUIREMENT}&treatment=priced&targetKind=line&targetId=${lineId(1)}`);
  });

  it.each([
    ["the treatment under the threshold", { priced: 0.79, included: 0.21 }, { l1: 0.95, aucune: 0.05 }, false],
    ["the line under the threshold", { priced: 0.8, included: 0.2 }, { l1: 0.79, aucune: 0.21 }, false],
    ["both at the threshold", { priced: 0.8, included: 0.2 }, { l1: 0.8, aucune: 0.2 }, true],
    ["a treatment without a line, at the threshold", { excluded: 0.8, other_lot: 0.2 }, {}, true],
    ["« À arbitrer », however probable", { unresolved: 0.95, priced: 0.05 }, {}, false],
  ] as const)("preselects with %s: %s", async (_case, treatments, lines, preselection) => {
    fetchMock.mockResolvedValueOnce(decisions(treatments, lines));
    const suggestion = await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT);
    expect(suggestion).toMatchObject({ status: "suggested", preselection });
    const href = cctpArbitrationHref(VERSION, REQUIREMENT, suggestion);
    expect(new URL(href, "https://example.test").searchParams.has("treatment")).toBe(preselection);
  });

  it(`asks no line beyond ${CCTP_SUGGESTION_MAX_LINES} lines and says so`, async () => {
    fetchMock.mockResolvedValueOnce(decisions({ priced: 0.9, included: 0.1 }));
    const { context, calls } = member({ lines: CCTP_SUGGESTION_MAX_LINES + 1 });
    const suggestion = await suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT);
    expect(sent()[0].questions.map(({ name }) => name)).toEqual(["traitement"]);
    expect(evidenceOf(sent()[0])).not.toHaveProperty("lignes");
    expect(suggestion).toMatchObject({ status: "suggested", line: null, preselection: false,
      note: `Le devis compte plus de ${CCTP_SUGGESTION_MAX_LINES} lignes : la ligne candidate n’est pas proposée.` });
    expect(calls.filter(({ name }) => name === "get_estimate_source_coverage_targets").map(({ args }) => args.p_kind)).toEqual(["line", "line", "line"]);
  });

  it.each([
    ["without its own opt-in", { MERGEONE_ASSISTANT_CCTP_DECISIONS: "" }, "Suggestion désactivée."],
    ["with Decisions switched off", { MERGEONE_OPENAI_DECISIONS: "0" }, "Suggestion désactivée."],
    ["without the Decisions key", { OPENAI_DECISIONS_API_KEY: "" }, "Suggestion non configurée sur ce serveur."],
  ])("reads and sends nothing %s", async (_case, environment, reason) => {
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
    const { context, calls } = member();
    expect(await suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT)).toEqual({ status: "none", reason });
    expect(calls).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("answers without a suggestion when Decisions fails or refuses", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    expect(await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).toEqual({
      status: "none", reason: "Decisions n’a pas répondu. La préparation reste disponible sans classement assisté.", retry: true });
    fetchMock.mockResolvedValueOnce(Response.json({ model: "gpt-6-luna", usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 },
      answers: [{ name: "traitement", type: "refusal" }, { name: "ligne", type: "refusal" }] }));
    expect(await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).toEqual({
      status: "none", reason: "Decisions n’a pas proposé de traitement pour cette exigence." });
  });

  it.each([
    ["refused", [{ name: "ligne", type: "refusal" }]],
    ["missing", []],
  ])("keeps the treatment and preselects nothing when the line is %s", async (_case, lineAnswers) => {
    fetchMock.mockResolvedValueOnce(Response.json({ model: "gpt-6-luna", usage: { input_tokens: 2_000, output_tokens: 0, total_tokens: 2_000 },
      answers: [{ name: "traitement", type: "choice", choice: "priced", confidence: 0.9,
        probabilities: [{ value: "priced", probability: 0.9 }, { value: "included", probability: 0.1 }] }, ...lineAnswers] }));
    const suggestion = await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT);
    expect(suggestion).toEqual({
      status: "suggested", treatments: [{ treatment: "priced", probability: 0.9 }, { treatment: "included", probability: 0.1 }],
      line: null, preselection: false, note: "Decisions n’a pas proposé de ligne.",
    });
    expect(cctpArbitrationHref(VERSION, REQUIREMENT, suggestion)).toBe(`/dashboard/estimates/${VERSION}/source-review/requirements?requirementId=${REQUIREMENT}`);
  });

  it("refuses a requirement the member's read does not return for this estimate, before any call", async () => {
    const elsewhere = { ...requirement, id: "5a7c0000-0000-4000-8000-0000000000a1" };
    const { context } = member({ requirementRead: () => ({ data: { items: [elsewhere], nextAfterId: null, canDecide: true }, error: null }) });
    await expect(suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT)).rejects.toThrow("Cette exigence n’est plus à arbitrer dans ce devis.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("suggests nothing to a member who cannot arbitrate, before reading the lines or calling Decisions", async () => {
    const { context, calls } = member({ requirementRead: () => ({ data: { items: [requirement], nextAfterId: null, canDecide: false }, error: null }) });
    expect(await suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT)).toEqual({
      status: "none", reason: "Vous ne pouvez pas arbitrer cette exigence : aucune suggestion n’est demandée." });
    expect(calls.map(({ name }) => name)).toEqual(["read_assistant_cctp_requirements_to_arbitrate"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a member without the right to read the review, before any call", async () => {
    const { context, calls } = member({ requirementRead: () => ({ data: null, error: { code: "42501", message: "SOURCE_COVERAGE_ACCESS_DENIED" } }) });
    await expect(suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT)).rejects.toMatchObject({ status: 403 });
    expect(calls.map(({ name }) => name)).toEqual(["read_assistant_cctp_requirements_to_arbitrate"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stops a review at 500 000 tokens, before the member's ceiling", async () => {
    fetchMock.mockImplementation(async () => decisions({ excluded: 0.9, other_lot: 0.1 }, {}, 2_000));
    let answer;
    while ((answer = await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).status === "suggested") { /* next requirement */ }
    expect(answer).toEqual({ status: "none", reason: "Le plafond de suggestions de cette revue est atteint." });
    // Typical calls of 2 000 tokens, each admitted while the tokens spent and its 6 000-token reserve fit in 500 000.
    expect(fetchMock).toHaveBeenCalledTimes((500_000 - 6_000) / 2_000 + 1);
  });

  it("lets a review of 30 requirements on a typical estimate run to its end", async () => {
    fetchMock.mockImplementation(async () => decisions({ excluded: 0.9, other_lot: 0.1 }, {}, 2_000));
    for (let index = 0; index < 30; index += 1) {
      expect(await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).toMatchObject({ status: "suggested" });
    }
    expect(fetchMock).toHaveBeenCalledTimes(30);
  });

  it("counts a failed or timed-out call at its whole reserve", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
    const answers = [];
    const calls = Math.floor(CCTP_SUGGESTION_MAX_TOKENS_PER_REVIEW / CCTP_SUGGESTION_CALL_RESERVE_TOKENS);
    for (let index = 0; index <= calls; index += 1) answers.push(await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT));
    expect(fetchMock).toHaveBeenCalledTimes(calls);
    expect(answers.at(calls)).toEqual({ status: "none", reason: "Le plafond de suggestions de cette revue est atteint." });
  });

  it("keeps no reservation for a request interrupted before its call", async () => {
    const calls = Math.floor(CCTP_SUGGESTION_MAX_TOKENS_PER_REVIEW / CCTP_SUGGESTION_CALL_RESERVE_TOKENS);
    for (let index = 0; index < calls; index += 1) {
      await expect(suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT, AbortSignal.abort())).rejects.toThrow();
    }
    fetchMock.mockResolvedValueOnce(decisions({ excluded: 0.9, other_lot: 0.1 }));
    expect(await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).toMatchObject({ status: "suggested" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("caps one member in one company across all their estimates", async () => {
    const usage = 100_000;
    fetchMock.mockImplementation(async () => decisions({ excluded: 0.9, other_lot: 0.1 }, {}, usage));
    const version = (n: number) => `5a7c0000-0000-4000-8000-${String(2_000 + n).padStart(12, "0")}`;
    const answers = [];
    for (let n = 0; n < 8; n += 1) answers.push(await suggestAssistantCctpTreatment(member({ version: version(n) }).context, version(n), REQUIREMENT));
    // Each estimate's review stays under its own ceiling; the member's ceiling stops them.
    const allowed = (CCTP_SUGGESTION_MAX_TOKENS_PER_MEMBER - usage) / usage + 1;
    expect(fetchMock).toHaveBeenCalledTimes(allowed);
    expect(answers.at(allowed)).toEqual({ status: "none", reason: "Votre plafond de suggestions dans cette entreprise est atteint." });
  });

  it("keeps 30 requests sent together on a 254-line estimate within the review's ceiling", async () => {
    const held = heldDecisions();
    const burst = launchTogether(VERSION, CCTP_SUGGESTION_MAX_LINES, 30);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length + burst.settled()).toBe(30));
    held.release();
    const answers = await Promise.all(burst.answers);

    expect(held.usages.length).toBeGreaterThan(0);
    expect(held.spent()).toBeLessThanOrEqual(CCTP_SUGGESTION_MAX_TOKENS_PER_REVIEW);
    expect(answers.filter(({ status }) => status === "suggested")).toHaveLength(held.usages.length);
    expect(answers.find(({ status }) => status === "none")).toEqual({ status: "none", reason: "Le plafond de suggestions de cette revue est atteint." });
  });

  it("keeps requests sent together on several estimates within the member's ceiling, smaller ones after larger ones", async () => {
    const held = heldDecisions();
    const large = Array.from({ length: 6 }, (_, n) => launchTogether(estimateVersion(n), CCTP_SUGGESTION_MAX_LINES, 30));
    await vi.waitFor(() => expect(fetchMock.mock.calls.length + large.reduce((sum, burst) => sum + burst.settled(), 0)).toBe(180));
    // While the large ones are in flight, smaller estimates ask too.
    const smaller = Array.from({ length: 4 }, (_, n) => launchTogether(estimateVersion(10 + n), 80, 30));
    const settled = () => [...large, ...smaller].reduce((sum, burst) => sum + burst.settled(), 0);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length + settled()).toBe(300));
    held.release();
    const answers = await Promise.all([...large, ...smaller].flatMap(({ answers: burst }) => burst));

    expect(held.usages.length).toBeGreaterThan(0);
    expect(held.spent()).toBeLessThanOrEqual(CCTP_SUGGESTION_MAX_TOKENS_PER_MEMBER);
    expect(answers).toContainEqual({ status: "none", reason: "Votre plafond de suggestions dans cette entreprise est atteint." });
  });

  it("no longer counts a call at its estimate once it is answered", async () => {
    fetchMock.mockResolvedValueOnce(decisions({ excluded: 0.9, other_lot: 0.1 }, {}, 1_000));
    await suggestAssistantCctpTreatment(member({ lines: CCTP_SUGGESTION_MAX_LINES, titleLength: 200 }).context, VERSION, REQUIREMENT);
    fetchMock.mockImplementation(async () => decisions({ excluded: 0.9, other_lot: 0.1 }, {}, 2_000));
    let typical = 0;
    while ((await suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).status === "suggested") typical += 1;
    // Refused only once the tokens spent leave less than one reserve.
    expect(1_000 + 2_000 * typical + CCTP_SUGGESTION_CALL_RESERVE_TOKENS).toBeGreaterThan(CCTP_SUGGESTION_MAX_TOKENS_PER_REVIEW);
  });

  it("counts a failed call on a large estimate at its estimated size", async () => {
    fetchMock.mockRejectedValue(new DOMException("The operation timed out.", "TimeoutError"));
    const failed = [];
    do {
      failed.push(await suggestAssistantCctpTreatment(member({ lines: CCTP_SUGGESTION_MAX_LINES, titleLength: 200 }).context, VERSION, REQUIREMENT));
      // A failed call answers « retry »; the ceiling's refusal does not.
    } while ("retry" in failed.at(-1)! && failed.length < 200);
    // A failed call may have been billed at its real size: the calls sent stay within the review's ceiling at that size.
    const size = Math.ceil(Buffer.byteLength(String(fetchMock.mock.calls[0][1]?.body)) / 3.5);
    expect(fetchMock.mock.calls.length * size).toBeLessThanOrEqual(CCTP_SUGGESTION_MAX_TOKENS_PER_REVIEW);
    expect(failed.at(-1)).toEqual({ status: "none", reason: "Le plafond de suggestions de cette revue est atteint." });
  });
});
