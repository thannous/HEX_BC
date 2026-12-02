import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { suggestAssistantCctpFromPage } from "@/app/dashboard/_actions/assistant-workflows";
import { cctpArbitrationHref } from "@/lib/assistant/cctp-suggestion";
import { CCTP_SUGGESTION_MAX_LINES, suggestAssistantCctpTreatment, uuidBefore } from "@/lib/assistant/cctp-suggestion-server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

vi.mock("next/headers", async (importOriginal) => ({
  ...await importOriginal<typeof import("next/headers")>(),
  headers: async () => new Headers({ host: "127.0.0.1:3000" }),
}));
vi.mock("@/lib/auth/tenant-context", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/tenant-context")>(),
  getAuthenticatedContext: vi.fn(),
}));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

const TENANT = "5a7c0000-0000-4000-8000-000000000001";
const USER = "5a7c0000-0000-4000-8000-000000000002";
const PROJECT = "5a7c0000-0000-4000-8000-000000000003";
const VERSION = "5a7c0000-0000-4000-8000-000000000004";
const REQUIREMENT = "5a7c0000-0000-4000-8000-0000000000a0";
const RESERVATION = "5a7c0000-0000-4000-8000-000000000005";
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
      const items = args.p_version_id === (options.version ?? VERSION) ? [requirement] : [];
      return options.requirementRead?.() ?? { data: { items, nextAfterId: null, canDecide: true }, error: null };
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

const admitted = { data: { status: "reserved", reservation_id: RESERVATION }, error: null };
const reserve = vi.fn<() => Promise<{ data: unknown; error: unknown }>>();
const settle = vi.fn<() => Promise<{ data: boolean; error: null }>>();
const expectedReservation = (tokens: number) => ({
  p_tenant_id: TENANT,
  p_user_id: USER,
  p_usage_key: "assistant_cctp",
  p_scope_id: VERSION,
  p_reserved_tokens: tokens,
  p_scope_limit: 500_000,
  p_member_limit: 600_000,
});
const privilegedRpc = vi.fn((name: string, args: Record<string, unknown>) => {
  if (name === "reserve_decisions_budget") {
    expect(args).toEqual(expectedReservation(Number(args.p_reserved_tokens)));
    return { abortSignal: reserve };
  }
  if (name === "settle_decisions_budget") {
    expect(args.p_reservation_id).toBe(RESERVATION);
    return { abortSignal: settle };
  }
  throw new Error(`Unexpected privileged RPC ${name}`);
});

function expectNoPaidCall() {
  expect(createServiceRoleClient).not.toHaveBeenCalled();
  expect(privilegedRpc).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
}

/** What each call sent to Decisions. */
const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as {
  input: { role: string; content: { type: string; data?: unknown; text?: string }[] }[];
  questions: { name: string; instructions: string; choices: { value: string }[] }[];
});
const evidenceOf = (body: ReturnType<typeof sent>[number]) =>
  body.input.find(({ role }) => role === "user")!.content.find(({ type }) => type === "input_json")!.data;

