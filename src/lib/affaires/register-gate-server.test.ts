import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));

import {
  fetchAffaireRegisterGateSummaries,
  fetchAffaireRegisterGateSummary,
} from "@/lib/affaires/register-gate-server";
import { withSupabaseReadClient } from "@/lib/supabase/read-scope";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";
import { runInRequestScope } from "@/test/react-request-cache";

const project = (index: number) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(index).padStart(12, "0")}`;
const version = (index: number) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(index).padStart(12, "0")}`;

let sequence = 0;
function entry(projectId: string, overrides: Record<string, unknown> = {}) {
  sequence += 1;
  return {
    id: `cccccccc-cccc-4ccc-8ccc-${String(sequence).padStart(12, "0")}`, project_id: projectId, kind: "missing_piece",
    code: null, text: `Réserve ${sequence}`, severity: "warning", status: "open", scope_type: "project", scope_id: null,
    scope_ref: null, scope_label: "Affaire", version_id: null, source_document_id: null, source_file_name: null,
    is_active: true, metadata: {}, updated_at: `2026-03-12T09:${String(sequence).padStart(2, "0")}:00.000Z`,
    ...overrides,
  };
}

const rows = [
  // Affaire 1: a critical open reserve, one tied to its current version, one to an older version.
  entry(project(1), { severity: "critical" }),
  entry(project(1), { version_id: version(1), status: "clarify_with_client" }),
  entry(project(1), { version_id: version(9), severity: "critical" }),
  // Affaire 2 has no current version: every active entry counts, whatever its version.
  entry(project(2), { version_id: version(8), kind: "assumption" }),
  entry(project(2), { metadata: { continuationDecision: {
    status: "accepted_with_hypothesis", hypothesisEntryId: null, hypothesisText: "Hypothèse retenue",
    acceptedAt: "2026-03-12T09:00:00.000Z", acceptedByUserId: "11111111-1111-4111-8111-111111111111",
  } } }),
  entry(project(2), { is_active: false, severity: "critical" }),
  // Affaire 3: closed entries only.
  entry(project(3), { status: "validated" }),
  entry(project(3), { text: "   " }),
];
const scopes = [
  { projectId: project(1), versionId: version(1) },
  { projectId: project(2), versionId: null },
  { projectId: project(3), versionId: version(3) },
  { projectId: project(4), versionId: null },
];

describe("fetchAffaireRegisterGateSummaries", () => {
  it("gives each affaire the gate summary its own hub reads", async () => {
    const { client } = createInMemoryRestApi({ affaire_register_entries: rows });

    const summaries = await fetchAffaireRegisterGateSummaries({ supabase: client as never, scopes });

    for (const scope of scopes) {
      const single = await fetchAffaireRegisterGateSummary({ supabase: client as never, ...scope });
      // Entries carry lazy getters: compare what the readiness rules read, the ids of every bucket.
      const ids = (summary: typeof single) => Object.fromEntries(Object.entries(summary).map(([key, value]) =>
        [key, Array.isArray(value) ? value.map((item) => typeof item === "string" ? item : item.id) : value]));
      expect(ids(summaries.get(scope.projectId)!), scope.projectId).toEqual(ids(single));
    }
    expect(summaries.get(project(1))?.criticalOpenEntries).toHaveLength(1);
    expect(summaries.get(project(1))?.clarifyWithClientEntries).toHaveLength(1);
    expect(summaries.get(project(2))?.openAssumptionEntries).toHaveLength(1);
    expect(summaries.get(project(2))?.continuedWithHypothesisEntries).toHaveLength(1);
    expect(summaries.get(project(3))?.openQuestionsCount).toBe(0);
    expect(summaries.get(project(4))?.openQuestionsCount).toBe(0);
  });

  it("keeps the unsupplied schedule visible after closure, without adding a blocker", async () => {
    const row = entry(project(5), { code: "missing_bpu_dqe", status: "rejected", metadata: { documentDecision: {
      choices: [{ reason: "absent" }, { reason: "not_supplied" }],
      decidedAt: "2026-03-12T09:00:00Z", decidedBy: project(8), files: {}, comment: null,
    } } });
    const { client } = createInMemoryRestApi({ affaire_register_entries: [row] });
    const summary = await fetchAffaireRegisterGateSummary({ supabase: client as never, projectId: project(5) });
    expect(summary.openQuestionsCount).toBe(0);
    expect(summary.nonSupplied).toEqual([{ id: row.id, label: "DQE" }]);
  });

  it("reads every affaire in one request", async () => {
    const { client, requests } = createInMemoryRestApi({ affaire_register_entries: rows });

    await fetchAffaireRegisterGateSummaries({ supabase: client as never, scopes });

    expect(requests).toHaveLength(1);
    expect(requests[0].url.searchParams.get("project_id")).toBe(`in.(${scopes.map((scope) => scope.projectId).join(",")})`);
  });
});

