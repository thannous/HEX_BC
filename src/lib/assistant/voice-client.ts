import {
  VOICE_MAX_CALLS, VOICE_MAX_SECONDS, VOICE_SILENCE_MS,
  type VoiceSessionAnswer, type VoiceStart, type VoiceToolResult,
} from "./voice-contract";

export type VoiceStatus = "idle" | "connecting" | "listening" | "speaking" | "ended" | "error";
export type VoiceView = {
  status: VoiceStatus;
  transcript: string;
  activities: string[];
  message?: string;
  closing?: boolean;
};

export const IDLE_VOICE: VoiceView = { status: "idle", transcript: "", activities: [] };
const CONNECTION_ERROR = "La connexion vocale a échoué. Réessayez.";
const TOOL_ERROR = { output: JSON.stringify({ erreur: "La lecture a échoué." }) };
const CONNECT_MS = 30_000;
const CLOSE_MS = 1_500;
const SPEAKING_GAP_MS = 1_500;

type ToolCall = { callId: string; name: string; arguments: string };
type WireObject = Record<string, unknown>;
const record = (value: unknown): WireObject => value && typeof value === "object" ? value as WireObject : {};

export function createVoiceProtocol(io: {
  change(view: VoiceView): void;
  send(event: WireObject): boolean;
  releaseMicrophone(): void;
  dispose(): void;
  runTool(call: ToolCall): Promise<VoiceToolResult>;
}) {
  let view: VoiceView = { ...IDLE_VOICE, status: "connecting" };
  let closed = false;
  let started = false;
  let finishStatus: VoiceStatus = "ended";
  let finishMessage: string | undefined;
  let speaking: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let hardLimit: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let lastOutputEnd: number | undefined;
  let calls = 0;
  const connect = setTimeout(() => close("Le démarrage de la voix a expiré.", "error"), CONNECT_MS);
  const pending = new Map<string, Map<string, ToolCall>>();
  const activeResponses = new Map<string, string | undefined>();
  let continuation = Promise.resolve();

  function update(change: Partial<VoiceView>) {
    view = { ...view, ...change };
    io.change(view);
  }
  function resetSilence() {
    clearTimeout(silence);
    silence = setTimeout(() => close("Session terminée après 60 secondes sans parole."), VOICE_SILENCE_MS);
  }
  function finish(confirmed = false) {
    if (closed) return;
    closed = true;
    [connect, silence, hardLimit, speaking, grace].forEach(clearTimeout);
    pending.clear();
    activeResponses.clear();
    io.releaseMicrophone();
    io.dispose();
    const message = finishMessage ?? (started && !confirmed ? "La fermeture de la session n’a pas été confirmée." : undefined);
    update({ status: finishStatus, message, closing: false });
  }
  function close(message?: string, status: VoiceStatus = "ended") {
    if (closed || view.closing) return;
    finishStatus = status;
    finishMessage = message;
    io.releaseMicrophone();
    if (!io.send({ type: "session.close" })) { finish(); return; }
    update({ closing: true });
    grace = setTimeout(() => finish(), CLOSE_MS);
  }
  function setRemaining(remainingMs: number) {
    if (closed) return;
    clearTimeout(hardLimit);
    hardLimit = setTimeout(() => close("La durée maximale de 10 minutes est atteinte."),
      Math.min(VOICE_MAX_SECONDS * 1000, Math.max(0, remainingMs)));
  }
  async function submitCalls(batch: ToolCall[]) {
    for (const call of batch) {
      if (closed || view.closing) return;
      const result = await io.runTool(call).catch((): VoiceToolResult => TOOL_ERROR);
      if (closed || view.closing) return;
      if (result.activity) update({ activities: [...view.activities, result.activity] });
      if (!io.send({ type: "response.item.create", item: {
        type: "function_call_output", call_id: call.callId, output: result.output,
      } })) throw new Error();
    }
    if (!closed && !view.closing && !io.send({ type: "response.create" })) throw new Error();
  }
  function onResponse(envelope: WireObject) {
    const event = record(envelope.event);
    const delegation = typeof envelope.delegation_id === "string" ? envelope.delegation_id : undefined;
    const id = record(event.response).id ?? event.response_id;
    const responseId = typeof id === "string" ? id : undefined;
    if (event.type === "response.created" && responseId) {
      activeResponses.set(responseId, delegation);
      return;
    }
    if (event.type === "response.failed" || event.type === "response.incomplete" || event.type === "response.error") {
      close("Le modèle de lecture n’a pas pu répondre. Réessayez.", "error");
      return;
    }
    // Live can omit the delegation ID. A nested response ID or a sole
    // compatible in-flight response still identifies the correct batch.
    const sole = activeResponses.size === 1 ? activeResponses.entries().next().value : undefined;
    const key = (responseId && activeResponses.has(responseId) ? responseId : undefined)
      ?? (delegation ? [...activeResponses].find(([, owner]) => owner === delegation)?.[0] : undefined)
      ?? (!responseId && sole && (!delegation || !sole[1]) ? sole[0] : undefined)
      ?? delegation;
    const item = record(event.item);
    if (event.type === "response.output_item.done" && item.type === "function_call"
        && typeof item.call_id === "string" && typeof item.name === "string" && typeof item.arguments === "string") {
      if (!key) { close(CONNECTION_ERROR, "error"); return; }
      if (delegation && activeResponses.has(key)) activeResponses.set(key, delegation);
      const batch = pending.get(key) ?? new Map<string, ToolCall>();
      if (!batch.has(item.call_id)) calls += 1;
      if (calls > VOICE_MAX_CALLS + 1) {
        close("La limite de lectures de cette session est atteinte.");
        return;
      }
      batch.set(item.call_id, { callId: item.call_id, name: item.name, arguments: item.arguments });
      pending.set(key, batch);
    } else if (event.type === "response.completed" && key) {
      const batch = pending.get(key);
      activeResponses.delete(key);
      pending.delete(key);
      if (batch?.size) continuation = continuation.then(() => submitCalls([...batch.values()]))
        .catch(() => close(CONNECTION_ERROR, "error"));
    }
  }
  function onMessage(data: unknown) {
    if (closed || typeof data !== "string") return;
    let event: WireObject;
    try { event = record(JSON.parse(data)); } catch { return; }
    if (event.type === "session.closed") {
      if (!view.closing && ["content", "connection_lost"].includes(String(event.reason))) {
        finishStatus = "error";
        finishMessage = "La session vocale a été interrompue.";
      }
      finish(true);
      return;
    }
    if (view.closing) return;
    if (event.type === "error") { close(CONNECTION_ERROR, "error"); return; }
    if (event.type === "session.started" && !started) {
      started = true;
      clearTimeout(connect);
      resetSilence();
      update({ status: "listening" });
    }
    if (!started) return;
    if (event.type === "session.input_transcript.delta" && typeof event.delta === "string" && event.delta.trim()) {
      resetSilence();
    }
    if (event.type === "session.output_transcript.delta" && typeof event.delta === "string") {
      resetSilence();
      clearTimeout(speaking);
      const paragraph = typeof event.start_ms === "number" && lastOutputEnd !== undefined && event.start_ms - lastOutputEnd > SPEAKING_GAP_MS;
      if (typeof event.end_ms === "number") lastOutputEnd = event.end_ms;
      update({ status: "speaking", transcript: view.transcript + (paragraph ? "\n\n" : "") + event.delta });
      speaking = setTimeout(() => { if (!view.closing) update({ status: "listening" }); }, SPEAKING_GAP_MS);
    }
    if (event.type === "response.event") onResponse(event);
  }

  update({});
  return { onMessage, setRemaining, close, finish };
}

