import {
  VOICE_CLOSE_UNCONFIRMED, VOICE_MAX_SECONDS, VOICE_SILENCE_MS, voiceEstimateVersion,
  voiceWorkflowEventSchema, type VoiceDisplayEvent, type VoiceMaterialState, type VoiceSessionAnswer, type VoiceStart, type VoiceTermination,
} from "./voice-contract";
import type { AssistantWorkflow } from "./workflow-contract";

export type VoiceStatus = "idle" | "connecting" | "listening" | "speaking" | "ended" | "error";
export type VoiceView = {
  status: VoiceStatus;
  transcript: string;
  answers: { id: string; text: string }[];
  activities: string[];
  microphoneMuted: boolean;
  message?: string;
  /** A rejected session start, before a provider session exists. */
  errorCode?: string;
  closing?: boolean;
  selectingLine?: boolean;
  /** When the session's duration limit started (epoch ms): the voice bar counts from it. */
  startedAt?: number;
  /** Readings shown since the start, including those `activities` no longer keeps. */
  activityCount?: number;
};

export const IDLE_VOICE: VoiceView = { status: "idle", transcript: "", answers: [], activities: [], microphoneMuted: false };
const CONNECTION_ERROR = "La connexion vocale a échoué. Réessayez.";
const CONNECT_MS = 45_000;
const ICE_TIMEOUT_MS = 10_000;
const SPEAKING_GAP_MS = 1_500;
const SESSION_URL = "/api/assistant/voice/session";

class VoiceStartError extends Error {}

export function waitForVoiceIce(
  peer: Pick<RTCPeerConnection, "iceGatheringState" | "localDescription" | "addEventListener" | "removeEventListener">,
  signal: AbortSignal,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new VoiceStartError("La préparation réseau WebRTC a expiré. Réessayez.")), ICE_TIMEOUT_MS);
    function finish(error?: Error) {
      clearTimeout(timeout);
      signal.removeEventListener("abort", abort);
      peer.removeEventListener("icegatheringstatechange", check);
      if (error) reject(error);
      else if (peer.localDescription?.sdp) resolve(peer.localDescription.sdp);
      else reject(new VoiceStartError("Le navigateur n’a pas préparé la connexion WebRTC."));
    }
    function abort() { finish(new DOMException("Aborted", "AbortError")); }
    function check() { if (peer.iceGatheringState === "complete") finish(); }
    if (signal.aborted) { abort(); return; }
    signal.addEventListener("abort", abort, { once: true });
    peer.addEventListener("icegatheringstatechange", check);
    check();
  });
}

/** `question`: the member starts speaking after the assistant's last words, once per spoken question. */
export function createVoiceDisplay(change: (view: VoiceView) => void, started: () => void, speech: () => void, question?: () => void) {
  let view: VoiceView = { ...IDLE_VOICE, status: "connecting" };
  let speaking: ReturnType<typeof setTimeout> | undefined;
  let lastOutputEnd: number | undefined;
  let ready = false;
  let finished = false;
  let asking = false;

  function update(next: Partial<VoiceView>) {
    view = { ...view, ...next };
    change(view);
  }

  function onMedia(data: unknown) {
    if (finished || view.closing || typeof data !== "string") return;
    let event: { type?: string; delta?: string; start_ms?: number; end_ms?: number };
    try { event = JSON.parse(data); } catch { return; }
    if (event?.type === "session.started" && !ready) {
      ready = true;
      started();
      update({ status: "listening" });
    }
    if (!ready || typeof event?.delta !== "string") return;
    if ((event.type === "session.input_transcript.delta" || event.type === "session.output_transcript.delta") && event.delta.trim()) speech();
    if (event.type === "session.input_transcript.delta" && event.delta.trim() && !asking) {
      asking = true;
      question?.();
    }
    if (event.type !== "session.output_transcript.delta") return;
    asking = false;
    clearTimeout(speaking);
    const paragraph = typeof event.start_ms === "number" && lastOutputEnd !== undefined && event.start_ms - lastOutputEnd > SPEAKING_GAP_MS;
    if (typeof event.end_ms === "number") lastOutputEnd = event.end_ms;
    update({ status: "speaking", transcript: (view.transcript + (paragraph ? "\n\n" : "") + event.delta).slice(-24_000) });
    speaking = setTimeout(() => { if (!view.closing) update({ status: "listening" }); }, SPEAKING_GAP_MS);
  }

  update({});
  return {
    onMedia,
    show(event: VoiceDisplayEvent) {
      if (finished || view.closing) return;
      if (event.type === "activity") {
        update({ activities: [...view.activities, event.label].slice(-24), activityCount: (view.activityCount ?? 0) + 1 });
      }
      if (event.type === "notice") update({ message: event.message });
      if (event.type === "answer" && !view.answers.some(({ id }) => id === event.id)) {
        update({ answers: [...view.answers, { id: event.id, text: event.text }] });
      }
    },
    setMicrophoneMuted(microphoneMuted: boolean) { update({ microphoneMuted }); },
    selectingLine(selectingLine: boolean) { update({ selectingLine }); },
    limitStarted(startedAt: number) { if (!finished) update({ startedAt }); },
    closing() {
      clearTimeout(speaking);
      update({ closing: true });
    },
    finish(status: "ended" | "error", message?: string, errorCode?: string) {
      if (finished) return;
      finished = true;
      clearTimeout(speaking);
      update({ status, message, errorCode, closing: false });
    },
  };
}

