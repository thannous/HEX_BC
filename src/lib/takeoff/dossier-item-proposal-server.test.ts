import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The proposal runs for real from the member's request to the call it hands its reader: the dossier is sealed, its
// pieces are read from storage, the CCTP goes through the rule of what a reading receives. The model's answer is given.
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/ai/structured-ai", () => ({ callStructuredAi: vi.fn() }));
vi.mock("@/lib/ai/api-key-structured-call", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai/api-key-structured-call")>(), callApiKeyStructured: vi.fn(),
}));
vi.mock("@/lib/ai/request-settings-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai/request-settings-server")>(), resolveAiRequest: vi.fn(),
}));
vi.mock("./item-list-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("./item-list-server")>(), requireListWriter: vi.fn(async () => {}), readStoredItemList: vi.fn(async () => null),
}));
vi.mock("./item-list-sources-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("./item-list-sources-server")>(), resolveDpgfItemListSource: vi.fn(async () => null),
}));
vi.mock("./preparation-repository", async (importOriginal) => ({
  ...await importOriginal<typeof import("./preparation-repository")>(), readPreparationSourceRows: vi.fn(),
}));
vi.mock("./preparation-server", async (importOriginal) => ({
  ...await importOriginal<typeof import("./preparation-server")>(), loadPreparation: vi.fn(),
}));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { AFFAIRE_INTAKE_BUCKET } from "@/lib/affaires/intake";
import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { callApiKeyStructured } from "@/lib/ai/api-key-structured-call";
import { AI_REQUEST_KEY_MISSING, resolveAiRequest } from "@/lib/ai/request-settings-server";
import { callStructuredAi } from "@/lib/ai/structured-ai";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

import { prepareDossierItemList, projectDossierPostes } from "./dossier-item-proposal-server";
import type { DossierModelItem } from "./dossier-item-proposal";
import { createSupabaseFake } from "./metre-m3.test-utils";
import {
  CCTP_FIGURES, CCTP_NAME_FIGURE, CCTP_PRESCRIPTION, fictionalCctp, fictionalDossier, fictionalPlan, NUMBERED_CCTP_NAME, OTHER_CCTP_FIGURES, readerRequestText, type CctpFigures,
} from "./plan-reading.test-fixtures";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { buildDeducedTakeoffPreparation } from "./preparation-from-dossier";
import { readPreparationSourceRows } from "./preparation-repository";
import { loadPreparation } from "./preparation-server";

describe("postes proposés depuis les plans", () => {
  it("restitue les cinq étapes dans l’ordre et localise les repères dans les PDF d’origine", () => {
    const terminal: DossierModelItem = {
      stage: "terminals", label: "Cassette quatre voies", unit: "u", network: null, material: null, diameter: null, scope: "R+1",
      evidence: [{ page: 2, indication: "UI-3" }],
    };
    const [production, risers, metering, distribution] = [
      { ...terminal, stage: "technical_rooms", label: "CTA", evidence: [{ page: 1, indication: "CTA-1" }] },
      { ...terminal, stage: "risers", label: "Colonne primaire" },
      { ...terminal, stage: "metering", label: "Compteur d'énergie" },
      { ...terminal, stage: "floor_distribution", label: "Réseau de soufflage" },
    ] satisfies DossierModelItem[];
    const pages = [{ documentId: "plan-a", name: "Production.pdf", page: 4 }, { documentId: "plan-b", name: "R+1.pdf", page: 7 }];
    const output = projectDossierPostes([terminal, distribution, metering, risers, production,
      { ...terminal, label: "CASSETTE quatre voies", evidence: [{ page: 2, indication: "UI-4" }] },
      { ...terminal, label: "Hors des plans", evidence: [{ page: 3, indication: "REP-1" }] },
    ], pages);
    expect(output.map(({ label }) => label)).toEqual(["CTA", "Colonne primaire", "Compteur d'énergie",
      "Réseau de soufflage", "Cassette quatre voies"]);
    expect(output[0].evidence).toEqual([{ ...pages[0], indication: "CTA-1" }]);
    expect(output[4].evidence).toEqual([{ ...pages[1], indication: "UI-3" }, { ...pages[1], indication: "UI-4" }]);
  });
});

const TENANT = "aaaaaaaa-0000-4000-8000-000000000010";
const PROJECT = "aaaaaaaa-0000-4000-8000-000000000020";
const PLAN_SET = "aaaaaaaa-0000-4000-8000-000000000030";
type Piece = Awaited<ReturnType<typeof fictionalCctp>>;