class VoiceStartError extends Error {}

export function connectAssistantVoice(input: VoiceStart, audio: HTMLAudioElement, change: (view: VoiceView) => void) {
  const sessionUrl = "/api/assistant/voice/session";
  const headers = { "content-type": "application/json" };
  let media: MediaStream | undefined;
  let peer: RTCPeerConnection | undefined;
  let channel: RTCDataChannel | undefined;
  let session: VoiceSessionAnswer | undefined;
  let disposed = false;
  const toolRequests = new AbortController();
  const endOnServer = (id: string) => {
    void fetch(sessionUrl, { method: "DELETE", headers, body: JSON.stringify({ id }), keepalive: true }).catch(() => {});
  };

  const protocol = createVoiceProtocol({
    change,
    send(event) {
      if (channel?.readyState !== "open") return false;
      try { channel.send(JSON.stringify(event)); return true; } catch { return false; }
    },
    releaseMicrophone() {
      media?.getTracks().forEach((track) => track.stop());
      toolRequests.abort();
      audio.srcObject = null;
    },
    dispose() {
      disposed = true;
      channel?.close();
      peer?.close();
      if (session) endOnServer(session.id);
      window.removeEventListener("pagehide", pageHide);
    },
    async runTool(call) {
      const response = await fetch("/api/assistant/voice/tool", {
        method: "POST", headers, signal: toolRequests.signal,
        body: JSON.stringify({ id: session?.id, name: call.name, arguments: call.arguments }),
      });
      const payload = await response.json() as { ok: boolean; data?: VoiceToolResult };
      return response.ok && payload.ok && payload.data ? payload.data : TOOL_ERROR;
    },
  });

  function pageHide() {
    protocol.close();
    protocol.finish();
  }
  window.addEventListener("pagehide", pageHide);

  const open = async () => {
    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
        throw new VoiceStartError("Ce navigateur ne permet pas d’utiliser le micro de l’assistant.");
      }
      try {
        media = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        throw new VoiceStartError("Le micro est indisponible. Vérifiez son autorisation dans le navigateur.");
      }
      if (disposed) { media.getTracks().forEach((track) => track.stop()); return; }
      peer = new RTCPeerConnection();
      peer.addEventListener("track", ({ streams, track }) => {
        if (toolRequests.signal.aborted) return;
        audio.srcObject = streams[0] ?? new MediaStream([track]);
        void audio.play().catch(() => protocol.close("La lecture audio est bloquée par le navigateur.", "error"));
      });
      peer.addEventListener("connectionstatechange", () => {
        if (!disposed && peer?.connectionState === "failed") protocol.close(CONNECTION_ERROR, "error");
      });
      for (const track of media.getAudioTracks()) peer.addTrack(track, media);
      channel = peer.createDataChannel("oai-events");
      channel.addEventListener("message", ({ data }) => protocol.onMessage(data));
      channel.addEventListener("error", () => protocol.close(CONNECTION_ERROR, "error"));
      channel.addEventListener("close", () => { if (!disposed) protocol.close(CONNECTION_ERROR, "error"); });
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (disposed) return;
      const response = await fetch(sessionUrl, {
        method: "POST", headers, body: JSON.stringify({ ...input, sdp: offer.sdp }),
      });
      const payload = await response.json() as { ok: boolean; data?: VoiceSessionAnswer; error?: { message?: string } };
      if (!response.ok || !payload.ok || !payload.data) throw new VoiceStartError(payload.error?.message ?? CONNECTION_ERROR);
      session = payload.data;
      if (disposed) { endOnServer(session.id); return; }
      protocol.setRemaining(session.remainingMs);
      await peer.setRemoteDescription({ type: "answer", sdp: session.sdp });
    } catch (error) {
      if (!disposed) protocol.close(error instanceof VoiceStartError ? error.message : CONNECTION_ERROR, "error");
    }
  };

  void open();
  return () => protocol.close();
}
