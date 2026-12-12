vi.mock("next/headers", () => ({ headers: vi.fn().mockResolvedValue(new Headers({ host: "127.0.0.1:3000" })) }));
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";

vi.mock("@/lib/ai/chatgpt-local-store", () => ({ readChatGptStore: vi.fn(), getChatGptHostId: vi.fn().mockResolvedValue("urn:uuid:host") }));
vi.mock("@/lib/ai/chatgpt-local-auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai/chatgpt-local-auth")>(),
  getLocalChatGptCredential: vi.fn().mockResolvedValue({ accessToken: "fictional-credential", profileId: "profile",
    model: "chosen-model", reasoningEffort: null, authorizationId: "connexion" }),
}));
vi.mock("@/lib/ai/chatgpt-local-inference", () => ({ callLocalChatGptStructured: vi.fn(), LocalChatGptConnectionWithdrawnError: class extends Error {} }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
import { readChatGptStore, getChatGptHostId } from "@/lib/ai/chatgpt-local-store";
import { callLocalChatGptStructured } from "@/lib/ai/chatgpt-local-inference";
import { assertLocalTakeoffResumeReady, compareTakeoffSelection, getTakeoffExecutionSelection, parseTakeoffProvider, resolveLocalTakeoffProvider } from "@/lib/ai/chatgpt-takeoff";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";

// A job's confirmation pins the subscription it runs on, the connection's authorization included.
const pinned = (model: string, reasoningEffort: string | null = null) => ({ confirmed_by: "creator", execution_selection: {
  hostId: "urn:uuid:host", profileId: "profile", model, reasoningEffort, authorizationId: "connexion" } });
const job = { id: "job", tenant_id: "tenant", project_id: "project", created_by: "creator", execution_provider: "chatgpt_local", execution_host_id: "urn:uuid:host",
  preparation_snapshot: pinned("chosen-model") } as TakeoffJobProcessingRow;
// The creator's membership, then the job's affaire, as the per-call check reads them.
const maybeSingle = vi.fn();
const projectSingle = vi.fn();
const eq = vi.fn();
const select = vi.fn();
const client = { from: vi.fn() };
const options = { prompt: "Extract", schema: z.object({ quantity: z.number() }) };
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("CI", ""); vi.stubEnv("VERCEL", ""); vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
  const query = { select, eq, maybeSingle };
  const projectQuery = { select: () => projectQuery, eq: (...args: unknown[]) => { eq(...args); return projectQuery; }, maybeSingle: projectSingle };
  client.from.mockImplementation((table: string) => table === "estimate_projects" ? projectQuery : query);
  select.mockReturnValue(query); eq.mockReturnValue(query);
  maybeSingle.mockResolvedValue({ data: { user_id: "creator", role: "engineer" }, error: null });
  projectSingle.mockResolvedValue({ data: { user_id: "creator", is_archived: false }, error: null });
  vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: "profile", profiles: [{ id: "profile", accessToken: "fixture-access", refreshToken: "fixture-refresh", scopes: ["chatgpt.tokens.use.direct"], authorizationId: "connexion", model: "chosen-model" }] } as never);
  vi.mocked(callLocalChatGptStructured).mockResolvedValue({ data: { quantity: 12 } } as never);
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("binds the plan to the persisted creator and active job tenant, rechecking access per call", async () => {
  const provider = await resolveLocalTakeoffProvider(client as never, job);
  expect(provider?.model).toBe("chosen-model");
  expect(await provider!.call(options)).toMatchObject({ data: { quantity: 12 } });
  expect(readChatGptStore).toHaveBeenCalledWith({ userId: "creator", tenantId: "tenant" });
  expect(eq.mock.calls).toEqual(expect.arrayContaining([["user_id", "creator"], ["tenant_id", "tenant"], ["tenants.is_active", true]]));
  expect(maybeSingle).toHaveBeenCalledTimes(2);
  expect(callLocalChatGptStructured).toHaveBeenCalledWith({ userId: "creator", tenantId: "tenant" }, options, { profileId: "profile", model: "chosen-model", reasoningEffort: null, authorizationId: "connexion" });
});
it("reserves each paid call in the job's ledger, a reading of the PDF or a question on its vector groups, and settles it", async () => {
  const ledger = { beforePaidCall: vi.fn(async (branch: string) => ({ key: branch, reserved: true })), recordPaidUsage: vi.fn(async () => undefined),
    recordUnknownUsage: vi.fn(async () => undefined) };
  vi.mocked(callLocalChatGptStructured).mockImplementation(async (_owner, _options, selection) => {
    const paid = await selection?.beforeSend?.();
    await selection?.onUsage?.({ totalTokens: 42, costCents: 0, trusted: true }, paid);
    return { data: { quantity: 12 } } as never;
  });
  const provider = await resolveLocalTakeoffProvider(client as never, { ...job, launch_request_id: "request" }, { ledger });
  await provider.call(options);
  expect(ledger.beforePaidCall).toHaveBeenCalledWith("pdf");
  expect(ledger.recordPaidUsage).toHaveBeenCalledWith({ key: "pdf", reserved: true }, { totalTokens: 42, costCents: 0, trusted: true });
  // The vector reading's questions pin the same profile and are reserved as such.
  expect(provider.groupsSelection).toMatchObject({ profileId: "profile", model: "chosen-model", authorizationId: "connexion" });
  await expect(provider.groupsSelection?.beforeSend?.()).resolves.toEqual({ key: "vector_group", reserved: true });
  await provider.groupsSelection?.onUnknownUsage?.({ key: "vector_group", reserved: true });
  expect(ledger.recordUnknownUsage).toHaveBeenCalledWith({ key: "vector_group", reserved: true });
});
it.each([
  ["pinned before authorizations existed", { confirmed_by: "creator", execution_selection: {
    hostId: "urn:uuid:host", profileId: "profile", model: "chosen-model", reasoningEffort: null } }],
  ["with no pinned selection", null],
])("refuses a job %s with the revocation reason, never adopting the current connection", async (_case, snapshot) => {
  await expect(resolveLocalTakeoffProvider(client as never, { ...job, preparation_snapshot: snapshot }))
    .rejects.toMatchObject({ code: "AI_PROVIDER", retryable: false, message: expect.stringContaining("connexion ChatGPT a été retirée") });
  expect(callLocalChatGptStructured).not.toHaveBeenCalled();
});
it("compares a pin without an authorization as withdrawn", () => {
  expect(compareTakeoffSelection({ hostId: "urn:uuid:host", profileId: "profile", model: "chosen-model", reasoningEffort: null },
    { hostId: "urn:uuid:host", profileId: "profile", model: "chosen-model", reasoningEffort: null, authorizationId: "connexion" })).toBe("withdrawn");
});
it("pins selected reasoning effort with the model on every takeoff chunk", async () => {
  vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: "profile", profiles: [{ id: "profile", accessToken: "fixture-access", refreshToken: "fixture-refresh", scopes: ["chatgpt.tokens.use.direct"], authorizationId: "connexion", model: "gpt-6.1-terra", reasoningEffort: "high" }] } as never);
  const provider = await resolveLocalTakeoffProvider(client as never, { ...job, preparation_snapshot: pinned("gpt-6.1-terra", "high") });
  await provider!.call(options);
  await provider!.call(options);
  expect(provider?.reasoningEffort).toBe("high");
  for (const call of vi.mocked(callLocalChatGptStructured).mock.calls) {
    expect(call[2]).toEqual({ profileId: "profile", model: "gpt-6.1-terra", reasoningEffort: "high", authorizationId: "connexion" });
  }
});
it("reads the attested selection after admission and refuses changed settings on a later attempt", async () => {
  const attested = { ...job, preparation_snapshot: pinned("chosen-model") };
  const provider = await resolveLocalTakeoffProvider(client as never, attested);
  expect(provider?.useProfileForVectorGroups).toBe(true);
  await provider!.call(options);
  expect(callLocalChatGptStructured).toHaveBeenCalledWith({ userId: "creator", tenantId: "tenant" }, options,
    { profileId: "profile", model: "chosen-model", reasoningEffort: null, authorizationId: "connexion" });
  vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: "profile", profiles: [{ id: "profile", accessToken: "fixture-access", refreshToken: "fixture-refresh", scopes: ["chatgpt.tokens.use.direct"], authorizationId: "connexion", model: "chosen-model", reasoningEffort: "high" }] } as never);
  await expect(resolveLocalTakeoffProvider(client as never, attested)).rejects.toMatchObject({ code: "AI_PROVIDER", retryable: false });
  expect(callLocalChatGptStructured).toHaveBeenCalledTimes(1);
});
it.each([null, "creator"])("refuses missing or revoked creator %s without reading another account", async (created_by) => {
  maybeSingle.mockResolvedValue({ data: null, error: null });
  await expect(resolveLocalTakeoffProvider(client as never, { ...job, created_by })).rejects.toMatchObject({ code: "FORBIDDEN", retryable: false });
  expect(readChatGptStore).not.toHaveBeenCalled(); expect(callLocalChatGptStructured).not.toHaveBeenCalled();
});
it("stops a running job when creator membership is revoked", async () => {
  const provider = await resolveLocalTakeoffProvider(client as never, job);
  maybeSingle.mockResolvedValue({ data: null, error: null });
  await expect(provider!.call(options)).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(callLocalChatGptStructured).not.toHaveBeenCalled();
});
// Who may still pay on the affaire, before each paid call of every job, is the execution scope's database check
// (execution-scope-server.test.ts, and private.takeoff_launch_payer_eligible in takeoff-launch-round-two.test.sql).
it("gives the vector requests the creator's membership check and the job's pinned selection (TI-704 option B)", async () => {
  vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: "profile", profiles: [{ id: "profile", accessToken: "fixture-access", refreshToken: "fixture-refresh", scopes: ["chatgpt.tokens.use.direct"], authorizationId: "connexion", model: "gpt-6.1-terra", reasoningEffort: "high" }] } as never);
  const provider = await resolveLocalTakeoffProvider(client as never, { ...job, preparation_snapshot: pinned("gpt-6.1-terra", "high") });
  expect(provider?.selection).toEqual({ profileId: "profile", model: "gpt-6.1-terra", reasoningEffort: "high", authorizationId: "connexion" });
  await expect(provider!.assertOwnerActive()).resolves.toBeUndefined();
  maybeSingle.mockResolvedValue({ data: null, error: null });
  await expect(provider!.assertOwnerActive()).rejects.toMatchObject({ code: "FORBIDDEN", retryable: false });
});
it("stops on a selected plan failure without raw provider details or automatic retries", async () => {
  const provider = await resolveLocalTakeoffProvider(client as never, job);
  vi.mocked(callLocalChatGptStructured).mockRejectedValue(new Error("Bearer private-provider-payload"));
  await expect(provider!.call(options)).rejects.toMatchObject({ code: "AI_PROVIDER", retryable: false, details: { provider: "chatgpt" } });
  await expect(provider!.call(options)).rejects.not.toThrow("private-provider-payload");
});

