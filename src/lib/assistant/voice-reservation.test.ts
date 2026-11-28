import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ directory: "" }));
vi.mock("@/lib/ai/chatgpt-local-store", async (original) => ({
  ...await original<object>(), localChatGptDirectory: async () => store.directory,
}));

import { claimVoiceReservation, voiceReservationExpiry, VOICE_RESERVATION_MS } from "./voice-reservation";

const owner = { userId: "11111111-1111-4111-8111-111111111111", tenantId: "22222222-2222-4222-8222-222222222222" };

beforeEach(async () => { store.directory = await mkdtemp(path.join(tmpdir(), "voice-reservation-test-")); });
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(store.directory, { recursive: true, force: true });
});

it("uses a local expiry until the provider announces one and never releases a replacement lease", async () => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const clock = vi.spyOn(Date, "now").mockReturnValue(120_000);
  const lease = await claimVoiceReservation(owner, first);
  clock.mockReturnValue(900_000);
  await expect(claimVoiceReservation(owner, second)).rejects.toThrow("fermeture");
  expect(await voiceReservationExpiry(owner, first)).toBe(120_000 + VOICE_RESERVATION_MS);
  await lease.setExpiry(1_000_000);
  clock.mockReturnValue(999_999);
  expect(await voiceReservationExpiry(owner, first)).toBe(1_000_000);
  await expect(claimVoiceReservation(owner, second)).rejects.toThrow("fermeture");
  clock.mockReturnValue(1_000_000);
  const replacement = await claimVoiceReservation(owner, second);
  await lease.release();
  expect(await voiceReservationExpiry(owner, second)).toBe(1_000_000 + VOICE_RESERVATION_MS);
  await replacement.release();
  expect(await voiceReservationExpiry(owner, second)).toBeNull();
});

it("serializes simultaneous starts for the same member across independent claimants", async () => {
  const claims = await Promise.allSettled([
    claimVoiceReservation(owner, crypto.randomUUID()), claimVoiceReservation(owner, crypto.randomUUID()),
  ]);
  expect(claims.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
});
