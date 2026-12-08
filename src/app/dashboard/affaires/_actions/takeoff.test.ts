import { beforeEach, describe, expect, it, vi } from "vitest";

const createTakeoffJobFromPlanSetMock = vi.hoisted(() => vi.fn());
const findTakeoffJobForPlanSetLaunchMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const assertConfirmedTakeoffPreparationMock = vi.hoisted(() => vi.fn());
const triggerTakeoffJobProcessingMock = vi.hoisted(() => vi.fn());
const duplicateEstimateVersionMock = vi.hoisted(() => vi.fn());
const recordCopyMock = vi.hoisted(() => vi.fn());
const findCopyReceiptMock = vi.hoisted(() => vi.fn().mockResolvedValue(null));
const unexpectedMutationMock = vi.hoisted(() => vi.fn());
const isTakeoffLaunchActiveMock = vi.hoisted(() => vi.fn().mockResolvedValue(false));
const persistTakeoffDispatchOutcomeMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(true)
);

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/estimates/version-variant-server", () => ({
  duplicateEstimateVersion: duplicateEstimateVersionMock,
}));

vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: vi.fn(() => ({
    tenantId: "tenant-1",
    userId: "actor-1",
    supabase: { from: () => ({ delete: unexpectedMutationMock }) },
  })),
}));
vi.mock("@/lib/ai/chatgpt-takeoff", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai/chatgpt-takeoff")>(),
  getConfirmedTakeoffExecutionOwner: vi.fn().mockResolvedValue({ execution_provider: "chatgpt_local", execution_host_id: "fixture-host" }),
}));

vi.mock("@/lib/takeoff/server", () => ({
  createTakeoffJobFromPlanSet: createTakeoffJobFromPlanSetMock,
  findTakeoffJobForPlanSetLaunch: findTakeoffJobForPlanSetLaunchMock,
}));
vi.mock("@/lib/takeoff/preparation-server", () => ({ assertConfirmedTakeoffPreparation: assertConfirmedTakeoffPreparationMock }));
vi.mock("@/lib/takeoff/preparation-copy-provenance-server", () => ({ recordTakeoffPreparationCopy: recordCopyMock, findTakeoffPreparationCopyReceipt: findCopyReceiptMock }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({
  rpc: unexpectedMutationMock,
  from: () => ({ delete: unexpectedMutationMock }),
}) }));

vi.mock("@/lib/takeoff/edge-trigger", () => ({
  triggerTakeoffJobProcessing: triggerTakeoffJobProcessingMock,
}));

vi.mock("@/lib/takeoff/dispatch-state", () => ({
  persistTakeoffDispatchOutcome: persistTakeoffDispatchOutcomeMock,
}));
vi.mock("@/lib/takeoff/launch-request-server", () => ({
  isTakeoffLaunchActive: isTakeoffLaunchActiveMock, assumeTakeoffLaunchRequest: vi.fn(), launchTakeoffRelaunch: vi.fn(),
  readAffaireTakeoffLaunchState: vi.fn(),
}));
vi.mock("@/lib/takeoff/affaire-takeoff-zone-server", () => ({ readAffaireTakeoffZone: vi.fn() }));
const cancelTakeoffLaunchRequestMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/launch-cancel-server", () => ({ cancelTakeoffLaunchRequest: cancelTakeoffLaunchRequestMock }));
import { revalidatePath } from "next/cache";
import {
  cancelTakeoffLaunchRequestAction,
  launchTakeoffFromPlanSet,
  launchTakeoffFromSourceVersionPlanSet,
} from "@/app/dashboard/affaires/_actions/takeoff";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PLAN_SET_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const JOB_ID = "44444444-4444-4444-8444-444444444444";

