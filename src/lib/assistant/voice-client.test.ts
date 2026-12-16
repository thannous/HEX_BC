import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { AssistantWorkflow } from "./workflow-contract";
import type { VoiceStart } from "./voice-contract";
import { connectAssistantVoice, createVoiceDisplay, waitForVoiceIce, type VoiceConnection, type VoiceView } from "./voice-client";

class FakePeer extends EventTarget {
  iceGatheringState: RTCIceGatheringState = "gathering";
  localDescription: RTCSessionDescription | null = null;

  gathered() {
    this.iceGatheringState = "complete";
    this.localDescription = { type: "offer", sdp: "v=0\r\na=candidate:fictitious", toJSON: () => ({ type: "offer" }) };
    this.dispatchEvent(new Event("icegatheringstatechange"));
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("waits for ICE candidates and reads the final local description", async () => {
  const peer = new FakePeer();
  const settled = vi.fn();
  const offer = waitForVoiceIce(peer, new AbortController().signal).then(settled);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(settled).not.toHaveBeenCalled();
  peer.gathered();
  await offer;
  expect(settled).toHaveBeenCalledExactlyOnceWith("v=0\r\na=candidate:fictitious");
});

it("times out or aborts without returning an incomplete SDP", async () => {
  const peer = new FakePeer();
  const result = expect(waitForVoiceIce(peer, new AbortController().signal)).rejects.toThrow("WebRTC a expiré");
  await vi.advanceTimersByTimeAsync(10_000);
  await result;
  const abort = new AbortController();
  const canceled = expect(waitForVoiceIce(peer, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  abort.abort();
  await canceled;
});

it("renders media captions and trusted activity without executing data-channel commands", () => {
  const change = vi.fn<(view: VoiceView) => void>();
  const start = vi.fn();
  const display = createVoiceDisplay(change, start, vi.fn());
  display.onMedia(JSON.stringify({ type: "session.started" }));
  display.onMedia(JSON.stringify({ type: "response.event", event: { type: "response.output_item.done" } }));
  display.show({ type: "activity", label: "Comparaison de deux devis" });
  const answer = { type: "answer", id: "answer-1", text: "2 140,50 € HT." } as const;
  display.show(answer);
  display.show(answer);
  display.onMedia(JSON.stringify({ type: "session.output_transcript.delta", delta: "2 140 euros HT." }));
  expect(start).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    status: "speaking", transcript: "2 140 euros HT.",
    answers: [{ id: answer.id, text: answer.text }], activities: ["Comparaison de deux devis"],
  }));
  vi.advanceTimersByTime(1_500);
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ status: "listening" }));
});

const input: VoiceStart = {
  userId: "member", tenantId: "tenant", scope: { context: { kind: "help" } }, history: [],
  aiSettings: { source: "chatgpt_plan", model: "fixture", effort: null },
};

async function connection(
  stopResponse = () => Response.json({ ok: true, data: { status: "closed" } }),
  options?: {
    input?: VoiceStart;
    startError?: { code: string; message: string };
    patch?: () => Promise<Response>;
    showWorkflow?(workflow: AssistantWorkflow): boolean;
    beforeCapture?(voice: VoiceConnection): void;
  },
) {
  const channel = new EventTarget();
  const events = new EventTarget();
  const streamClosed = vi.fn();
  const trackStopped = vi.fn();
  const track = { enabled: true, stop: trackStopped };
  const peerClosed = vi.fn();
  const initialTrackStates: boolean[] = [];
  class Peer extends FakePeer {
    createDataChannel() { return channel; }
    addTrack(outgoing: typeof track) { initialTrackStates.push(outgoing.enabled); }
    createOffer() { return Promise.resolve({ type: "offer", sdp: "v=0 fixture" }); }
    setLocalDescription() { this.gathered(); return Promise.resolve(); }
    setRemoteDescription() {
      channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type: "session.started" }) }));
      return Promise.resolve();
    }
    close = peerClosed;
  }
  vi.stubGlobal("RTCPeerConnection", Peer);
  vi.stubGlobal("EventSource", class { addEventListener = events.addEventListener.bind(events); close = streamClosed; });
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("document", new EventTarget());
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => ({
    getTracks: () => [track], getAudioTracks: () => [track],
  }) } });
  const fetch = vi.fn(async (_url: string, request: RequestInit) => {
    if (request.method === "DELETE") return stopResponse();
    if (request.method === "PATCH") return options?.patch?.() ?? Response.json({ ok: true });
    if (options?.startError) return Response.json({ ok: false, error: options.startError }, { status: 409 });
    return Response.json({ ok: true, data: { id: "fixture-session", source: "chatgpt_plan", sdp: "v=0 answer" } });
  });
  vi.stubGlobal("fetch", fetch);
  const change = vi.fn<(view: VoiceView) => void>();
  const voice = connectAssistantVoice(options?.input ?? input, { srcObject: null } as HTMLAudioElement, change, options?.showWorkflow);
  options?.beforeCapture?.(voice);
  await vi.advanceTimersByTimeAsync(0);
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ status: options?.startError ? "error" : "listening" }));
  return { ...voice, change, fetch, peerClosed, track, trackStopped, streamClosed, initialTrackStates,
    speak: (type: string) => channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type, delta: "Parole" }) })),
    server: (data: object) => events.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })),
  };
}

