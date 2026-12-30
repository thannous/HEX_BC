import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: vi.fn(() => ({ tenantId: "tenant-1", userId: "actor-1", supabase: {} })),
}));
vi.mock("@/lib/takeoff/launch-request-server", () => ({
  assumeTakeoffLaunchRequest: vi.fn(), launchTakeoffRelaunch: vi.fn(), stopTakeoffLaunchRequest: vi.fn(),
}));
vi.mock("@/lib/takeoff/affaire-takeoff-zone-server", () => ({ readAffaireTakeoffZone: vi.fn() }));
const cancelTakeoffLaunchRequestMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/takeoff/launch-cancel-server", () => ({ cancelTakeoffLaunchRequest: cancelTakeoffLaunchRequestMock }));
import { revalidatePath } from "next/cache";
import { cancelTakeoffLaunchRequestAction } from "@/app/dashboard/affaires/_actions/takeoff";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";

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