describe("launchTakeoffFromPlanSet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns a durable recovery state when the immediate trigger fails", async () => {
    createTakeoffJobFromPlanSetMock.mockResolvedValue({ id: JOB_ID });
    triggerTakeoffJobProcessingMock.mockResolvedValue({
      triggered: false,
      correlationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });

    await expect(
      launchTakeoffFromPlanSet({
        projectId: PROJECT_ID,
        planSetId: PLAN_SET_ID,
        versionId: VERSION_ID,
        level: "C", provider: "chatgpt",
      })
    ).resolves.toMatchObject({
      jobId: JOB_ID,
      dispatch: {
        status: "queued_for_recovery",
        correlationId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        persisted: true,
      },
    });
  });

  it("does not claim durable recovery when dispatch persistence also fails", async () => {
    createTakeoffJobFromPlanSetMock.mockResolvedValue({ id: JOB_ID });
    triggerTakeoffJobProcessingMock.mockResolvedValue({
      triggered: false,
      correlationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      statusCode: null,
      outcome: "timeout",
    });
    persistTakeoffDispatchOutcomeMock.mockResolvedValueOnce(false);

    await expect(
      launchTakeoffFromPlanSet({
        projectId: PROJECT_ID,
        planSetId: PLAN_SET_ID,
        versionId: VERSION_ID,
        level: "C", provider: "chatgpt",
      })
    ).resolves.toMatchObject({
      jobId: JOB_ID,
      dispatch: {
        status: "persistence_unconfirmed",
        correlationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        persisted: false,
      },
    });
  });
});