it("keeps a local key error code for the profile link and closes the microphone without another request", async () => {
  const startError = { code: "AI_KEY_PROFILE_MISMATCH", message: "Vérifiez votre clé dans Mon profil." };
  const voice = await connection(undefined, { startError });
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({ errorCode: startError.code, message: startError.message }));
  expect(voice.trackStopped).toHaveBeenCalledOnce();
  expect(voice.peerClosed).toHaveBeenCalledOnce();
  expect(voice.fetch).toHaveBeenCalledOnce();
});

it("starts the outgoing track muted on request, keeps replies, then resumes it in the same session", async () => {
  const voice = await connection(undefined, { beforeCapture: (voice) => voice.setMicrophoneMuted(true) });
  expect(voice.initialTrackStates).toEqual([false]);
  expect(voice.track.enabled).toBe(false);
  voice.speak("session.output_transcript.delta");
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({
    status: "speaking", microphoneMuted: true, transcript: "Parole",
  }));
  voice.setMicrophoneMuted(false);
  expect(voice.track.enabled).toBe(true);
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({ microphoneMuted: false }));
  expect(voice.fetch.mock.calls.map(([, request]) => request.method)).toEqual(["POST"]);

  voice.setMicrophoneMuted(true);
  voice.stop();
  expect(voice.trackStopped).toHaveBeenCalledOnce();
  expect(voice.peerClosed).toHaveBeenCalledOnce();
  expect(voice.fetch).toHaveBeenLastCalledWith("/api/assistant/voice/session",
    expect.objectContaining({ method: "DELETE", body: JSON.stringify({ id: "fixture-session" }) }));
  await vi.advanceTimersByTimeAsync(0);
});

