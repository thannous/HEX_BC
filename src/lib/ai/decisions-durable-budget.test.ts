import { afterEach, expect, it, vi } from "vitest";

import { reserveDurableDecisionsCall } from "@/lib/ai/decisions-durable-budget";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

const member = {
  tenantId: "a0b00000-0000-4000-8000-000000000001",
  userId: "a0b00000-0000-4000-8000-000000000002",
};
const scopeId = "a0b00000-0000-4000-8000-000000000003";
const reservationId = "a0b00000-0000-4000-8000-000000000004";
const limits = {
  usageKey: "assistant_cctp",
  scopeLimit: 120_000,
  memberLimit: 600_000,
  scopeLimitReason: "Le plafond de suggestions de cette revue est atteint.",
};
const reservation = { data: { status: "reserved", reservation_id: reservationId }, error: null };

function useFakeDatabase(reserveResponse: unknown) {
  const reserveRequest = { abortSignal: vi.fn().mockResolvedValue(reserveResponse) };
  const settleRequest = { abortSignal: vi.fn().mockResolvedValue({ data: true, error: null }) };
  const rpc = vi.fn().mockReturnValueOnce(reserveRequest).mockReturnValueOnce(settleRequest);
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
  return { rpc, reserveRequest, settleRequest };
}

function reserve() {
  return reserveDurableDecisionsCall(member, scopeId, 6_200, limits);
}

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

it("reserves both scopes in one RPC and settles once with the provider's actual total", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const { rpc, reserveRequest, settleRequest } = useFakeDatabase(reservation);

  const handle = await reserve();
  if ("refused" in handle) throw new Error(handle.refused);

  expect(rpc.mock.calls).toEqual([["reserve_decisions_budget", {
    p_tenant_id: member.tenantId,
    p_user_id: member.userId,
    p_usage_key: "assistant_cctp",
    p_scope_id: scopeId,
    p_reserved_tokens: 6_200,
    p_scope_limit: 120_000,
    p_member_limit: 600_000,
  }]]);
  expect(timeout).toHaveBeenNthCalledWith(1, 5_000);
  expect(reserveRequest.abortSignal).toHaveBeenCalledExactlyOnceWith(timeout.mock.results[0].value);

  const first = handle.finish({ total_tokens: 1_234 });
  const second = handle.finish({ total_tokens: 0 });
  expect(second).toBe(first);
  await first;

  expect(rpc.mock.calls.slice(1)).toEqual([["settle_decisions_budget", {
    p_reservation_id: reservationId,
    p_consumed_tokens: 1_234,
  }]]);
  expect(timeout).toHaveBeenNthCalledWith(2, 5_000);
  expect(settleRequest.abortSignal).toHaveBeenCalledExactlyOnceWith(timeout.mock.results[1].value);
});

it("passes a confirmed zero-token usage through to the settlement RPC", async () => {
  const { rpc } = useFakeDatabase(reservation);
  const handle = await reserve();
  if ("refused" in handle) throw new Error(handle.refused);

  await handle.finish({ total_tokens: 0 });

  expect(rpc.mock.calls.slice(1)).toEqual([["settle_decisions_budget", {
    p_reservation_id: reservationId,
    p_consumed_tokens: 0,
  }]]);
});

it.each([
  ["a failed or expired provider call", null],
  ["an invalid usage count", { total_tokens: Number.NaN }],
])("leaves the full reserve charged after %s", async (_scenario, usage) => {
  const { rpc } = useFakeDatabase(reservation);
  const handle = await reserve();
  if ("refused" in handle) throw new Error(handle.refused);

  await handle.finish(usage);

  expect(rpc.mock.calls.slice(1)).toEqual([["settle_decisions_budget", { p_reservation_id: reservationId }]]);
});

it.each([
  ["scope_limit", limits.scopeLimitReason],
  ["member_limit", "Votre plafond estimatif de suggestions dans cette entreprise est atteint."],
])("returns a refusal without a settlement handle on %s", async (status, refused) => {
  const { rpc } = useFakeDatabase({ data: { status }, error: null });

  await expect(reserve()).resolves.toEqual({ refused });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("reserve_decisions_budget", expect.objectContaining({
    p_scope_id: scopeId,
    p_user_id: member.userId,
  }));
});

it.each([
  ["a database error", { data: reservation.data, error: { message: "private diagnostic" } }],
  ["a malformed reservation", { data: { status: "reserved", reservation_id: "invalid" }, error: null }],
])("fails closed with a readable response on %s", async (_scenario, response) => {
  const { rpc } = useFakeDatabase(response);

  const result = await reserve();
  expect(result).toEqual({ refused: expect.stringMatching(/plafond.+indisponible/i) });
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("fails closed on a reservation timeout", async () => {
  const { rpc, reserveRequest } = useFakeDatabase(reservation);
  reserveRequest.abortSignal.mockRejectedValueOnce(new DOMException("Private detail", "TimeoutError"));

  await expect(reserve()).resolves.toEqual({ refused: expect.stringMatching(/plafond.+indisponible/i) });
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("fails closed when no privileged client is configured", async () => {
  vi.mocked(createServiceRoleClient).mockImplementationOnce(() => { throw new Error("Missing credentials"); });

  await expect(reserve()).resolves.toEqual({ refused: expect.stringMatching(/plafond.+indisponible/i) });
});

it.each([
  ["a database error", { data: null, error: { message: "private diagnostic" } }],
  ["a malformed response", { data: null, error: null }],
])("does not reattempt a settlement or expose private details after %s", async (_scenario, response) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { rpc, settleRequest } = useFakeDatabase(reservation);
  settleRequest.abortSignal.mockResolvedValueOnce(response);
  const handle = await reserve();
  if ("refused" in handle) throw new Error(handle.refused);

  await expect(handle.finish({ total_tokens: 1_234 })).resolves.toBeUndefined();
  await handle.finish(null);

  expect(rpc.mock.calls.slice(1)).toEqual([["settle_decisions_budget", {
    p_reservation_id: reservationId,
    p_consumed_tokens: 1_234,
  }]]);
  expect(warn.mock.calls).toEqual([["Impossible de solder une réservation Decisions."]]);
});
