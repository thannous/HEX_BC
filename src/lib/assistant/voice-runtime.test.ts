import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { LiveEvent } from "@/lib/ai/access/openai-live";
import { createVoiceRuntime, voiceDeadline } from "./voice-runtime";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fixture(page: Pick<Parameters<typeof createVoiceRuntime>[0], "getMaterial"> = {}) {
  const release = vi.fn(async () => {});
  const saveExpiry = vi.fn(async () => {});
  const send = vi.fn<(event: LiveEvent) => void>();
  const close = vi.fn();
  const answer = vi.fn<Parameters<typeof createVoiceRuntime>[0]["answer"]>(async () => "L’écart est de 2 140 euros HT.");
  let event: (value: LiveEvent) => void = () => {};
  let disconnect = () => {};
  const attach = vi.fn(async (handlers: { event(event: LiveEvent): void; disconnect(): void }) => {
    ({ event, disconnect } = handlers);
    return { send, close };
  });
  const reservationExpiresAt = Date.now() + 900_000;
  const runtime = createVoiceRuntime({
    live: { sessionId: "live_fixture", sdp: "v=0 answer", expiresAt: null, attach },
    deadline: voiceDeadline(), reservationExpiresAt, release, saveExpiry, answer, ...page,
  });
  return { ...runtime, reservationExpiresAt, release, saveExpiry, send, answer, close, attach,
    event: (value: LiveEvent) => event(value), disconnect: () => disconnect() };
}

const closed = { type: "session.closed", session: { id: "live_fixture" }, reason: "close_requested" };

it("waits on the sideband for a matching closure before releasing the slot", async () => {
  const runtime = fixture();
  await runtime.start();
  const ending = runtime.stop();
  expect(runtime.send).toHaveBeenCalledExactlyOnceWith({ type: "session.close" });
  runtime.event({ ...closed, session: { id: "another_session" } });
  expect(runtime.release).not.toHaveBeenCalled();
  runtime.event(closed);
  await expect(ending).resolves.toMatchObject({ status: "closed" });
  expect(runtime.release).toHaveBeenCalledTimes(1);
  expect(runtime.close).toHaveBeenCalledTimes(1);
});

it("retains the slot through a missing acknowledgement and releases it at provider expiry", async () => {
  const runtime = fixture();
  await runtime.start();
  const expiry = Math.ceil(Date.now() / 1000) + 120;
  runtime.event({ type: "session.started", session: { id: "live_fixture", expires_at: expiry } });
  expect(runtime.saveExpiry).toHaveBeenCalledWith(expiry * 1000);
  const ending = runtime.stop();
  await vi.advanceTimersByTimeAsync(4_000);
  await expect(ending).resolves.toMatchObject({ status: "unconfirmed" });
  expect(runtime.release).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(expiry * 1000 - Date.now());
  expect(runtime.release).toHaveBeenCalledTimes(1);
});

it("reattaches to the same session after a lost socket and closes it", async () => {
  const runtime = fixture();
  await runtime.start();
  runtime.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(runtime.attach).toHaveBeenCalledTimes(2);
  expect(runtime.send).toHaveBeenCalledExactlyOnceWith({ type: "session.close" });
  runtime.event(closed);
  await expect(runtime.stop()).resolves.toMatchObject({ status: "closed" });
});