it("keeps the outgoing track off until manual mute and both page synchronizations are cleared", async () => {
  const versionId = crypto.randomUUID();
  const pending: Array<(response: Response) => void> = [];
  const voice = await connection(undefined, {
    input: { ...input, scope: { context: { kind: "estimate", versionId } }, takeoffItemId: crypto.randomUUID() },
    patch: () => new Promise((resolve) => pending.push(resolve)),
  });
  voice.selectLine(crypto.randomUUID());
  voice.selectTakeoffItem?.(crypto.randomUUID());
  expect(pending).toHaveLength(2);
  expect(voice.track.enabled).toBe(false);
  voice.setMicrophoneMuted(true);
  pending[0](Response.json({ ok: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(voice.track.enabled).toBe(false);
  voice.setMicrophoneMuted(false);
  expect(voice.track.enabled).toBe(false);
  voice.setMicrophoneMuted(true);
  pending[1](Response.json({ ok: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(voice.track.enabled).toBe(false);
  voice.setMicrophoneMuted(false);
  expect(voice.track.enabled).toBe(true);
  voice.stop();
  await vi.advanceTimersByTimeAsync(0);
});

it("closes the local peer and microphone at ten minutes while speech still resets silence", async () => {
  const voice = await connection();
  for (let i = 0; i < 12; i++) {
    await vi.advanceTimersByTimeAsync(49_000);
    voice.speak("session.input_transcript.delta");
  }
  await vi.advanceTimersByTimeAsync(11_999);
  expect(voice.peerClosed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(voice.peerClosed).toHaveBeenCalledTimes(1);
  expect(voice.trackStopped).toHaveBeenCalledTimes(1);
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({
    status: "ended", message: expect.stringContaining("10 minutes"),
  }));
});

it("dates the start of the duration limit for the voice bar, before the provider session exists", async () => {
  const requested = Date.now();
  const voice = await connection();
  const [first] = voice.fetch.mock.calls[0]!;
  expect(first).toBe("/api/assistant/voice/session");
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({ status: "listening", startedAt: requested }));
  voice.stop();
});

it("closes after 60 seconds of silence and restarts that timer on input and output transcripts", async () => {
  const voice = await connection();
  await vi.advanceTimersByTimeAsync(50_000);
  voice.speak("session.input_transcript.delta");
  await vi.advanceTimersByTimeAsync(50_000);
  voice.speak("session.output_transcript.delta");
  await vi.advanceTimersByTimeAsync(59_999);
  expect(voice.peerClosed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(voice.peerClosed).toHaveBeenCalledTimes(1);
  expect(voice.trackStopped).toHaveBeenCalledTimes(1);
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({
    status: "ended", message: expect.stringContaining("60 secondes"),
  }));
});

it("stops locally before contacting a server that no longer knows the session", async () => {
  const voice = await connection(() => Response.json({ ok: false }, { status: 404 }));
  voice.stop();
  expect(voice.peerClosed).toHaveBeenCalledTimes(1);
  expect(voice.trackStopped).toHaveBeenCalledTimes(1);
  const stopRequest = voice.fetch.mock.invocationCallOrder.at(-1)!;
  expect(voice.peerClosed.mock.invocationCallOrder[0]).toBeLessThan(stopRequest);
  expect(voice.trackStopped.mock.invocationCallOrder[0]).toBeLessThan(stopRequest);
  await vi.advanceTimersByTimeAsync(0);
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({
    status: "ended", message: expect.stringContaining("La voix est arrêtée"),
  }));
});

it("closes the local media as soon as the server reports an unrecoverable sideband loss", async () => {
  const voice = await connection();
  voice.server({ type: "ended", status: "unconfirmed", message: "Le canal de contrôle vocal a été interrompu." });
  expect(voice.peerClosed).toHaveBeenCalledTimes(1);
  expect(voice.trackStopped).toHaveBeenCalledTimes(1);
  expect(voice.streamClosed).toHaveBeenCalledTimes(1);
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({
    status: "ended", message: expect.stringContaining("Le canal de contrôle vocal a été interrompu"),
  }));
});


it("updates the selected row on the existing connection before resuming the microphone", async () => {
  const versionId = crypto.randomUUID();
  const first = crypto.randomUUID(), second = crypto.randomUUID(), third = crypto.randomUUID();
  let resolvePatch: (response: Response) => void = () => {};
  const fixture = await connection(undefined, {
    input: { ...input, scope: { context: { kind: "estimate", versionId } }, selectedLineId: first },
    patch: vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { resolvePatch = resolve; }))
      .mockResolvedValue(Response.json({ ok: true })),
  });
  fixture.selectLine(second);
  fixture.selectLine(third);
  expect(fixture.track.enabled).toBe(false);
  expect(fixture.fetch.mock.calls.map(([, request]) => request.method)).toEqual(["POST", "PATCH"]);
  resolvePatch(Response.json({ ok: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.track.enabled).toBe(true);
  expect(fixture.fetch.mock.calls.map(([, request]) => [request.method, JSON.parse(String(request.body))])).toMatchObject([
    ["POST", { selectedLineId: first }],
    ["PATCH", { id: "fixture-session", versionId, lineId: second, revision: 1 }],
    ["PATCH", { id: "fixture-session", versionId, lineId: third, revision: 2 }],
  ]);
  fixture.stop();
});

it("sends the takeoff item shown at the start and each item shown next, the microphone off meanwhile", async () => {
  const first = crypto.randomUUID(), second = crypto.randomUUID();
  let resolvePatch: (response: Response) => void = () => {};
  const fixture = await connection(undefined, {
    input: { ...input, takeoffItemId: first },
    patch: vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { resolvePatch = resolve; }))
      .mockResolvedValue(Response.json({ ok: true })),
  });
  fixture.selectTakeoffItem?.(second);
  expect(fixture.track.enabled).toBe(false);
  resolvePatch(Response.json({ ok: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.track.enabled).toBe(true);
  fixture.selectTakeoffItem?.(null);
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.fetch.mock.calls.map(([, request]) => [request.method, JSON.parse(String(request.body))])).toMatchObject([
    ["POST", { takeoffItemId: first }],
    ["PATCH", { id: "fixture-session", takeoffItemId: second, revision: 1 }],
    ["PATCH", { id: "fixture-session", takeoffItemId: null, revision: 2 }],
  ]);
  fixture.stop();
});

it("updates the voice on a sheet change even on the same item, and drops the sheet when it is hidden", async () => {
  const item = crypto.randomUUID(), first = crypto.randomUUID(), second = crypto.randomUUID();
  const fixture = await connection(undefined, {
    input: { ...input, takeoffItemId: item, takeoffPlanRef: first },
    patch: vi.fn().mockResolvedValue(Response.json({ ok: true })),
  });
  fixture.selectTakeoffItem?.(item, first);
  fixture.selectTakeoffItem?.(item, second);
  expect(fixture.track.enabled).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.track.enabled).toBe(true);
  fixture.selectTakeoffItem?.(item);
  await vi.advanceTimersByTimeAsync(0);
  const calls = fixture.fetch.mock.calls.map(([, request]) => JSON.parse(String(request.body)));
  expect(calls).toMatchObject([
    { takeoffItemId: item, takeoffPlanRef: first },
    { takeoffItemId: item, takeoffPlanRef: second, revision: 1 },
    { takeoffItemId: item, revision: 2 },
  ]);
  expect(calls[2]).not.toHaveProperty("takeoffPlanRef");
  fixture.stop();
});

it("sends the material draft the page showed at the start, then only the latest of what it shows next, the microphone on", async () => {
  const view = (productType: string) => ({ id: crypto.randomUUID(), lines: [{ id: 0, productType }] });
  const first = view("Coude"), second = view("Vanne"), third = view("Tube");
  let resolvePatch: (response: Response) => void = () => {};
  const fixture = await connection(undefined, {
    input: { ...input, materialDraftOnPage: true, materialDraftBlocked: "open", materialDraft: first },
    patch: vi.fn().mockImplementationOnce(() => new Promise<Response>((resolve) => { resolvePatch = resolve; }))
      .mockResolvedValue(Response.json({ ok: true })),
  });
  // Unchanged: nothing is sent.
  fixture.followMaterial?.({ blocked: "open", draft: first });
  fixture.followMaterial?.({ blocked: "open", draft: second });
  fixture.followMaterial?.({ blocked: "pending", draft: null });
  fixture.followMaterial?.({ blocked: null, draft: null });
  // The page checks a correction itself: the member may keep speaking meanwhile.
  expect(fixture.track.enabled).toBe(true);
  resolvePatch(Response.json({ ok: true }));
  await vi.advanceTimersByTimeAsync(0);
  fixture.followMaterial?.({ blocked: "open", draft: third });
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.fetch.mock.calls.map(([, request]) => [request.method, JSON.parse(String(request.body))])).toMatchObject([
    ["POST", { materialDraftOnPage: true, materialDraftBlocked: "open", materialDraft: first }],
    ["PATCH", { id: "fixture-session", material: { blocked: "open", draft: second }, revision: 1 }],
    ["PATCH", { id: "fixture-session", material: { blocked: null, draft: null }, revision: 2 }],
    ["PATCH", { id: "fixture-session", material: { blocked: "open", draft: third }, revision: 3 }],
  ]);
  fixture.stop();
});

