import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import { expect, it, vi } from "vitest";
import { scheduleIntakeTranscriptionAfterRetry, transcribeIntakeDocument } from "./intake-transcription-server";
import { callLocalChatGptStructured } from "@/lib/ai/chatgpt-local-inference";
import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { IntakeAiBudgetStopped } from "./intake-ai-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { readStoredAiRequestDefaultSource } from "@/lib/ai/request-settings-server";

const { afterResponse } = vi.hoisted(() => ({ afterResponse: vi.fn<(job: () => Promise<void>) => void>() }));
vi.mock("next/server", () => ({ after: afterResponse }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/ai/chatgpt-local-auth", () => ({
  isLocalChatGptEnabled: () => true,
  getLocalChatGptCredential: async () => ({ model: "fixture" }),
}));
vi.mock("@/lib/ai/request-settings-server", () => ({ readStoredAiRequestDefaultSource: vi.fn(async () => "chatgpt_plan") }));
vi.mock("@/lib/ai/chatgpt-local-inference", () => ({
  assertLocalChatGptOverride: async () => ({ model: "fixture" }),
  callLocalChatGptStructured: vi.fn(),
  LocalChatGptOverrideUnavailableError: class extends Error {},
}));

it.each([0, 1])("a deferred retry sends exactly %i pages when its caller loses the dossier", async allowedPages => {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.addPage();
  const bytes = Uint8Array.from(await pdf.save()).buffer;
  const owner = { userId: "retry-caller", tenantId: "tenant" };
  const sent: string[] = [];
  let writeAllowed = true;
  const updatedAt = new Date(Date.now() - 6 * 60_000).toISOString();
  let version = updatedAt;
  let released = false;
  const service = createClient("http://127.0.0.1:54321", "fictional", { global: { fetch: async (input, init) => {
    const endpoint = new URL(String(input)).pathname.split("/").at(-1);
    if (endpoint === "intake_payer_can_write") {
      expect(JSON.parse(String(init?.body))).toEqual({ p_user_id: owner.userId, p_tenant_id: owner.tenantId, p_project_id: "affaire" });
      return Response.json(writeAllowed);
    }
    if (endpoint === "affaire_intake_document_transcriptions") return Response.json(null);
    if (endpoint === "affaire_intake_documents") {
      expect(new URL(String(input)).searchParams.get("updated_at")).toBe(`eq.${version}`);
      if (init?.method === "PATCH") {
        const update = JSON.parse(String(init.body));
        if (update.updated_at) version = update.updated_at;
        else {
          expect(update).toEqual({ issues: ["Diagnostic conservé."] });
          released = true;
        }
      }
      return Response.json({ updated_at: version });
    }
    throw new Error("Unexpected owned fixture request");
  } } });
  vi.mocked(createServiceRoleClient).mockReturnValue(service as ReturnType<typeof createServiceRoleClient>);
  vi.mocked(callLocalChatGptStructured).mockImplementation(async (caller, options) => {
    await options.beforeSend?.();
    sent.push(caller.userId);
    writeAllowed = false;
    return { data: { texte: "Première page fictive" } } as never;
  });
  expect(await scheduleIntakeTranscriptionAfterRetry({ context: { ...owner, supabase: createServiceRoleClient() },
    projectId: "affaire", reservation: { updatedAt, finalIssues: ["Diagnostic conservé."] }, document: { id: "piece", fileName: "scan.pdf" }, readBytes: async () => bytes, mimeType: "application/pdf", sourceSha256: createHash("sha256").update(Buffer.from(bytes)).digest("hex") })).toBe(true);
  writeAllowed = allowedPages === 1;
  await afterResponse.mock.lastCall![0]();
  expect(sent).toEqual(Array(allowedPages).fill("retry-caller"));
  expect(version).not.toBe(updatedAt);
  expect(released).toBe(true);
});

it.each(["same", "changed"])("handles an unreadable PDF on retry with %s content", async content => {
  const methods: string[] = [];
  const service = createClient("http://127.0.0.1:54321", "fictional", { global: { fetch: async (_input, init) => {
    methods.push(init?.method ?? "GET");
    return Response.json({ source_sha256: "same", status: "partial", error_code: "AI_QUOTA",
      pages: [{ page: 1, text: "Lecture fictive déjà conservée", illegible: 0 }] });
  } } });
  const renewLease = vi.fn();
  await expect(transcribeIntakeDocument({
    supabase: service as ReturnType<typeof createServiceRoleClient>, owner: { userId: "retry-caller", tenantId: "tenant" },
    document: { id: "piece", tenantId: "tenant", fileName: "scan.pdf" },
    bytes: new TextEncoder().encode("%PDF-1.7 broken").buffer, mimeType: "application/pdf", sourceSha256: content, renewLease,
  })).resolves.toEqual({ transcribed: false, reason: "nothing_to_read" });
  expect(methods).toEqual(content === "same" ? ["GET"] : ["GET", "DELETE"]);
  expect(renewLease).toHaveBeenCalledTimes(content === "same" ? 0 : 1);
});