describe("suggested treatment of a CCTP requirement", () => {
  beforeEach(() => {
    vi.mocked(createServiceRoleClient).mockReset().mockReturnValue({ rpc: privilegedRpc } as never);
    vi.mocked(getAuthenticatedContext).mockReset();
    privilegedRpc.mockClear();
    reserve.mockReset().mockResolvedValue(admitted);
    settle.mockReset().mockResolvedValue({ data: true, error: null });
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("MERGEONE_ASSISTANT", "1");
    vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
    vi.stubEnv("MERGEONE_DEV_SUPABASE_TARGET", "local");
    vi.stubEnv("PORT", "3000");
    vi.stubEnv("CI", "");
    vi.stubEnv("VERCEL", "");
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
    reserve.mockImplementationOnce(async () => {
      expect(calls.map(({ name }) => name)).toEqual([
        "read_assistant_cctp_requirements_to_arbitrate", "estimate_versions",
        "get_estimate_source_coverage_targets", "get_estimate_source_coverage_targets",
      ]);
      return admitted;
    });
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
    expect(privilegedRpc).toHaveBeenNthCalledWith(1, "reserve_decisions_budget", expectedReservation(6_000));
    expect(reserve.mock.invocationCallOrder[0]).toBeLessThan(fetchMock.mock.invocationCallOrder[0]);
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
    expectNoPaidCall();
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
    expect(privilegedRpc.mock.calls.slice(1)).toEqual([["settle_decisions_budget", {
      p_reservation_id: RESERVATION, p_consumed_tokens: 2_000,
    }]]);
  });

  it("refuses a requirement the member's read does not return for this estimate, before any call", async () => {
    const elsewhere = { ...requirement, id: "5a7c0000-0000-4000-8000-0000000000a1" };
    const { context } = member({ requirementRead: () => ({ data: { items: [elsewhere], nextAfterId: null, canDecide: true }, error: null }) });
    await expect(suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT)).rejects.toThrow("Cette exigence n’est plus à arbitrer dans ce devis.");
    expectNoPaidCall();
  });

  it("suggests nothing to a member who cannot arbitrate, before reading the lines or calling Decisions", async () => {
    const { context, calls } = member({ requirementRead: () => ({ data: { items: [requirement], nextAfterId: null, canDecide: false }, error: null }) });
    expect(await suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT)).toEqual({
      status: "none", reason: "Vous ne pouvez pas arbitrer cette exigence : aucune suggestion n’est demandée." });
    expect(calls.map(({ name }) => name)).toEqual(["read_assistant_cctp_requirements_to_arbitrate"]);
    expectNoPaidCall();
  });

  it("refuses a member without the right to read the review, before any call", async () => {
    const { context, calls } = member({ requirementRead: () => ({ data: null, error: { code: "42501", message: "SOURCE_COVERAGE_ACCESS_DENIED" } }) });
    await expect(suggestAssistantCctpTreatment(context, VERSION, REQUIREMENT)).rejects.toMatchObject({ status: 403 });
    expect(calls.map(({ name }) => name)).toEqual(["read_assistant_cctp_requirements_to_arbitrate"]);
    expectNoPaidCall();
  });

  it("rejects a foreign estimate before making any privileged call", async () => {
    const { context } = member();
    await expect(suggestAssistantCctpTreatment(context, PROJECT, REQUIREMENT)).rejects.toThrow("Cette exigence n’est plus à arbitrer dans ce devis.");
    expectNoPaidCall();
  });

  it.each([
    { userId: PROJECT, tenantId: TENANT },
    { userId: USER, tenantId: PROJECT },
  ])("rejects the request's forged identity before any member read or privileged call", async (owner) => {
    const { context, calls } = member();
    vi.mocked(getAuthenticatedContext).mockResolvedValue(context);
    await expect(suggestAssistantCctpFromPage(owner, VERSION, REQUIREMENT)).resolves.toEqual({
      ok: false, message: "La session active a changé. Actualisez la page.",
    });
    expect(calls).toEqual([]);
    expectNoPaidCall();
  });

  it.each([
    ["scope_limit", "Le plafond estimatif de suggestions de cette revue est atteint."],
    ["member_limit", "Votre plafond estimatif de suggestions dans cette entreprise est atteint."],
  ])("returns a readable refusal on %s and never calls Decisions", async (status, reason) => {
    reserve.mockResolvedValueOnce({ data: { status }, error: null });
    await expect(suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).resolves.toEqual({ status: "none", reason });
    expect(privilegedRpc).toHaveBeenCalledExactlyOnceWith("reserve_decisions_budget", expectedReservation(6_000));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["database unavailable", "service-role key missing"])("fails closed when the %s", async (failure) => {
    if (failure === "database unavailable") reserve.mockRejectedValueOnce(new Error("private diagnostic"));
    else vi.mocked(createServiceRoleClient).mockImplementationOnce(() => { throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY."); });

    await expect(suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).resolves.toEqual({
      status: "none", reason: "Le plafond de jetons Decisions est indisponible. Réessayez plus tard.",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();
  });

  it("uses the current call's estimate above the 6 000-token floor and settles its actual usage once", async () => {
    fetchMock.mockResolvedValueOnce(decisions({ excluded: 0.9, other_lot: 0.1 }, {}, 50_000));
    await expect(suggestAssistantCctpTreatment(member({ lines: 254, titleLength: 200 }).context, VERSION, REQUIREMENT))
      .resolves.toMatchObject({ status: "suggested" });
    const [body] = sent();
    const developer = body.input.find(({ role }) => role === "developer")!.content[0].text;
    const estimate = Math.ceil(Buffer.byteLength(JSON.stringify({ evidence: evidenceOf(body), questions: body.questions, developer }), "utf8") / 3) + 2_000;
    expect(estimate).toBeGreaterThan(6_000);
    expect(privilegedRpc.mock.calls).toEqual([
      ["reserve_decisions_budget", expectedReservation(estimate)],
      ["settle_decisions_budget", { p_reservation_id: RESERVATION, p_consumed_tokens: 50_000 }],
    ]);
  });

  it("waits for settlement before returning the suggestion", async () => {
    let finish!: (value: { data: boolean; error: null }) => void;
    settle.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    fetchMock.mockResolvedValueOnce(decisions({ excluded: 0.9, other_lot: 0.1 }));
    let returned = false;
    const suggestion = suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)
      .then((result) => { returned = true; return result; });
    await vi.waitFor(() => expect(settle).toHaveBeenCalledOnce());
    expect(returned).toBe(false);
    finish({ data: true, error: null });
    await expect(suggestion).resolves.toMatchObject({ status: "suggested" });
  });

  it("leaves the full reserve charged after Decisions times out", async () => {
    fetchMock.mockRejectedValueOnce(new DOMException("The operation timed out.", "TimeoutError"));
    await expect(suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT)).resolves.toMatchObject({ status: "none", retry: true });
    expect(privilegedRpc.mock.calls.slice(1)).toEqual([["settle_decisions_budget", { p_reservation_id: RESERVATION }]]);
  });

  it("never creates a privileged client for a request interrupted before reserving", async () => {
    await expect(suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT, AbortSignal.abort())).rejects.toThrow();
    expectNoPaidCall();
  });

  it("settles the reserve and skips Decisions if interrupted while reserving", async () => {
    const controller = new AbortController();
    reserve.mockImplementationOnce(async () => { controller.abort(); return admitted; });
    await expect(suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT, controller.signal)).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(privilegedRpc.mock.calls.slice(1)).toEqual([["settle_decisions_budget", { p_reservation_id: RESERVATION }]]);
  });

  it("settles known usage once when interrupted after the provider response", async () => {
    const controller = new AbortController();
    const response = decisions({ excluded: 0.9, other_lot: 0.1 }, {}, 50_000);
    const readResponse = response.json.bind(response);
    vi.spyOn(response, "json").mockImplementation(async () => {
      const payload = await readResponse();
      controller.abort();
      return payload;
    });
    fetchMock.mockResolvedValueOnce(response);

    await expect(suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT, controller.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(privilegedRpc.mock.calls).toEqual([
      ["reserve_decisions_budget", expectedReservation(6_000)],
      ["settle_decisions_budget", { p_reservation_id: RESERVATION, p_consumed_tokens: 50_000 }],
    ]);
  });

  it("aborts an in-flight provider call and settles its reserve once", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementationOnce(async (_url, init) => {
      controller.abort();
      init?.signal?.throwIfAborted();
      return decisions({ excluded: 0.9, other_lot: 0.1 });
    });
    await expect(suggestAssistantCctpTreatment(member().context, VERSION, REQUIREMENT, controller.signal)).rejects.toThrow();
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(privilegedRpc.mock.calls.slice(1)).toEqual([["settle_decisions_budget", { p_reservation_id: RESERVATION }]]);
  });
});