it("says a correction the page refused was not applied, and stops the voice when the draft cannot be followed", async () => {
  const showWorkflow = vi.fn(() => false);
  const fixture = await connection(undefined, {
    input: { ...input, materialDraftOnPage: true }, showWorkflow, patch: async () => new Response(null, { status: 409 }),
  });
  const draft = { id: crypto.randomUUID(), lines: [{ id: 0, productType: "Coude" }] };
  fixture.server({ type: "workflow", id: crypto.randomUUID(), workflow: {
    kind: "material_correction", projectId: crypto.randomUUID(), seen: draft, operations: [{ type: "remove", lineId: 0 }],
  } });
  expect(fixture.change).toHaveBeenLastCalledWith(expect.objectContaining({ message: "La correction n’a pas été appliquée : le brouillon dit pourquoi." }));
  fixture.followMaterial?.({ blocked: "open", draft });
  await vi.advanceTimersByTimeAsync(0);
  expect(fixture.change).toHaveBeenLastCalledWith(expect.objectContaining({
    status: "error", message: "Le brouillon de matériel affiché n’a pas pu être synchronisé. Redémarrez la voix.",
  }));
});

it("accepts a trusted workflow once even when the display stream repeats it", async () => {
  const showWorkflow = vi.fn(() => false);
  const fixture = await connection(undefined, { showWorkflow });
  const workflow = {
    kind: "cctp", versionId: crypto.randomUUID(), openFirst: true, report: { items: [], nextAfterId: null, canDecide: true },
  };
  const event = { type: "workflow", id: crypto.randomUUID(), workflow };
  fixture.server({ ...event, workflow: { ...workflow, versionId: "invalid" } });
  fixture.server(event);
  fixture.server(event);
  expect(showWorkflow).toHaveBeenCalledExactlyOnceWith(workflow);
  expect(fixture.change).toHaveBeenLastCalledWith(expect.objectContaining({ message: expect.stringContaining("aperçu en cours") }));
  fixture.stop();
});
