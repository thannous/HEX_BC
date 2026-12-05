import { afterEach, describe, expect, it, vi } from "vitest";

// The two adapters a job's calls go through, each run for real up to the request it hands its provider: the ChatGPT
// plan's (its HTTP body) and the personal API key's (what it gives the key's client to send). No provider is called.
vi.mock("@/lib/ai/chatgpt-local-auth", () => ({ getLocalChatGptCredential: vi.fn(async () => ({ accessToken: "fixture-secret",
  model: "account-model", profileId: "profile-a", authorizationId: null })) }));
vi.mock("@/lib/ai/chatgpt-local-store", () => ({ readChatGptStore: vi.fn(), saveChatGptStore: vi.fn(), withChatGptLock: vi.fn() }));
const mandate = { connectionId: "d5130000-0000-4000-8000-000000000001", connectionVersion: 1, model: "gpt-6.1-terra",
  reasoningEffort: "medium", maxTokens: 400_000, maxNanoUsd: 25_000_000_000 };
vi.mock("@/lib/takeoff/payment-mandate-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/payment-mandate-server")>(),
  assertTakeoffApiConnection: async () => {}, assertTakeoffPayer: async () => {}, readTakeoffApiMandate: async () => mandate,
}));
vi.mock("@/lib/takeoff/feature-flags", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/takeoff/feature-flags")>(),
  getTakeoffLevelCProcessingConfigForTenant: vi.fn(async () => ({ thresholdPages: 15, chunkSizePages: 10, overlapPages: 2, maxPdfPages: 200,
    timeoutMs: 300_000, maxTotalTokens: 400_000, maxCostCents: 2_500 })),
}));
vi.mock("@/lib/takeoff/plan-file-page-counts", () => ({ persistDetectedPlanFilePageCounts: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({}) }));

