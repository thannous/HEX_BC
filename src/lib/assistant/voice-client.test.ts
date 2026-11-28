import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createVoiceDisplay, waitForVoiceIce, type VoiceView } from "./voice-client";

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
afterEach(() => vi.useRealTimers());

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
  const display = createVoiceDisplay(change, start);
  display.onMedia(JSON.stringify({ type: "session.started" }));
  display.onMedia(JSON.stringify({ type: "response.event", event: { type: "response.output_item.done" } }));
  display.show({ type: "activity", label: "Comparaison de deux devis" });
  display.onMedia(JSON.stringify({ type: "session.output_transcript.delta", delta: "2 140 euros HT." }));
  expect(start).toHaveBeenCalledTimes(1);
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({
    status: "speaking", transcript: "2 140 euros HT.", activities: ["Comparaison de deux devis"],
  }));
  vi.advanceTimersByTime(1_500);
  expect(change).toHaveBeenLastCalledWith(expect.objectContaining({ status: "listening" }));
});
