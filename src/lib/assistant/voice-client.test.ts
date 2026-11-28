import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { VoiceStart } from "./voice-contract";
import { connectAssistantVoice, createVoiceDisplay, waitForVoiceIce, type VoiceView } from "./voice-client";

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
  userId: "member", tenantId: "tenant", scope: { kind: "page", context: { kind: "help" } }, history: [],
  aiSettings: { source: "chatgpt_plan", model: "fixture", effort: null },
};

async function connection(stopResponse = () => Response.json({ ok: true, data: { status: "closed" } })) {
  const channel = new EventTarget();
  const events = new EventTarget();
  const streamClosed = vi.fn();
  const trackStopped = vi.fn();
  const peerClosed = vi.fn();
  class Peer extends FakePeer {
    createDataChannel() { return channel; }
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
    getTracks: () => [{ stop: trackStopped }], getAudioTracks: () => [],
  }) } });
  const fetch = vi.fn(async (_url: string, request: RequestInit) => request.method === "DELETE"
    ? stopResponse()
    : Response.json({ ok: true, data: { id: "fixture-session", source: "chatgpt_plan", sdp: "v=0 answer" } }));
  vi.stubGlobal("fetch", fetch);
  const change = vi.fn<(view: VoiceView) => void>();
  const stop = connectAssistantVoice(input, { srcObject: null } as HTMLAudioElement, change);
  await vi.advanceTimersByTimeAsync(0);
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ status: "listening" }));
  return { stop, change, fetch, peerClosed, trackStopped, streamClosed,
    speak: (type: string) => channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({ type, delta: "Parole" }) })),
    server: (data: object) => events.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) })),
  };
}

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
