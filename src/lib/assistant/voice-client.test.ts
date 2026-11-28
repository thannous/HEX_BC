import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createVoiceProtocol, type VoiceView } from "./voice-client";

function fixture() {
  const change = vi.fn<(view: VoiceView) => void>();
  const send = vi.fn<(event: Record<string, unknown>) => boolean>(() => true);
  const releaseMicrophone = vi.fn();
  const dispose = vi.fn();
  const runTool = vi.fn(async () => ({ output: '{"ecart_ht":"2 140 euros HT"}', activity: "Comparaison de deux devis" }));
  const protocol = createVoiceProtocol({ send, change, releaseMicrophone, dispose, runTool });
  const event = (value: Record<string, unknown>) => protocol.onMessage(JSON.stringify(value));
  return { ...protocol, send, change, releaseMicrophone, dispose, runTool, event };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("waits for the whole function-call batch and forwards the exact outputs before one continuation", async () => {
  const voice = fixture();
  voice.event({ type: "session.started" });
  for (const callId of ["call_a", "call_b"]) {
    voice.event({ type: "response.event", delegation_id: "delegation_a", event: {
      type: "response.output_item.done", item: { type: "function_call", call_id: callId, name: "comparer_devis", arguments: "{}" },
    } });
  }
  expect(voice.runTool).not.toHaveBeenCalled();
  voice.event({ type: "response.event", delegation_id: "delegation_a", event: { type: "response.completed", response: { output: [] } } });
  await vi.advanceTimersByTimeAsync(0);
  expect(voice.runTool).toHaveBeenCalledTimes(2);
  expect(voice.send.mock.calls).toEqual([
    ...["call_a", "call_b"].map((callId) => [{ type: "response.item.create", item: {
      type: "function_call_output", call_id: callId, output: '{"ecart_ht":"2 140 euros HT"}',
    } }]),
    [{ type: "response.create" }],
  ]);
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({ activities: ["Comparaison de deux devis", "Comparaison de deux devis"] }));
});

it("continues the right response when Live omits the delegation ID", async () => {
  const voice = fixture();
  voice.event({ type: "session.started" });
  voice.event({ type: "response.event", event: { type: "response.created", response: { id: "resp_a" } } });
  voice.event({ type: "response.event", event: {
    type: "response.output_item.done", item: { type: "function_call", call_id: "call_a", name: "comparer_devis", arguments: "{}" },
  } });
  voice.event({ type: "response.event", delegation_id: "delegation_b", event: {
    type: "response.created", response: { id: "resp_b" },
  } });
  voice.event({ type: "response.event", delegation_id: "delegation_b", event: {
    type: "response.output_item.done", item: { type: "function_call", call_id: "call_b", name: "lire_devis", arguments: "{}" },
  } });
  voice.event({ type: "response.event", event: { type: "response.completed", response: { id: "resp_b" } } });
  await vi.advanceTimersByTimeAsync(0);
  expect(voice.runTool).toHaveBeenCalledExactlyOnceWith({ callId: "call_b", name: "lire_devis", arguments: "{}" });
  voice.event({ type: "response.event", event: { type: "response.completed", response: { id: "resp_a" } } });
  await vi.advanceTimersByTimeAsync(0);
  expect(voice.runTool).toHaveBeenLastCalledWith({ callId: "call_a", name: "comparer_devis", arguments: "{}" });
  expect(voice.send.mock.calls.filter(([event]) => event.type === "response.create")).toHaveLength(2);
});

it("displays transcript fragments in order and closes gracefully without the microphone", async () => {
  const voice = fixture();
  voice.event({ type: "session.started" });
  voice.event({ type: "session.output_transcript.delta", delta: "L’écart est de" });
  voice.event({ type: "session.output_transcript.delta", delta: " 2 140 euros HT." });
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({ status: "speaking", transcript: "L’écart est de 2 140 euros HT." }));
  voice.close();
  expect(voice.releaseMicrophone).toHaveBeenCalled();
  expect(voice.send).toHaveBeenCalledWith({ type: "session.close" });
  expect(voice.dispose).not.toHaveBeenCalled();
  voice.event({ type: "session.closed", usage: { seconds: 4 } });
  expect(voice.dispose).toHaveBeenCalledTimes(1);
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({ status: "ended" }));
});

it("releases resources after a provider error even without an acknowledgement", () => {
  const voice = fixture();
  voice.event({ type: "session.started" });
  voice.event({ type: "error", error: { message: "private upstream message" } });
  vi.advanceTimersByTime(1_500);
  expect(voice.dispose).toHaveBeenCalled();
  expect(voice.change).toHaveBeenLastCalledWith(expect.objectContaining({ status: "error", message: "La connexion vocale a échoué. Réessayez." }));
});

it("resets silence on speech and enforces the independent deadline", () => {
  const voice = fixture();
  voice.event({ type: "session.started" });
  voice.setRemaining(65_000);
  vi.advanceTimersByTime(59_000);
  voice.event({ type: "session.input_transcript.delta", delta: "Compare" });
  vi.advanceTimersByTime(5_999);
  expect(voice.send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(voice.send).toHaveBeenCalledWith({ type: "session.close" });

  const silent = fixture();
  silent.event({ type: "session.started" });
  vi.advanceTimersByTime(59_999);
  expect(silent.send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(silent.send).toHaveBeenCalledWith({ type: "session.close" });
});