import { AFFAIRE_INTAKE_BUCKET } from "@/lib/affaires/intake";
import type { openAiApiKeyAccess } from "@/lib/ai/access/openai-api";
import { callLocalChatGptStructured } from "@/lib/ai/chatgpt-local-inference";
import type { StructuredCallFile, StructuredCallOptions } from "@/lib/ai/structured-call";
import type { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import { processLevelCChunks } from "@/lib/takeoff/level-c-reading";
import { createSupabaseFake } from "@/lib/takeoff/metre-m3.test-utils";
import { resolveTakeoffApiProvider } from "@/lib/takeoff/payment-worker";
import {
  CCTP_PRESCRIPTION, fictionalAnnex, fictionalCctp, fictionalDossier, fictionalDpgf, fictionalPlan, fictionalPreparationSnapshot,
  forbiddenFigures, OTHER_CCTP_FIGURES, PLAN_PRINT, readerRequestText, type CctpFigures,
} from "@/lib/takeoff/plan-reading.test-fixtures";
import type { Poste } from "@/lib/takeoff/poste-list";
import { readPlanAgainstItemList } from "@/lib/takeoff/poste-reading";
import { controlledPosteCall } from "@/lib/takeoff/poste-reading.test-fixtures";
import { applyTakeoffPreparationProposal } from "@/lib/takeoff/preparation-assistance";
import { loadPlanReadingReferences } from "@/lib/takeoff/preparation-reference-loader";
import { TakeoffExchangeSchema } from "@/lib/takeoff/schemas";

const TENANT = "aaaaaaaa-0000-4000-8000-000000000010";
const PROJECT = "aaaaaaaa-0000-4000-8000-000000000020";
const JOB = { id: "aaaaaaaa-0000-4000-8000-000000000040", tenant_id: TENANT, project_id: PROJECT, estimate_version_id: null,
  created_by: "aaaaaaaa-0000-4000-8000-000000000001", launch_request_id: null, source_file_path: null,
  preparation_snapshot: { execution_selection: { source: "personal_api_key", model: "personal_api_key", profileId: mandate.connectionId,
    reasoningEffort: null, hostId: "urn:uuid:d5130000-0000-8000-8000-000000000099", authorizationId: mandate.connectionId } },
} as unknown as TakeoffJobProcessingRow;
const ITEM: Poste = { id: "bbbbbbbb-0000-4000-8000-000000000001", label: `Tube ${PLAN_PRINT}`, expectedUnit: "ml", measurementBasis: null,
  qualifiers: {}, sections: [], synonyms: [], referenceQuantity: 2031,
  origin: { kind: "manual", intentId: "i-1", addedBy: "u-1", addedAt: "2026-12-01T08:00:00.000Z", addedInRevision: 1 } };

afterEach(() => vi.unstubAllGlobals());

type Cctp = { form: "pdf" | "text"; figures?: CctpFigures };

/**
 * The job's plan and the written pieces of a preparation that retained a DPGF in CSV, an annex in text (the forms an
 * adapter recopies into its request as text) and a CCTP, loaded as the worker loads them.
 */
async function sourceFile(cctp: Cctp, proposedCount?: number) {
  const plan = await fictionalPlan(2);
  const dossier = fictionalDossier({ tenantId: TENANT, projectId: PROJECT, planSetId: "plan-set" },
    { plan, pieces: [await fictionalDpgf("csv"), fictionalAnnex(), await fictionalCctp(cctp.form, cctp.figures)] });
  const preparationSnapshot = fictionalPreparationSnapshot(dossier.sources);
  if (proposedCount !== undefined) {
    const { preparation } = preparationSnapshot;
    const cctpSource = preparation.sources.find(({ kind }) => kind === "cctp")!;
    const proposal = [`${proposedCount} bouches de soufflage`, "Bouches de soufflage DN 125", "184 m de tube", "2 480 €",
      `${proposedCount} bouches de soufflage en Z2`, "2 480 € en R+1", "184 m de tube en Zone 2 Nord",
      "Zone 24m de tube en PVC", "Dans la zone 6u pour les gaines", `Dans le bâtiment ${proposedCount} bouches de soufflage`];
    const accepted = applyTakeoffPreparationProposal({ ...preparation,
      scope: { ...preparation.scope, levels: ["R+1 à R+3", "R+1 et R+2"], zones: ["Z2", "Z2 et Z3"],
        exclusions: ["Zone 2 Nord", "Locaux techniques du R+1"], confirmed: false },
    }, { id: "portee-cvc", field: "scope.inclusions", values: proposal, source_document_ids: [cctpSource.document_id],
      explanation: "Périmètre fictif proposé à partir du CCTP", status: "proposed" });
    preparationSnapshot.preparation = { ...accepted, scope: { ...accepted.scope, confirmed: true } };
    expect(preparationSnapshot.preparation.scope.inclusions).toEqual(expect.arrayContaining(proposal));
  }
  const worker = createSupabaseFake({ tables: dossier.tables, storage: { [AFFAIRE_INTAKE_BUCKET]: dossier.download } });
  return { fileName: "Plan RDC.pdf", mimeType: "application/pdf", bytes: Uint8Array.from(plan).buffer, preparationSnapshot,
    readingReferences: await loadPlanReadingReferences({ supabase: worker.client as never, job: JOB, snapshot: preparationSnapshot }) };
}

/** Each call a reading makes, as it hands it to its job's provider. */
async function readerCalls(path: "free extraction" | "reading by items", cctp: Cctp, proposedCount?: number) {
  const source = await sourceFile(cctp, proposedCount);
  const calls: StructuredCallOptions<unknown>[] = [];
  if (path === "free extraction") {
    await processLevelCChunks({ supabase: {} as never, job: JOB, sourceFile: source, schemaVersion: "v1", model: "controlled",
      promptVersion: "takeoff-c-v2", call: (async (options: StructuredCallOptions<unknown>) => {
        calls.push(options);
        return { data: TakeoffExchangeSchema.parse({ items: [{ designation: "Tube PVC", quantity: 12, unit: "ml", source_page: 1,
          confidence: 0.9, evidence: "Tracé lu sur le plan" }], warnings: [], tables: [], confidence: 0.9,
          metadata: { level: "C", prompt_version: "takeoff-c-v2", file_type: "application/pdf", schema_version: "v1" } }),
          tokenCount: 1_000, tokenUsage: { inputTokens: 1_000, reasoningTokens: 0, outputTokens: 0, totalTokens: 1_000 }, costCents: 0,
          durationMs: 1, model: "controlled", promptVersion: "takeoff-c-v2" };
      }) as never });
  } else {
    const answer = controlledPosteCall();
    await readPlanAgainstItemList({ job: JOB, items: [ITEM], listRevision: 1, model: "controlled",
      config: { thresholdPages: 15, chunkSizePages: 10, overlapPages: 2, timeoutMs: 300_000, maxTotalTokens: 400_000, maxCostCents: 2_500 },
      pdf: { fileName: source.fileName, bytes: source.bytes }, references: source.readingReferences, preparation: source.preparationSnapshot,
      call: ((options: StructuredCallOptions<unknown>) => { calls.push(options); return answer(options); }) as never });
  }
  return calls;
}

/** The request the ChatGPT plan's adapter sends for this call: everything in its HTTP body a model reads. */
async function chatGptPlanRequest(options: StructuredCallOptions<unknown>) {
  const sent = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response("", { status: 500 }));
  vi.stubGlobal("fetch", sent);
  await callLocalChatGptStructured({ userId: "user", tenantId: TENANT }, options).catch(() => null);
  expect(sent).toHaveBeenCalledTimes(1);
  const body = JSON.parse(String(sent.mock.calls[0][1].body)) as { input: Array<{ role: string;
    content: string | Array<{ type: string; text?: string; file_data?: string }> }> };
  const user = body.input.find((entry) => entry.role === "user")!.content as Array<{ type: string; text?: string; file_data?: string }>;
  const texts = user.flatMap((part) => part.type === "input_text" ? [part.text!] : []);
  const files: StructuredCallFile[] = user.flatMap((part) => part.type === "input_file"
    ? [{ data: part.file_data!.slice(part.file_data!.indexOf(",") + 1), mimeType: "application/pdf" }] : []);
  expect(texts.length + files.length).toBe(user.length);
  return { texts, files, text: await readerRequestText({ prompt: texts.join("\n"), files }) };
}