const PREFERENCES = { model: "modele-fictif", reasoningEffort: "medium" } as const;
const PLAN = { ok: true, source: "chatgpt_plan", preferences: PREFERENCES, connection: null } as const;
const KEY = { ok: true, source: "personal_api_key", preferences: PREFERENCES, connection: { id: "cle-fictive", version: 3 } } as const;
const ANSWER = { data: { items: [{ stage: "floor_distribution", label: "Tube PVC",
  unit: "ml", network: null, material: "PVC", diameter: null, scope: null, evidence: [{ page: 1, indication: "Tracé PVC" }] }] } };

/** A member asks for the postes of a dossier of one plan and this CCTP, without a DPGF, on the source of their profile. */
async function requestFrom(cctp: Piece, selection: Awaited<ReturnType<typeof resolveAiRequest>> = PLAN) {
  const dossier = fictionalDossier({ tenantId: TENANT, projectId: PROJECT, planSetId: PLAN_SET }, { plan: await fictionalPlan(), pieces: [cctp] });
  const member = createSupabaseFake({ storage: { [PLAN_FILES_BUCKET]: dossier.download, [AFFAIRE_INTAKE_BUCKET]: dossier.download } });
  const context = { userId: "aaaaaaaa-0000-4000-8000-000000000001", tenantId: TENANT, tenantRole: "engineer", supabase: member.client };
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context } as never);
  vi.mocked(createServiceRoleClient).mockReturnValue(createSupabaseFake({
    tables: { takeoff_launch_requests: () => ({ data: null, error: null }) } }).client as never);
  // The pieces as the dossier lists them: no selection, no digest. The proposal seals them itself.
  const listed = dossier.sources.map((source) => ({ ...source, content_hash: null, confirmed: false }));
  vi.mocked(readPreparationSourceRows).mockClear().mockResolvedValue({ sources: listed,
    documents: new Map(dossier.documents.map((document) => [document.id, { size_bytes: document.size_bytes, upload_id: document.upload_id }])) });
  vi.mocked(loadPreparation).mockResolvedValue({ draft: buildDeducedTakeoffPreparation({ sources: listed, planSetId: PLAN_SET }) } as never);
  vi.mocked(resolveAiRequest).mockReset().mockResolvedValue(selection as never);
  vi.mocked(callStructuredAi).mockReset().mockResolvedValue(ANSWER as never);
  vi.mocked(callApiKeyStructured).mockReset().mockResolvedValue({ ...ANSWER, model: PREFERENCES.model, reasoningEffort: "medium" } as never);
  return () => prepareDossierItemList(PROJECT, { kind: "generate", planSetId: PLAN_SET });
}

/** The proposal that comes back on the plan, and the call its reader received. */
async function proposeFrom(cctp: Piece) {
  const result = await (await requestFrom(cctp))();
  if (result.kind !== "proposal") throw new Error("The request did not come back as a proposal.");
  const [call] = vi.mocked(callStructuredAi).mock.calls.map(([options]) => options);
  return { proposal: result.proposal, call };
}