describe("fetchAffaireRegisterGateSummary in one server request", () => {
  const bucketIds = (summary: Awaited<ReturnType<typeof fetchAffaireRegisterGateSummary>>) =>
    Object.fromEntries(Object.entries(summary).map(([key, value]) =>
      [key, Array.isArray(value) ? value.map((item) => typeof item === "string" ? item : item.id) : value]));

  it("reads the summary once for the five readers of the affaire page, with the answer of a single read", async () => {
    const { client, requests } = createInMemoryRestApi({ affaire_register_entries: rows });
    const scope = { supabase: client as never, projectId: project(1), versionId: version(1) };
    const alone = await fetchAffaireRegisterGateSummary(scope);
    requests.length = 0;

    // Core summary, register page, plans summary, approval and send gating, each with its own input object.
    const answers = await runInRequestScope(() => Promise.all(
      Array.from({ length: 5 }, () => fetchAffaireRegisterGateSummary({ ...scope }))
    ));

    expect(requests.map((request) => request.table)).toEqual(["affaire_register_entries"]);
    for (const answer of answers) expect(bucketIds(answer)).toEqual(bucketIds(alone));
  });

  it("shares no summary between affaires, between version scopes or with a background client", async () => {
    const { client, requests } = createInMemoryRestApi({ affaire_register_entries: rows });
    const supabase = client as never;

    const [first, other, unscoped] = await runInRequestScope(() => Promise.all([
      fetchAffaireRegisterGateSummary({ supabase, projectId: project(1), versionId: version(1) }),
      fetchAffaireRegisterGateSummary({ supabase, projectId: project(2), versionId: version(1) }),
      fetchAffaireRegisterGateSummary({ supabase, projectId: project(1), versionId: null }),
    ]));
    expect(requests).toHaveLength(3);
    expect(first.clarifyWithClientEntries).toHaveLength(1);
    expect(first.criticalOpenEntries).toHaveLength(1);
    expect(other.continuedWithHypothesisEntries).toHaveLength(1);
    // Without a version, the reserve of the older version counts too.
    expect(unscoped.criticalOpenEntries).toHaveLength(2);

    requests.length = 0;
    await runInRequestScope(() => withSupabaseReadClient(client as never, () => Promise.all([
      fetchAffaireRegisterGateSummary({ supabase, projectId: project(1), versionId: version(1) }),
      fetchAffaireRegisterGateSummary({ supabase, projectId: project(1), versionId: version(1) }),
    ])));
    expect(requests).toHaveLength(2);
  });
});

describe("a failed gate summary read in one server request", () => {
  it("does not blank every reader: they share one further attempt instead of the failure", async () => {
    let reads = 0;
    const { client, requests } = createInMemoryRestApi({ affaire_register_entries: rows }, {
      affaire_register_entries: (url, source) => {
        reads += 1;
        if (reads === 1) {
          // A timeout answered without retry.
          const refusal = new Error("statement timeout");
          refusal.name = "AbortError";
          throw refusal;
        }
        return source.filter((row) => `eq.${row.project_id}` === url.searchParams.get("project_id") && row.is_active);
      },
    });
    const scope = { supabase: client as never, projectId: project(2), versionId: null };

    const [first, second, third] = await runInRequestScope(() => Promise.allSettled([
      fetchAffaireRegisterGateSummary({ ...scope }),
      fetchAffaireRegisterGateSummary({ ...scope }),
      fetchAffaireRegisterGateSummary({ ...scope }),
    ]));

    expect(first).toMatchObject({ status: "fulfilled", value: { openQuestionsCount: 2 } });
    expect(second).toEqual(first);
    expect(third).toEqual(first);
    expect(requests).toHaveLength(2);
  });
});