/** What the personal key's adapter gives the key's client to send for this call: its prompt and its files. */
async function apiKeyRequest(options: StructuredCallOptions<unknown>) {
  const rpc = vi.fn(async (operation: string) => operation === "settle_takeoff_api_call" ? { data: true }
    : { data: [{ remaining_nano_usd: 10_000_000, remaining_tokens: 400_000, call_id: "fictional-call" }] });
  const prepare = vi.fn(async (_owner: unknown, input: { prompt: string; files: StructuredCallFile[] }) => ({ ...input, boundNanoUsd: 200,
    inputTokens: 100, maxOutputTokens: 300 }));
  const execute = vi.fn(async (_owner: unknown, _prepared: unknown, hooks: { reserveBeforeSend(): Promise<void> }) => {
    await hooks.reserveBeforeSend();
    return { data: {}, model: mandate.model, durationMs: 1, costNanoUsd: 90, usage: { total: 110, input: 100, output: 10, reasoning: 0 } };
  });
  const provider = await resolveTakeoffApiProvider(JOB, () => "lease", { rpc } as unknown as ReturnType<typeof createServiceRoleClient>,
    { prepare, execute } as unknown as ReturnType<typeof openAiApiKeyAccess>);
  await provider.call(options as never);
  expect(prepare).toHaveBeenCalledTimes(1);
  const { prompt, files } = prepare.mock.calls[0][1];
  return { texts: [prompt], files, text: await readerRequestText({ prompt, files }) };
}

const PATHS = [
  ["free extraction", "the ChatGPT plan", chatGptPlanRequest],
  ["free extraction", "a personal API key", apiKeyRequest],
  ["reading by items", "the ChatGPT plan", chatGptPlanRequest],
  ["reading by items", "a personal API key", apiKeyRequest],
] as const;

describe("the request each provider adapter builds for a reading (M653-02)", () => {
  describe.each(["text", "pdf"] as const)("with a CCTP in %s", (form) => {
    it.each(PATHS)("the %s through %s carries the plan and the CCTP's prescription, and nothing of the DPGF, of the annex or of what the CCTP plans and prices", async (path, _adapter, request) => {
      const calls = await readerCalls(path, { form });
      expect(calls).toHaveLength(1);
      const sent = await request(calls[0]);
      for (const figure of forbiddenFigures()) expect(sent.text).not.toContain(figure);
      expect(sent.text).not.toMatch(/dpgf lot|bordereau|Camille Fictive|aaaaaaaa-0000-4000-8000-0000000000d[12]/iu);
      // The plan is the only file; the CCTP's prescription is text, recopied into the request's text, once.
      expect(sent.files).toHaveLength(1);
      expect(sent.text).toContain(`${PLAN_PRINT} feuille 2`);
      expect(sent.texts.join("\n").split(CCTP_PRESCRIPTION)).toHaveLength(2);
      expect(sent.texts.join("\n").match(/Contenu du document \(text\/plain\)/gu)).toHaveLength(1);
    });
  });

  it.each(PATHS)("the %s through %s keeps the same request when a confirmed scope proposal changes its planned count", async (path, _adapter, request) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00:00.000Z") });
    try {
      const [first] = await readerCalls(path, { form: "pdf" }, 24);
      const [second] = await readerCalls(path, { form: "pdf" }, 31);
      const before = await request(first);
      const after = await request(second);
      for (const hidden of ["31 bouches de soufflage", "184 m de tube", "2 480 €", "Zone 24m de tube", "zone 6u pour les gaines"]) {
        expect(after.text).not.toContain(hidden);
      }
      for (const shown of ['"levels":["R+1 à R+3","R+1 et R+2"]', '"zones":["Z2","Z2 et Z3"]',
        '"exclusions":["Zone 2 Nord","Locaux techniques du R+1"]', "Bouches de soufflage DN 125"]) expect(after.text).toContain(shown);
      expect({ texts: after.texts, files: after.files }).toEqual({ texts: before.texts, files: before.files });
    } finally {
      vi.useRealTimers();
    }
  });

  // The decisive test at each adapter: the CCTP's planned quantity and its price change, and the request does not.
  it.each(PATHS)("the %s through %s sends the same request for two dossiers whose CCTP differs only by its planned quantity and its price", async (path, _adapter, request) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T10:00:00.000Z") });
    try {
      const other = OTHER_CCTP_FIGURES;
      const [first] = await readerCalls(path, { form: "pdf" });
      const [second] = await readerCalls(path, { form: "pdf", figures: other });
      const sent = [await request(first), await request(second)];
      for (const figure of forbiddenFigures(undefined, other)) expect(sent[1].text).not.toContain(figure);
      expect({ texts: sent[1].texts, files: sent[1].files }).toEqual({ texts: sent[0].texts, files: sent[0].files });
    } finally {
      vi.useRealTimers();
    }
  });
});