const rejectedReadingMessage = "La réponse de l’analyse n’est pas exploitable pour ce plan et le métré peut être relancé.";
const answerSchema = z.object({ responses: z.array(z.object({ observations: z.array(z.object({ quantity: z.number() }).strict()) })) });
const providerUsage = { input_tokens: 900, output_tokens: 100, total_tokens: 1000, output_tokens_details: { reasoning_tokens: 25 } };
const completed = (text: unknown) => ({ type: "response.completed", response: { status: "completed", usage: providerUsage,
  output: [{ type: "message", content: [{ type: "output_text", text }] }] } });
const sse = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;

it.each([
  ["answer JSON", sse(completed('{"annotation":"FICTIONAL_PLAN_MARKER",}')), { stage: "answer_json", exception: "SyntaxError", position: 38 }],
  ["text after JSON", sse(completed("{} FICTIONAL_PLAN_MARKER")), { stage: "answer_json", exception: "SyntaxError", position: 3 }],
  ["answer schema", sse(completed(JSON.stringify({ responses: [{ observations: [{ quantity: "FICTIONAL_PLAN_MARKER",
    FICTIONAL_PLAN_MARKER: "fictional@example.invalid" }] }] }))), { stage: "answer_schema", exception: "ZodError", issues: [
    { path: "$.responses[0].observations[0].quantity", code: "invalid_type" },
    { path: "$.responses[0].observations[0]", code: "unrecognized_keys" },
  ], issue_count: 2 }],
  ["final output", sse(completed("FICTIONAL_PLAN_MARKER".split("_"))), { stage: "response_envelope", exception: "ZodError", issues: [
    { path: "$.output[0].content[0].text", code: "invalid_type" },
  ], issue_count: 1 }],
  ["stream event JSON", sse({ type: "response.in_progress", response: { usage: providerUsage } })
    + 'data: {"annotation":"FICTIONAL_PLAN_MARKER",}\n\n', { stage: "stream_event_json", exception: "SyntaxError", position: 38 }],
  ["stream event JSON after empty usage", sse({ type: "response.in_progress", response: { usage: providerUsage } })
    + sse({ type: "response.in_progress", response: { usage: {} } })
    + 'data: {"annotation":"FICTIONAL_PLAN_MARKER",}\n\n', { stage: "stream_event_json", exception: "SyntaxError", position: 38 }, 0],
  ["answer JSON after total-only usage", sse({ type: "response.in_progress", response: { usage: providerUsage } })
    + sse({ type: "response.completed", response: { ...completed("{} FICTIONAL_PLAN_MARKER").response, usage: { total_tokens: 1000 } } }),
    { stage: "answer_json", exception: "SyntaxError", position: 3 }],
] as const)("records the %s rejection and known usage without provider content", async (_case, stream, diagnosis, ledgerTotal: number = 1000) => {
  const { callLocalChatGptStructured: infer } = await vi.importActual<typeof import("@/lib/ai/chatgpt-local-inference")>("@/lib/ai/chatgpt-local-inference");
  vi.mocked(callLocalChatGptStructured).mockImplementationOnce(infer);
  const fetch = vi.fn(async () => new Response(stream));
  vi.stubGlobal("fetch", fetch);
  const ledger = { beforePaidCall: vi.fn(async () => ({ key: "pdf:1", reserved: true })), recordPaidUsage: vi.fn(async () => undefined),
    recordUnknownUsage: vi.fn(async () => undefined) };
  const provider = await resolveLocalTakeoffProvider(client as never, job, { ledger });
  const failure = await provider.call({ prompt: "FICTIONAL_PLAN_MARKER", schema: answerSchema }).catch((error: unknown) => error);
  expect(failure).toMatchObject({ code: "AI_SCHEMA", retryable: false, message: rejectedReadingMessage, details: { diagnosis,
    duration_ms: expect.any(Number), usage: { input: 900, reasoning: 25, output: 75, total: 1000 } } });
  expect(JSON.stringify(failure)).not.toMatch(/FICTIONAL_PLAN_MARKER|fictional@example\.invalid|fictional-credential/);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(ledger.recordPaidUsage).toHaveBeenCalledExactlyOnceWith({ key: "pdf:1", reserved: true },
    { totalTokens: ledgerTotal, costCents: 0, trusted: ledgerTotal > 0 });
  expect(ledger.recordUnknownUsage).not.toHaveBeenCalled();
});