describe("« Proposer depuis les plans » follows the source of « Mon profil »", () => {
  afterEach(() => { vi.unstubAllEnvs(); });
  const signed = () => vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-secret");

  it("asks the profile's source, imposed, then reads on the plan with the profile's model and effort", async () => {
    signed();
    const result = await (await requestFrom(await fictionalCctp("pdf")))();
    expect(result).toMatchObject({ kind: "proposal", proposal: { items: [{ label: "Tube PVC" }] } });
    expect(resolveAiRequest).toHaveBeenCalledWith(expect.anything(),
      { allowedSources: ["chatgpt_plan", "personal_api_key"], sourcePolicy: "profile" }, { expectedConnectionId: undefined });
    expect(callStructuredAi).toHaveBeenCalledWith(expect.objectContaining({ files: expect.any(Array) }), undefined, PREFERENCES);
    expect(callApiKeyStructured).not.toHaveBeenCalled();
  });

  it("reads on the member's key within its ceiling when the profile names the key, and never calls the plan", async () => {
    signed();
    const result = await (await requestFrom(await fictionalCctp("pdf"), KEY))();
    expect(result).toMatchObject({ kind: "proposal", proposal: { items: [{ label: "Tube PVC" }] } });
    expect(callApiKeyStructured).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tenantId: TENANT }), expect.objectContaining({
      preferences: PREFERENCES, connection: KEY.connection, ceilingNanoUsd: 5_410_000_000,
      files: [expect.objectContaining({ mimeType: "application/pdf" }), expect.objectContaining({ mimeType: "text/plain" })],
    }));
    expect(callStructuredAi).not.toHaveBeenCalled();
  });

  it("refuses with the profile's own message when the key is missing, before reading the dossier or calling anything", async () => {
    signed();
    const generate = await requestFrom(await fictionalCctp("pdf"),
      { ok: false, reason: "source_unavailable", message: AI_REQUEST_KEY_MISSING } as never);
    await expect(generate()).rejects.toMatchObject({ message: AI_REQUEST_KEY_MISSING });
    expect(readPreparationSourceRows).not.toHaveBeenCalled();
    expect(callStructuredAi).not.toHaveBeenCalled();
    expect(callApiKeyStructured).not.toHaveBeenCalled();
  });

  it("keeps the key's own refusal and words any other key failure without naming a source", async () => {
    signed();
    const generate = await requestFrom(await fictionalCctp("pdf"), KEY);
    vi.mocked(callApiKeyStructured).mockRejectedValueOnce(new ApiKeyError("AI_KEY_CEILING"));
    await expect(generate()).rejects.toMatchObject({ message: new ApiKeyError("AI_KEY_CEILING").message });
    vi.mocked(callApiKeyStructured).mockRejectedValueOnce(new Error("réponse perdue"));
    await expect(generate()).rejects.toMatchObject({ message: expect.stringMatching(/^L’IA n’a pas pu lire les plans/u) });
    expect(vi.mocked(callApiKeyStructured)).toHaveBeenCalledTimes(2);
  });
});

describe("what the proposal of postes hands its reader of the CCTP (M653-02)", () => {
  // The plan book is written at each proposal: a PDF carries its second of creation.
  const frozen = () => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T08:00:00.000Z") });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });
  const signed = () => vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "fixture-secret");

  it.each(["pdf", "text"] as const)("attaches the prescriptions of a CCTP in %s as text, without its planned quantity or its price", async (form) => {
    signed();
    const { proposal, call } = await proposeFrom(await fictionalCctp(form));
    expect(call.files!.map(({ mimeType }) => mimeType)).toEqual(["application/pdf", "text/plain"]);
    const read = await readerRequestText(call);
    expect(read).toContain(CCTP_PRESCRIPTION);
    expect(read).not.toContain(CCTP_FIGURES.quantity);
    expect(read).not.toContain(CCTP_FIGURES.price);
    expect(proposal.cctp).toEqual([form === "pdf" ? "CCTP plomberie.pdf" : "CCTP plomberie.txt"]);
  });

  it.each(["pdf", "text"] as const)("hands the same request for two CCTP in %s that differ only by planned quantity and price", async (form) => {
    signed();
    frozen();
    const request = async (figures: CctpFigures) => {
      const { call } = await proposeFrom(await fictionalCctp(form, figures));
      return { prompt: call.prompt, files: call.files };
    };
    expect(await request(OTHER_CCTP_FIGURES)).toEqual(await request(CCTP_FIGURES));
  });

  it("neither attaches nor names a CCTP without any text, and still proposes from the plans", async () => {
    signed();
    const { proposal, call } = await proposeFrom(await fictionalCctp("scan"));
    expect(call.files!.map(({ mimeType }) => mimeType)).toEqual(["application/pdf"]);
    expect(call.prompt).not.toContain("CCTP plomberie");
    expect(proposal).toMatchObject({ cctp: [], omittedCctp: ["CCTP plomberie.pdf"], items: [{ label: "Tube PVC" }] });
  });

  // The member reads the piece's own name in the proposal; the model is told the reference's rank.
  it("names to its reader a CCTP whose file name carries a number by its rank, and to the member by its name", async () => {
    signed();
    const { proposal, call } = await proposeFrom(await fictionalCctp("pdf", CCTP_FIGURES, NUMBERED_CCTP_NAME));
    expect(await readerRequestText(call)).toContain(CCTP_PRESCRIPTION);
    expect(call.prompt).toContain("Pièce de référence 1");
    expect(call.prompt).not.toMatch(new RegExp(`${CCTP_NAME_FIGURE}|logements`, "u"));
    expect(proposal.cctp).toEqual([`${NUMBERED_CCTP_NAME}.pdf`]);
  });
});