it("enforces silence and ten minutes independently of the browser", async () => {
  const silent = fixture();
  await silent.start();
  await vi.advanceTimersByTimeAsync(59_999);
  expect(silent.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(silent.send).toHaveBeenCalledWith({ type: "session.close" });
  silent.event(closed);
  await expect(silent.stop()).resolves.toMatchObject({ message: expect.stringContaining("60 secondes") });

  const active = fixture();
  await active.start();
  for (let i = 0; i < 12; i++) {
    await vi.advanceTimersByTimeAsync(49_000);
    active.event({ type: "session.input_transcript.delta", delta: "parole", end_ms: 49_000 * (i + 1) });
  }
  await vi.advanceTimersByTimeAsync(11_999);
  expect(active.send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(active.send).toHaveBeenCalledWith({ type: "session.close" });
  active.event(closed);
  await expect(active.stop()).resolves.toMatchObject({ message: expect.stringContaining("10 minutes") });
});

it("dispatches one assistant answer for a trusted delegation correlated with the spoken question", async () => {
  const runtime = fixture();
  await runtime.start();
  runtime.event({ type: "response.event", event: { type: "response.output_item.done" } });
  const display = vi.fn();
  runtime.subscribe(display);
  runtime.answer.mockResolvedValueOnce("L’écart est de 2 140,50 € HT.");
  const delegation = { type: "session.delegation.created", delegation: { target: "client", id: "question" }, offset_ms: 800 };
  runtime.event(delegation);
  runtime.event({ type: "session.input_transcript.delta", delta: "Quel est l’écart ?", end_ms: 830 });
  runtime.event(delegation);
  await vi.advanceTimersByTimeAsync(500);
  expect(runtime.answer).toHaveBeenCalledTimes(1);
  expect(runtime.answer.mock.calls[0]?.[0]).toBe("Quel est l’écart ?");
  expect(display).toHaveBeenCalledWith({ type: "answer", id: "question", text: "L’écart est de 2 140,50 € HT." });
  expect(runtime.send).toHaveBeenCalledWith(expect.objectContaining({
    type: "session.commentary.append", delegation_id: "question", content: "L’écart est de 2 140,50 € HT.",
  }));
  runtime.event(closed);
});

it("never bills the same fragment again when the transcript arrives out of order", async () => {
  const runtime = fixture();
  await runtime.start();
  runtime.event({ type: "session.input_transcript.delta", delta: "à la V4 ?", end_ms: 850 });
  runtime.event({ type: "session.input_transcript.delta", delta: "Compare la V3 ", end_ms: 800 });
  runtime.event({ type: "session.delegation.created", delegation: { target: "client", id: "first" }, offset_ms: 900 });
  await vi.advanceTimersByTimeAsync(500);
  runtime.event({ type: "session.delegation.created", delegation: { target: "client", id: "second" }, offset_ms: 1_000 });
  await vi.advanceTimersByTimeAsync(500);
  expect(runtime.answer).toHaveBeenCalledExactlyOnceWith("Compare la V3 à la V4 ?", expect.any(Array), expect.any(AbortSignal), expect.any(Function), undefined, undefined, undefined);
  runtime.event(closed);
});

it("answers with the material draft the page showed when the member spoke, not the one it shows once the words arrive", async () => {
  const shown = { blocked: "open" as const, draft: { id: "6d1f0000-0000-4000-8000-0000000000c1", lines: [{ id: 0, productType: "Coude" }, { id: 1, productType: "Vanne" }] } };
  let material: NonNullable<ReturnType<NonNullable<Parameters<typeof createVoiceRuntime>[0]["getMaterial"]>>> = shown;
  const runtime = fixture({ getMaterial: () => material });
  await runtime.start();
  runtime.event({ type: "session.input_transcript.delta", delta: "La deuxième, c’est 8.", end_ms: 800 });
  runtime.event({ type: "session.delegation.created", delegation: { target: "client", id: "correction" }, offset_ms: 900 });
  // The member removes the second line by hand while the last words of the question are awaited.
  material = { blocked: "open", draft: { ...shown.draft, lines: [shown.draft.lines[0]] } };
  await vi.advanceTimersByTimeAsync(500);
  expect(runtime.answer).toHaveBeenCalledExactlyOnceWith("La deuxième, c’est 8.", expect.any(Array), expect.any(AbortSignal),
    expect.any(Function), undefined, undefined, shown);
  runtime.event(closed);
});

it.each([
  { arrival: "during the first answer", firstPending: false, late: false },
  { arrival: "after the third delegation", firstPending: false, late: true },
  { arrival: "while the first transcript is pending", firstPending: true, late: false },
])("excludes rejected speech arriving $arrival", async ({ firstPending, late }) => {
  const runtime = fixture();
  const firstAnswer = Promise.withResolvers<string>();
  runtime.answer.mockReturnValueOnce(firstAnswer.promise);
  await runtime.start();

  const transcript = (delta: string, end_ms: number) => runtime.event({ type: "session.input_transcript.delta", delta, end_ms });
  const delegate = (id: string, offset_ms: number) => runtime.event({
    type: "session.delegation.created", delegation: { target: "client", id }, offset_ms,
  });
  transcript("Quel est l’écart ?", 800);
  delegate("first", 900);
  if (!firstPending) await vi.advanceTimersByTimeAsync(500);

  transcript("Quel est le total ", 3_400);
  if (!late) transcript("de la V3 ?", 3_530);
  delegate("rejected", 3_500);
  expect(runtime.send).toHaveBeenCalledWith(expect.objectContaining({
    type: "session.commentary.append", delegation_id: "rejected", content: expect.stringContaining("déjà en cours"),
  }));
  if (firstPending) await vi.advanceTimersByTimeAsync(500);
  expect(runtime.answer).toHaveBeenCalledTimes(1);
  firstAnswer.resolve("L’écart est de 50 € HT.");
  await vi.advanceTimersByTimeAsync(0);

  transcript("Donnez seulement le total de la V4.", 5_900);
  delegate("third", 6_000);
  if (late) transcript("de la V3 ?", 3_530);
  await vi.advanceTimersByTimeAsync(500);

  expect(runtime.answer.mock.calls.map(([question]) => question)).toEqual([
    "Quel est l’écart ?", "Donnez seulement le total de la V4.",
  ]);
  runtime.event(closed);
});

it("publishes the lost-sideband end as soon as reattachment fails", async () => {
  const runtime = fixture();
  const display = vi.fn();
  runtime.subscribe(display);
  await runtime.start();
  runtime.attach.mockRejectedValueOnce(new Error("sideband unavailable"));
  runtime.disconnect();
  await vi.advanceTimersByTimeAsync(0);
  expect(display).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    type: "ended", status: "unconfirmed",
    message: expect.stringMatching(/canal de contrôle vocal a été interrompu.*redémarrer au plus tard/),
  }));
  expect(runtime.release).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(runtime.reservationExpiresAt - Date.now());
  expect(runtime.release).toHaveBeenCalledTimes(1);
});