it("returns a valid answer with its usual usage", async () => {
  const { callLocalChatGptStructured: infer } = await vi.importActual<typeof import("@/lib/ai/chatgpt-local-inference")>("@/lib/ai/chatgpt-local-inference");
  vi.mocked(callLocalChatGptStructured).mockImplementationOnce(infer);
  const data = { responses: [{ observations: [{ quantity: 12 }] }] };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(sse(completed(JSON.stringify(data))))));
  const provider = await resolveLocalTakeoffProvider(client as never, job);
  await expect(provider.call({ prompt: "Extract", schema: answerSchema })).resolves.toMatchObject({ data, tokenCount: 1000,
    tokenUsage: { inputTokens: 900, reasoningTokens: 25, outputTokens: 75, totalTokens: 1000 } });
});
it("requires a chosen model without switching billing paths", async () => {
  vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: "profile", profiles: [{ id: "profile", accessToken: "fixture-access", refreshToken: "fixture-refresh", scopes: ["chatgpt.tokens.use.direct"], authorizationId: "connexion", model: null }] } as never);
  await expect(resolveLocalTakeoffProvider(client as never, job)).rejects.toMatchObject({ code: "AI_PROVIDER", retryable: false });
});
it("refuses a legacy Gemini job before reading its creator's access or plan, even with a connected plan", async () => {
  await expect(resolveLocalTakeoffProvider(client as never, { ...job, execution_provider: "gemini", execution_host_id: null }))
    .rejects.toMatchObject({ status: 422, code: "AI_PROVIDER", retryable: false });
  expect(client.from).not.toHaveBeenCalled();
  expect(readChatGptStore).not.toHaveBeenCalled();
});
it("refuses to retry a job after the brief acquired a restriction", async () => {
  vi.mocked(createServiceRoleClient).mockReturnValue(client as never);
  maybeSingle.mockResolvedValueOnce({ data: { user_id: "creator" }, error: null })
    .mockResolvedValueOnce({ data: { generation_metadata: { scope_instruction: { text: "Atelier uniquement", mode: "areas" } } }, error: null });
  await expect(assertLocalTakeoffResumeReady(client as never, "tenant", { ...job, launch_request_id: null }))
    .rejects.toMatchObject({ status: 409, code: "CONFLICT", message: expect.stringContaining("consigne") });
  expect(readChatGptStore).not.toHaveBeenCalled();
});
it("refuses to resume a legacy Gemini job before reading its creator's membership, plan or host", async () => {
  await expect(assertLocalTakeoffResumeReady(client as never, "tenant", { execution_provider: "gemini", execution_host_id: null, created_by: "creator" }))
    .rejects.toMatchObject({ status: 422, code: "AI_PROVIDER", retryable: false, message: expect.stringContaining("Cet ancien métré") });
  expect(createServiceRoleClient).not.toHaveBeenCalled();
  expect(client.from).not.toHaveBeenCalled();
  expect(readChatGptStore).not.toHaveBeenCalled();
  expect(getChatGptHostId).not.toHaveBeenCalled();
});
it("never falls back when the reserved plan is disconnected", async () => {
  vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: null, profiles: [] });
  await expect(resolveLocalTakeoffProvider(client as never, job)).rejects.toMatchObject({ code: "AI_PROVIDER", retryable: false });
});
it("refuses a different host and production before loading credentials", async () => {
  vi.mocked(getChatGptHostId).mockResolvedValueOnce("urn:uuid:other-host");
  await expect(resolveLocalTakeoffProvider(client as never, job)).rejects.toMatchObject({ code: "AI_PROVIDER" });
  vi.stubEnv("NODE_ENV", "production");
  await expect(resolveLocalTakeoffProvider(client as never, job)).rejects.toMatchObject({ code: "AI_PROVIDER" });
  expect(readChatGptStore).not.toHaveBeenCalled();
});