describe("launchTakeoffFromSourceVersionPlanSet", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("requires an explicit ChatGPT provider before copying a source version", async () => {
    await expect(launchTakeoffFromSourceVersionPlanSet({
      projectId: PROJECT_ID, planSetId: PLAN_SET_ID, sourceVersionId: VERSION_ID, preparationRevision: 2, level: "C",
    })).rejects.toMatchObject({ status: 422, code: "BAD_REQUEST" });
    expect(duplicateEstimateVersionMock).not.toHaveBeenCalled();
    expect(createTakeoffJobFromPlanSetMock).not.toHaveBeenCalled();
  });

  it("keeps the normal copied draft and its receipt when launch creation fails", async () => {
    duplicateEstimateVersionMock.mockResolvedValue({ version_id: VERSION_ID });
    createTakeoffJobFromPlanSetMock.mockRejectedValue(new Error("launch failed"));

    await expect(
      launchTakeoffFromSourceVersionPlanSet({
        projectId: PROJECT_ID,
        planSetId: PLAN_SET_ID,
        sourceVersionId: "55555555-5555-4555-8555-555555555555",
        level: "C", provider: "chatgpt",
        preparationRevision: 2,
      }),
    ).rejects.toThrow("launch failed");

    expect(recordCopyMock).toHaveBeenCalledOnce();
    expect(unexpectedMutationMock).not.toHaveBeenCalled();
  });

  it("requires confirmed preparation before creating a business version", async () => {
    assertConfirmedTakeoffPreparationMock.mockRejectedValueOnce(new Error("Confirmez la préparation"));
    await expect(launchTakeoffFromSourceVersionPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID, sourceVersionId: VERSION_ID, preparationRevision: 2, level: "C", provider: "chatgpt" }))
      .rejects.toThrow("Confirmez la préparation");
    expect(duplicateEstimateVersionMock).not.toHaveBeenCalled();
    expect(createTakeoffJobFromPlanSetMock).not.toHaveBeenCalled();
  });

  it("recovers an existing launch after a lost response without duplicating the version", async () => {
    findTakeoffJobForPlanSetLaunchMock.mockResolvedValueOnce({ id: JOB_ID, estimate_version_id: VERSION_ID });
    triggerTakeoffJobProcessingMock.mockResolvedValue({ triggered: true, correlationId: "replayed" });
    const result = await launchTakeoffFromSourceVersionPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID, sourceVersionId: VERSION_ID, preparationRevision: 2, level: "C", provider: "chatgpt" });
    expect(result).toMatchObject({ jobId: JOB_ID, versionId: VERSION_ID });
    expect(duplicateEstimateVersionMock).not.toHaveBeenCalled();
    expect(createTakeoffJobFromPlanSetMock).not.toHaveBeenCalled();
  });

  it("returns the existing job while preserving the extra copy from a concurrent launch", async () => {
    const winnerVersion = "77777777-7777-4777-8777-777777777777";
    duplicateEstimateVersionMock.mockResolvedValue({ version_id: VERSION_ID });
    createTakeoffJobFromPlanSetMock.mockResolvedValue({ id: JOB_ID, estimate_version_id: winnerVersion });
    triggerTakeoffJobProcessingMock.mockResolvedValue({ triggered: true, correlationId: "winner" });
    const result = await launchTakeoffFromSourceVersionPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID, sourceVersionId: VERSION_ID, preparationRevision: 2, level: "C", provider: "chatgpt" });
    expect(result.versionId).toBe(winnerVersion);
    expect(unexpectedMutationMock).not.toHaveBeenCalled();
  });

  it("records the returned normal copy before launch and never deletes it when dispatch fails", async () => {
    duplicateEstimateVersionMock.mockResolvedValue({ version_id: VERSION_ID });
    createTakeoffJobFromPlanSetMock.mockResolvedValue({ id: JOB_ID, estimate_version_id: VERSION_ID });
    triggerTakeoffJobProcessingMock.mockRejectedValueOnce(new Error("dispatch interrupted"));
    await expect(launchTakeoffFromSourceVersionPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID,
      sourceVersionId: "55555555-5555-4555-8555-555555555555", preparationRevision: 2, level: "C", provider: "chatgpt" })).rejects.toThrow("dispatch interrupted");
    expect(recordCopyMock).toHaveBeenCalledWith(expect.objectContaining({ sourceVersionId: "55555555-5555-4555-8555-555555555555", targetVersionId: VERSION_ID, projectId: PROJECT_ID, preparationRevision: 2 }));
    expect(recordCopyMock.mock.invocationCallOrder[0]).toBeLessThan(createTakeoffJobFromPlanSetMock.mock.invocationCallOrder[0]);
    expect(unexpectedMutationMock).not.toHaveBeenCalled();
  });

  it("preserves a normal copy whose job persisted before the creation response was lost", async () => {
    duplicateEstimateVersionMock.mockResolvedValue({ version_id: VERSION_ID });
    createTakeoffJobFromPlanSetMock.mockRejectedValueOnce(new Error("creation response lost"));
    await expect(launchTakeoffFromSourceVersionPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID,
      sourceVersionId: "55555555-5555-4555-8555-555555555555", preparationRevision: 2, level: "C", provider: "chatgpt" })).rejects.toThrow("creation response lost");
    expect(unexpectedMutationMock).not.toHaveBeenCalled();
  });

  it("preserves a draft when recording its creation receipt fails", async () => {
    duplicateEstimateVersionMock.mockResolvedValue({ version_id: VERSION_ID });
    recordCopyMock.mockRejectedValueOnce(new Error("receipt unavailable"));
    await expect(launchTakeoffFromSourceVersionPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID,
      sourceVersionId: "55555555-5555-4555-8555-555555555555", preparationRevision: 2, level: "C", provider: "chatgpt" })).rejects.toThrow("receipt unavailable");
    expect(createTakeoffJobFromPlanSetMock).not.toHaveBeenCalled();
    expect(unexpectedMutationMock).not.toHaveBeenCalled();
  });

  it("resumes a receipt-persisted ordinary copy instead of creating another version", async () => {
    findCopyReceiptMock.mockResolvedValueOnce({ targetVersionId: VERSION_ID });
    createTakeoffJobFromPlanSetMock.mockResolvedValue({ id: JOB_ID, estimate_version_id: VERSION_ID });
    triggerTakeoffJobProcessingMock.mockResolvedValue({ triggered: true, correlationId: "resumed-copy" });
    const result = await launchTakeoffFromSourceVersionPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID,
      sourceVersionId: "55555555-5555-4555-8555-555555555555", preparationRevision: 2, level: "C", provider: "chatgpt" });
    expect(result.versionId).toBe(VERSION_ID);
    expect(duplicateEstimateVersionMock).not.toHaveBeenCalled();
    expect(recordCopyMock).not.toHaveBeenCalled();
    expect(unexpectedMutationMock).not.toHaveBeenCalled();
  });
});