it.each(["AI_KEY_MODEL_NOT_OFFERED", "AI_KEY_OUTPUT_LIMIT", "AI_KEY_CEILING"] as const)(
  "keeps the existing transcription and receipt if a retry stops on %s", async code => {
  const existing = { source_sha256: "same-scan", status: "partial", error_code: "AI_KEY_CEILING",
    pages: [{ page: 1, text: "Lecture fictive déjà conservée", illegible: 0 }] };
  const requests = vi.fn(async (_input, init?: RequestInit) => {
    expect(init?.method).toBe("GET");
    return Response.json(existing);
  });
  const service = createClient("http://127.0.0.1:54321", "fictional", { global: { fetch: requests } });
  const run = vi.fn(async () => {
    if (code === "AI_KEY_CEILING") throw new IntakeAiBudgetStopped();
    throw new ApiKeyError(code);
  });
  const retry = transcribeIntakeDocument({
    supabase: service as ReturnType<typeof createServiceRoleClient>,
    owner: { userId: "retry-caller", tenantId: "tenant" }, document: { id: "piece", tenantId: "tenant", fileName: "scan.png" },
    bytes: new Uint8Array([0, 1]).buffer, mimeType: "image/png", sourceSha256: "same-scan",
    ai: { source: "personal_api_key", run }, renewLease: vi.fn(),
  });
  if (code === "AI_KEY_CEILING") await expect(retry).rejects.toBeInstanceOf(IntakeAiBudgetStopped);
  else await expect(retry).resolves.toEqual({ transcribed: false, reason: "more_complete_reading" });
  expect(run).toHaveBeenCalledOnce();
  expect(requests).toHaveBeenCalledOnce();
});

it("reads nothing without a batch when the profile names the key, and records why on the piece", async () => {
  vi.mocked(readStoredAiRequestDefaultSource).mockResolvedValueOnce("personal_api_key");
  vi.mocked(callLocalChatGptStructured).mockClear();
  const written: unknown[] = [];
  const service = createClient("http://127.0.0.1:54321", "fictional", { global: { fetch: async (_input, init) => {
    if (init?.method === "POST") written.push(JSON.parse(String(init.body)));
    return Response.json(init?.method === "POST" ? [] : null);
  } } });
  const owner = { userId: "historical-payer", tenantId: "tenant" };
  await transcribeIntakeDocument({
    supabase: service as ReturnType<typeof createServiceRoleClient>, owner,
    document: { id: "piece", tenantId: "tenant", fileName: "scan.png" },
    bytes: new Uint8Array([0, 1]).buffer, mimeType: "image/png", sourceSha256: "scan", renewLease: vi.fn(),
  });
  expect(readStoredAiRequestDefaultSource).toHaveBeenCalledWith(owner);
  expect(callLocalChatGptStructured).not.toHaveBeenCalled();
  expect(written).toEqual([expect.objectContaining({ status: "failed", error_code: "AI_PROFILE_KEY", ai_source: null })]);
});

it("keeps an earlier reading of the same bytes when the profile names the key and no batch reads it again", async () => {
  vi.mocked(readStoredAiRequestDefaultSource).mockResolvedValueOnce("personal_api_key");
  vi.mocked(callLocalChatGptStructured).mockClear();
  const existing = { source_sha256: "same-scan", status: "partial", error_code: "AI_QUOTA",
    pages: [{ page: 1, text: "Lecture fictive déjà conservée", illegible: 0 }] };
  const methods: (string | undefined)[] = [];
  const service = createClient("http://127.0.0.1:54321", "fictional", { global: { fetch: async (_input, init) => {
    methods.push(init?.method);
    return Response.json(existing);
  } } });
  await expect(transcribeIntakeDocument({
    supabase: service as ReturnType<typeof createServiceRoleClient>, owner: { userId: "historical-payer", tenantId: "tenant" },
    document: { id: "piece", tenantId: "tenant", fileName: "scan.png" },
    bytes: new Uint8Array([0, 1]).buffer, mimeType: "image/png", sourceSha256: "same-scan", renewLease: vi.fn(),
  })).resolves.toEqual({ transcribed: false, reason: "profile_key" });
  expect(callLocalChatGptStructured).not.toHaveBeenCalled();
  expect(methods).toEqual(["GET"]);
});