describe("the gate summary of two clients in one server request", () => {
  it("never answers a member client with what a service-role client read, nor the reverse", async () => {
    const member = createInMemoryRestApi({ affaire_register_entries: rows });
    // The service-role client reaches entries the member's RLS would hide: here, one more critical reserve.
    const service = createInMemoryRestApi({ affaire_register_entries: [...rows, entry(project(1), { severity: "critical" })] });
    const scope = { projectId: project(1), versionId: version(1) };

    const [asMember, asService] = await runInRequestScope(() => Promise.all([
      fetchAffaireRegisterGateSummary({ supabase: member.client as never, ...scope }),
      fetchAffaireRegisterGateSummary({ supabase: service.client as never, ...scope }),
    ]));

    expect(asMember.criticalOpenEntries).toHaveLength(1);
    expect(asService.criticalOpenEntries).toHaveLength(2);
    expect([member.requests.length, service.requests.length]).toEqual([1, 1]);
  });
});

it("sépare les hypothèses couvertes des points actifs sans changer le filtre de version", async () => {
  const { client } = createInMemoryRestApi({ affaire_register_entries: [
    entry(project(5), { kind: "assumption", text: "Atelier", is_active: false, metadata: { briefLink: { scopeDocumentId: version(3) } } }),
    entry(project(5), { kind: "assumption", text: "Ancien", is_active: false }),
    entry(project(5), { kind: "assumption", text: "Autre version", version_id: version(2) }),
    entry(project(5), { kind: "assumption", text: "Vérifier", code: "brief_vigilance" }),
    entry(project(5), { code: "missing_cctp", text: "CCTP", status: "rejected", metadata: { documentDecision: {
      choices: [{ reason: "absent" }], decidedBy: project(5), decidedAt: "2026-03-10", comment: null, files: {},
    } } }),
  ] });
  const result = await fetchAffaireRegisterGateSummary({ supabase: client as never, projectId: project(5), versionId: version(1) });
  expect(result.openQuestionsCount).toBe(1);
  expect(result.openAssumptionEntries[0].text).toBe("Vérifier");
  expect(result.briefPoints?.map(point => point.label)).toEqual(["Document inexistant", "À traiter", "Déjà confirmé dans le périmètre"]);
});

it("affiche la réponse aux pièces manquantes à la place de l’ancienne note d’attente", async () => {
  const resolved = entry(project(6), { code: "missing_cctp", text: "CCTP", status: "validated", metadata: { documentDecision: {
    choices: [{ reason: "answered", answer: "Le descriptif suffit." }], decidedBy: project(6),
    decidedAt: "2026-03-10", comment: "Relancer le client", files: {},
  } } });
  const { client } = createInMemoryRestApi({ affaire_register_entries: [resolved] });
  const result = await fetchAffaireRegisterGateSummary({ supabase: client as never, projectId: project(6) });
  expect(result.briefPoints?.[0]).toMatchObject({ label: "Traité", resolution: "Le descriptif suffit." });
});

it("lie la décision d’absence au contrôle du document reçu sans réécrire son statut", async () => {
  const absence = entry(project(6), { code: "missing_cctp", text: "CCTP", status: "rejected", metadata: { documentDecision: {
    choices: [{ reason: "not_supplied" }], decidedBy: project(6), decidedAt: "2026-03-10", comment: null, files: {},
  } } });
  const control = entry(project(6), { kind: "assumption", text: "Contrôle", code: "brief_vigilance", metadata: { priorEntryId: absence.id } });
  const { client } = createInMemoryRestApi({ affaire_register_entries: [control, absence] });
  const result = await fetchAffaireRegisterGateSummary({ supabase: client as never, projectId: project(6) });
  expect(result.openQuestionsCount).toBe(1);
  expect(result.briefPoints?.find(p => p.id === absence.id)).toMatchObject({
    status: "rejected", reviewId: control.id, label: "Document non fourni · Pièce reçue à vérifier",
  });
});