// Once the automatic start is on, an analysis of the affaire is a launch request (launch-request-server.ts): a launch on a
// version would create a job the « one admitted request per affaire » rule does not count. Its replay still answers.
describe("a launch on a version once the automatic start is on", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isTakeoffLaunchActiveMock.mockResolvedValue(true);
  });

  it("is refused before any job, and a lost answer of a launch made before still finds its job", async () => {
    findTakeoffJobForPlanSetLaunchMock.mockResolvedValueOnce(null);
    const launch = () => launchTakeoffFromPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID, versionId: VERSION_ID, preparationRevision: 2, level: "C", provider: "chatgpt" });
    await expect(launch()).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(createTakeoffJobFromPlanSetMock).not.toHaveBeenCalled();
    findTakeoffJobForPlanSetLaunchMock.mockResolvedValueOnce({ id: JOB_ID, estimate_version_id: VERSION_ID, status: "completed" });
    expect(await launch()).toMatchObject({ jobId: JOB_ID, existingStatus: "completed" });
    expect(createTakeoffJobFromPlanSetMock).not.toHaveBeenCalled();
  });

  it("is refused before a draft is copied from a source version", async () => {
    findTakeoffJobForPlanSetLaunchMock.mockResolvedValueOnce(null);
    await expect(launchTakeoffFromSourceVersionPlanSet({ projectId: PROJECT_ID, planSetId: PLAN_SET_ID, sourceVersionId: VERSION_ID, preparationRevision: 2, level: "C", provider: "chatgpt" }))
      .rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(duplicateEstimateVersionMock).not.toHaveBeenCalled();
    expect(createTakeoffJobFromPlanSetMock).not.toHaveBeenCalled();
  });
});

// « Annuler ce lancement »: the member's own context, the affaire's takeoff views read again, a refusal said as it was.
describe("cancelTakeoffLaunchRequestAction", () => {
  const PROJECT = "11111111-1111-4111-8111-111111111111";
  const REQUEST = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    cancelTakeoffLaunchRequestMock.mockReset();
    vi.mocked(revalidatePath).mockClear();
  });

  it("cancels the launch as the signed-in member and reads the affaire's takeoff views again", async () => {
    cancelTakeoffLaunchRequestMock.mockResolvedValue({ outcome: "canceled", message: "Lancement annulé." });
    await expect(cancelTakeoffLaunchRequestAction({ projectId: PROJECT.toUpperCase(), requestId: REQUEST }))
      .resolves.toEqual({ ok: true, data: { outcome: "canceled", message: "Lancement annulé." } });
    expect(cancelTakeoffLaunchRequestMock).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      projectId: PROJECT, requestId: REQUEST, context: expect.objectContaining({ userId: "actor-1" }) }));
    expect(vi.mocked(revalidatePath).mock.calls.map(([path]) => path))
      .toEqual([`/dashboard/affaires/${PROJECT}`, `/dashboard/affaires/${PROJECT}/takeoff`]);
  });

  it("answers a refused cancel with its French reason and reads nothing again", async () => {
    cancelTakeoffLaunchRequestMock.mockRejectedValue(new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, retryable: false,
      message: "Le métré a déjà démarré : il ne peut plus être annulé. Suivez-le dans le centre d’activité." }));
    await expect(cancelTakeoffLaunchRequestAction({ projectId: PROJECT, requestId: REQUEST })).resolves.toMatchObject({
      ok: false, error: { status: 409, message: "Le métré a déjà démarré : il ne peut plus être annulé. Suivez-le dans le centre d’activité." } });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});