/** A voice session as the chatbox drives it: its end, and what the page selects while it runs. */
export type VoiceConnection = {
  stop(): void;
  setMicrophoneMuted(muted: boolean): void;
  selectLine(lineId: string | null): void;
  /** The item and sheet the takeoff page shows, on that page only. */
  selectTakeoffItem?(itemId: string | null, planRef?: string): void;
  /** The page's material draft (TI-744), on a page that drafts one: refused or not, and the open draft to correct. */
  followMaterial?(state: VoiceMaterialState): void;
};

export function connectAssistantVoice(
  input: VoiceStart,
  audio: HTMLAudioElement,
  change: (view: VoiceView) => void,
  showWorkflow?: (workflow: AssistantWorkflow) => boolean,
  /** The member starts a spoken question. */
  asked?: () => void,
): VoiceConnection {
  const seenWorkflows = new Set<string>();
  const headers = { "content-type": "application/json" };
  const abort = new AbortController();
  let media: MediaStream | undefined;
  let peer: RTCPeerConnection | undefined;
  let displayEvents: EventSource | undefined;
  let session: VoiceSessionAnswer | undefined;
  let stopping = false;
  let microphoneMuted = false;
  const estimateVersionId = voiceEstimateVersion(input.scope);
  let desiredLine = input.selectedLineId;
  let syncedLine = desiredLine;
  let selectionRevision = 0;
  let syncingLine = false;
  // A change of item or painted sheet must reach the server before the next question.
  const followsItem = input.takeoffItemId !== undefined;
  let desiredItem = { takeoffItemId: input.takeoffItemId ?? null, takeoffPlanRef: input.takeoffPlanRef };
  let syncedItem = desiredItem;
  let itemRevision = 0;
  let syncingItem = false;
  // The page's material draft, on a page that drafts one: a correction is checked by the page itself, so the
  // microphone stays on while it follows; only the latest state is sent.
  const followsMaterial = input.materialDraftOnPage === true;
  const materialKey = (state: VoiceMaterialState) => JSON.stringify(state);
  let desiredMaterial: VoiceMaterialState = { blocked: input.materialDraftBlocked ?? null, draft: input.materialDraft ?? null };
  let syncedMaterial = materialKey(desiredMaterial);
  let materialRevision = 0;
  let syncingMaterial = false;
  let duration: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let durationEndsAt = Infinity;
  let silenceEndsAt = Infinity;
  const connect = setTimeout(() => { void stop("Le démarrage de la voix a expiré."); }, CONNECT_MS);
  const display = createVoiceDisplay(change, () => {
    clearTimeout(connect);
    resetSilence();
  }, resetSilence, asked);

  function resetSilence() {
    clearTimeout(silence);
    silenceEndsAt = Date.now() + VOICE_SILENCE_MS;
    silence = setTimeout(checkLimits, VOICE_SILENCE_MS);
  }

  // Wall-clock deadlines also apply when a background tab resumes.
  function checkLimits() {
    if (Date.now() >= durationEndsAt) void stop("La durée maximale de 10 minutes est atteinte.", "ended");
    else if (Date.now() >= silenceEndsAt) void stop("Session terminée après 60 secondes sans parole.", "ended");
  }

  const requestStop = async (id: string): Promise<VoiceTermination> => {
    try {
      const response = await fetch(SESSION_URL, {
        method: "DELETE", headers, body: JSON.stringify({ id }), keepalive: true, signal: AbortSignal.timeout(8_000),
      });
      const payload = await response.json() as { ok: boolean; data?: VoiceTermination };
      if (response.ok && payload.ok && payload.data) return payload.data;
    } catch { /* The server keeps its reservation when closure is unknown. */ }
    return { status: "unconfirmed", message: VOICE_CLOSE_UNCONFIRMED };
  };

  function dispose() {
    clearTimeout(connect);
    clearTimeout(duration);
    clearTimeout(silence);
    abort.abort();
    displayEvents?.close();
    media?.getTracks().forEach((track) => track.stop());
    peer?.close();
    audio.srcObject = null;
    window.removeEventListener("pagehide", pageHide);
    document.removeEventListener("visibilitychange", checkLimits);
  }
  async function stop(message?: string, status: "ended" | "error" = message ? "error" : "ended", errorCode?: string) {
    if (stopping) return;
    stopping = true;
    dispose();
    display.closing();
    const reply = session ? await requestStop(session.id) : null;
    const note = [message, reply?.message].filter(Boolean).join(" ");
    display.finish(status, reply?.status === "unconfirmed" ? `La voix est arrêtée. ${note}` : note || undefined, errorCode);
  }

  function updateMicrophone() {
    const enabled = !stopping && !microphoneMuted && !syncingLine && !syncingItem;
    for (const track of media?.getAudioTracks() ?? []) track.enabled = enabled;
  }

  function updateSelection() {
    updateMicrophone();
    display.selectingLine(syncingLine || syncingItem);
  }

  async function syncLine() {
    if (!session || !estimateVersionId || syncingLine || stopping || desiredLine === syncedLine) return;
    syncingLine = true;
    updateSelection();
    try {
      // Only the latest selection is sent after a request in flight has finished.
      while (!stopping && desiredLine !== syncedLine) {
        const requested = desiredLine;
        const response = await fetch(SESSION_URL, {
          method: "PATCH", headers,
          body: JSON.stringify({ id: session.id, versionId: estimateVersionId, lineId: requested ?? null, revision: ++selectionRevision }),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8_000)]),
        });
        if (!response.ok) throw new Error("Selection refused");
        syncedLine = requested;
      }
    } catch {
      if (!stopping) void stop("La ligne sélectionnée n’a pas pu être synchronisée. Redémarrez la voix.");
    } finally {
      syncingLine = false;
      if (!stopping) updateSelection();
    }
  }

  /** As the line: a question asked while the item changes waits, its microphone off, for the server to know it. */
  async function syncItem() {
    if (!session || !followsItem || syncingItem || stopping || desiredItem === syncedItem) return;
    syncingItem = true;
    updateSelection();
    try {
      while (!stopping && desiredItem !== syncedItem) {
        const requested = desiredItem;
        const response = await fetch(SESSION_URL, {
          method: "PATCH", headers,
          body: JSON.stringify({ id: session.id, ...requested, revision: ++itemRevision }),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8_000)]),
        });
        if (!response.ok) throw new Error("Item refused");
        syncedItem = requested;
      }
    } catch {
      if (!stopping) void stop("Le métré affiché n’a pas pu être synchronisé. Redémarrez la voix.");
    } finally {
      syncingItem = false;
      if (!stopping) updateSelection();
    }
  }

  async function syncMaterial() {
    if (!session || !followsMaterial || syncingMaterial || stopping || materialKey(desiredMaterial) === syncedMaterial) return;
    syncingMaterial = true;
    try {
      while (!stopping && materialKey(desiredMaterial) !== syncedMaterial) {
        const requested = desiredMaterial;
        const response = await fetch(SESSION_URL, {
          method: "PATCH", headers,
          body: JSON.stringify({ id: session.id, material: requested, revision: ++materialRevision }),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8_000)]),
        });
        if (!response.ok) throw new Error("Material refused");
        syncedMaterial = materialKey(requested);
      }
    } catch {
      if (!stopping) void stop("Le brouillon de matériel affiché n’a pas pu être synchronisé. Redémarrez la voix.");
    } finally {
      syncingMaterial = false;
    }
  }

  function pageHide() { void stop(); }
  window.addEventListener("pagehide", pageHide);
  document.addEventListener("visibilitychange", checkLimits);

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
      if (stopping) { media.getTracks().forEach((track) => track.stop()); return; }
      updateMicrophone();
      peer = new RTCPeerConnection();
      peer.addEventListener("track", ({ streams, track }) => {
        if (stopping) return;
        audio.srcObject = streams[0] ?? new MediaStream([track]);
        void audio.play().catch(() => stop("La lecture audio est bloquée par le navigateur."));
      });
      peer.addEventListener("connectionstatechange", () => {
        if (peer?.connectionState === "failed") void stop(CONNECTION_ERROR);
      });
      for (const track of media.getAudioTracks()) peer.addTrack(track, media);
      const channel = peer.createDataChannel("oai-events");
      channel.addEventListener("message", ({ data }) => {
        checkLimits();
        if (!stopping) display.onMedia(data);
      });
      // The data channel is receive-only. All outcome and activity state comes from MergeOne.
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      const sdp = await waitForVoiceIce(peer, abort.signal);
      if (stopping) return;
      // Start the hard limit when creating the provider session can first begin.
      const limitStartedAt = Date.now();
      durationEndsAt = limitStartedAt + VOICE_MAX_SECONDS * 1_000;
      duration = setTimeout(checkLimits, VOICE_MAX_SECONDS * 1_000);
      display.limitStarted(limitStartedAt);
      syncedLine = desiredLine;
      syncedMaterial = materialKey(desiredMaterial);
      const started = { blocked: desiredMaterial.blocked ?? undefined, draft: desiredMaterial.draft ?? undefined };
      const response = await fetch(SESSION_URL, {
        method: "POST", headers, body: JSON.stringify({
          ...input, selectedLineId: syncedLine, sdp,
          ...(followsMaterial ? { materialDraftBlocked: started.blocked, materialDraft: started.draft } : {}),
        }),
      });
      const payload = await response.json() as { ok: boolean; data?: VoiceSessionAnswer; error?: { message?: string; code?: string } };
      if (!response.ok || !payload.ok || !payload.data) {
        const { message, code } = payload.error ?? {};
        await stop(typeof message === "string" ? message : CONNECTION_ERROR, "error", typeof code === "string" ? code : undefined);
        return;
      }
      session = payload.data;
      if (stopping) { void requestStop(session.id); return; }
      displayEvents = new EventSource(SESSION_URL + "?id=" + encodeURIComponent(session.id));
      displayEvents.addEventListener("message", ({ data }) => {
        if (stopping) return;
        let event: VoiceDisplayEvent;
        try { event = JSON.parse(data); } catch { return; }
        if (!event || typeof event !== "object") return;
        if (event.type === "ended") {
          stopping = true;
          dispose();
          display.finish("ended", event.status === "unconfirmed" ? `La voix est arrêtée. ${event.message ?? VOICE_CLOSE_UNCONFIRMED}` : event.message);
        } else if (event.type === "workflow") {
          const result = voiceWorkflowEventSchema.safeParse(event);
          if (!result.success || seenWorkflows.has(result.data.id)) return;
          seenWorkflows.add(result.data.id);
          if (showWorkflow?.(result.data.workflow) === false) {
            display.show({ type: "notice", message: result.data.workflow.kind === "material_correction"
              ? "La correction n’a pas été appliquée : le brouillon dit pourquoi."
              : "Terminez l’aperçu en cours avant d’en ouvrir un autre." });
          }
        } else display.show(event);
      });
      await syncLine();
      await syncItem();
      await syncMaterial();
      if (!stopping) await peer.setRemoteDescription({ type: "answer", sdp: session.sdp });
    } catch (error) {
      if (!stopping) void stop(error instanceof VoiceStartError ? error.message : CONNECTION_ERROR);
    }
  };

  void open();
  return {
    stop: () => { void stop(); },
    setMicrophoneMuted(muted) {
      if (stopping || microphoneMuted === muted) return;
      microphoneMuted = muted;
      updateMicrophone();
      display.setMicrophoneMuted(muted);
    },
    selectTakeoffItem(itemId, planRef) {
      if (!followsItem || stopping || (itemId === desiredItem.takeoffItemId && planRef === desiredItem.takeoffPlanRef)) return;
      desiredItem = { takeoffItemId: itemId, takeoffPlanRef: planRef };
      void syncItem();
    },
    followMaterial(state: VoiceMaterialState) {
      if (!followsMaterial || stopping) return;
      desiredMaterial = state;
      void syncMaterial();
    },
    selectLine(lineId: string | null) {
      if (!estimateVersionId || stopping) return;
      desiredLine = lineId;
      void syncLine();
    },
  };
}