it("rejects an explicit obsolete Gemini choice even with a connected local plan", async () => {
  vi.stubEnv("NODE_ENV", "development");
  await expect(getTakeoffExecutionSelection(client as never, { userId: "creator", tenantId: "tenant" }, "gemini")).rejects.toMatchObject({ code: "AI_PROVIDER", retryable: false });
  expect(readChatGptStore).not.toHaveBeenCalled();
});
it("refuses an explicit ChatGPT choice when disconnected or outside the local runtime", async () => {
  vi.mocked(readChatGptStore).mockResolvedValue({ selectedId: null, profiles: [] });
  await expect(getTakeoffExecutionSelection(client as never, { userId: "creator", tenantId: "tenant" }, "chatgpt")).rejects.toMatchObject({ code: "AI_PROVIDER" });
  vi.stubEnv("NODE_ENV", "production");
  await expect(getTakeoffExecutionSelection(client as never, { userId: "creator", tenantId: "tenant" }, "chatgpt")).rejects.toMatchObject({ code: "AI_PROVIDER" });
});
it("defaults omitted provider input and rejects malformed billing choices", () => {
  expect(parseTakeoffProvider(null)).toBe("auto");
  expect(() => parseTakeoffProvider("unknown")).toThrow();
  expect(() => parseTakeoffProvider("")).toThrow();
});
