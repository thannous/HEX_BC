import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { rpc, assertAccess } = vi.hoisted(() => ({ rpc: vi.fn(), assertAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({ rpc }) }));
vi.mock("@/lib/takeoff/preparation-repository", () => ({ assertPreparationProjectAccess: assertAccess }));

import {
  cancelTakeoffLaunchRequest, describeCanceledTakeoffRequest, readTakeoffCancelers, TAKEOFF_CANCEL_NOT_OPEN_MESSAGE,
  TAKEOFF_CANCEL_STARTED_MESSAGE,
} from "@/lib/takeoff/launch-cancel-server";

const TENANT = "44444444-4444-4444-8444-444444444444";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const REQUEST = "33333333-3333-4333-8333-333333333333";
const MEMBER = "55555555-5555-4555-8555-555555555551";
const OTHER = "55555555-5555-4555-8555-555555555552";
const context = { tenantId: TENANT, userId: MEMBER } as never;
const answer = (outcome: string, state = "superseded") => ({ data: [{ outcome, request_state: state }], error: null });

describe("cancelTakeoffLaunchRequest", () => {
  beforeEach(() => {
    rpc.mockReset();
    assertAccess.mockReset().mockResolvedValue(undefined);
  });

  it("cancels a launch that waits, for the member who asked, after the preparation's write rule", async () => {
    rpc.mockResolvedValue(answer("canceled"));
    await expect(cancelTakeoffLaunchRequest({ context, projectId: PROJECT, requestId: REQUEST })).resolves.toEqual({
      outcome: "canceled", message: "Lancement annulé par vous avant son démarrage. Le métré se relance depuis ses options." });
    expect(assertAccess).toHaveBeenCalledWith(context, PROJECT, true);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("cancel_takeoff_launch_request",
      { p_tenant_id: TENANT, p_project_id: PROJECT, p_actor: MEMBER, p_request_id: REQUEST });
  });

  it("asks nothing of the database for a member the preparation's rule refuses", async () => {
    assertAccess.mockRejectedValue(new Error("Refusé"));
    await expect(cancelTakeoffLaunchRequest({ context, projectId: PROJECT, requestId: REQUEST })).rejects.toThrow("Refusé");
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    [answer("started", "admitted"), 409, TAKEOFF_CANCEL_STARTED_MESSAGE],
    [answer("not_open"), 409, TAKEOFF_CANCEL_NOT_OPEN_MESSAGE],
    [{ data: null, error: { code: "42501", message: "TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE" } }, 403,
      "Votre rôle ne permet pas d’annuler le lancement du métré de cette affaire."],
    [{ data: null, error: { code: "P0002", message: "TAKEOFF_LAUNCH_REQUEST_NOT_FOUND" } }, 404,
      "Ce lancement n’existe plus sur cette affaire. Rechargez l’affaire."],
  ])("says in French why a cancel is refused (%#)", async (reply, status, message) => {
    rpc.mockResolvedValue(reply);
    await expect(cancelTakeoffLaunchRequest({ context, projectId: PROJECT, requestId: REQUEST }))
      .rejects.toMatchObject({ status, message });
  });
});

describe("who canceled a launch, as the reader names them", () => {
  const canceled = (by: string) => ({ state: "superseded", reason_code: "CANCELED_BY_MEMBER", reason_details: { canceled_by: by } });

  it("says « vous » to its canceler and another member's name to the others, read under the reader's session", async () => {
    const from = vi.fn(() => ({ select: () => ({ in: async (_column: string, ids: string[]) => ({
      data: ids.map((id) => ({ id, full_name: " Jeanne Martin " })), error: null }) }) }));
    const names = await readTakeoffCancelers({ supabase: { from } as never, userId: MEMBER }, [canceled(MEMBER), canceled(OTHER)]);
    expect(from).toHaveBeenCalledExactlyOnceWith("profiles");
    expect(describeCanceledTakeoffRequest(canceled(MEMBER), names))
      .toBe("Lancement annulé par vous avant son démarrage. Le métré se relance depuis ses options.");
    expect(describeCanceledTakeoffRequest(canceled(OTHER), names))
      .toBe("Lancement annulé par Jeanne Martin avant son démarrage. Le métré se relance depuis ses options.");
  });

  it("names nobody when the name cannot be read, and reads no profile for a request set aside by a relaunch", async () => {
    const from = vi.fn(() => ({ select: () => ({ in: async () => ({ data: null, error: { message: "refusé" } }) }) }));
    const names = await readTakeoffCancelers({ supabase: { from } as never, userId: MEMBER }, [canceled(OTHER)]);
    expect(describeCanceledTakeoffRequest(canceled(OTHER), names))
      .toBe("Lancement annulé avant son démarrage. Le métré se relance depuis ses options.");
    from.mockClear();
    await readTakeoffCancelers({ supabase: { from } as never, userId: MEMBER },
      [{ state: "superseded", reason_code: null, reason_details: { request_id: REQUEST } }]);
    expect(from).not.toHaveBeenCalled();
  });
});
