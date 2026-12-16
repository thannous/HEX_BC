import "server-only";

import type { createOpenAiLiveSession, LiveEvent, LiveSideband } from "@/lib/ai/access/openai-live";

import {
  VOICE_MAX_SECONDS, VOICE_SILENCE_MS, voiceCloseUnconfirmed,
  type VoiceDisplayEvent, type VoiceHistory, type VoiceMaterialState, type VoiceTakeoffState, type VoiceTermination,
} from "./voice-contract";

const CLOSE_TIMEOUT_MS = 4_000;
const TRANSCRIPT_WAIT_MS = 500;
const TRANSCRIPT_MAX_CHARACTERS = 4_000;
const MAX_DELEGATIONS = 24;

type LiveHandle = Awaited<ReturnType<typeof createOpenAiLiveSession>>;
type Listener = (event: VoiceDisplayEvent) => void;
const record = (value: unknown) => value && typeof value === "object" ? value as LiveEvent : {};
const timer = (run: () => void, ms: number) => {
  const timeout = setTimeout(run, ms);
  timeout.unref();
  return timeout;
};

export function createVoiceRuntime(options: {
  live: LiveHandle;
  deadline: number;
  reservationExpiresAt: number;
  saveExpiry(expiresAt: number): Promise<void>;
  release(): Promise<void>;
  getSelectedLineId?(): string | null;
  /** The item and painted sheet shown when the member spoke. */
  getTakeoff?(): VoiceTakeoffState;
  /** The page's material draft (TI-744): why it refuses a new one, and the open draft it shows to correct. */
  getMaterial?(): VoiceMaterialState;
  answer(question: string, history: VoiceHistory, signal: AbortSignal, emit: Listener, lineId?: string | null,
    takeoff?: VoiceTakeoffState, material?: VoiceMaterialState): Promise<string>;
}) {
  const abort = new AbortController();
  const listeners = new Set<Listener>();
  const display: VoiceDisplayEvent[] = [];
  const delegations = new Set<string>();
  const fragments: Array<{ end: number; text: string; takeoff?: VoiceTakeoffState }> = [];
  const history: VoiceHistory = [];
  let lastQuestionEnd = -1;
  let pending: ReturnType<typeof setTimeout> | undefined;
  let processing = false;
  let sideband: LiveSideband | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let closingTimeout: ReturnType<typeof setTimeout> | undefined;
  let reason: string | undefined;
  let closing = false;
  let finalized = false;
  let unconfirmedReported = false;
  let reattached = false;
  let attaching = false;
  let latestExpiry: number | undefined;
  let settle: (end: VoiceTermination) => void = () => {};
  const termination = new Promise<VoiceTermination>((resolve) => { settle = resolve; });
  const deadline = timer(() => void stop("La durée maximale de 10 minutes est atteinte."), Math.max(0, options.deadline - Date.now()));

  function emit(event: VoiceDisplayEvent) {
    display.push(event);
    if (display.length > 32) display.shift();
    for (const listener of listeners) listener(event);
  }

  function report(end: VoiceTermination) {
    emit({ type: "ended", ...end });
    settle(end);
  }

  const retryAt = () => latestExpiry ?? options.reservationExpiresAt;

  function reportUnconfirmed() {
    if (finalized || unconfirmedReported) return;
    unconfirmedReported = true;
    clearTimeout(closingTimeout);
    const message = [reason, voiceCloseUnconfirmed(retryAt())].filter(Boolean).join(" ");
    report({ status: "unconfirmed", message });
  }

  async function finalize(providerConfirmed: boolean) {
    if (finalized) return;
    finalized = true;
    clearTimeout(expiry);
    clearTimeout(closingTimeout);
    stopWork();
    sideband?.close();
    sideband = undefined;
    try {
      await options.release();
      report(providerConfirmed
        ? { status: "closed", message: reason }
        : { status: "unconfirmed", message: voiceCloseUnconfirmed(retryAt()) });
    } catch {
      report({ status: "unconfirmed", message: voiceCloseUnconfirmed(retryAt()) });
    }
  }

  function scheduleExpiry(expiresAt: number, providerExpiry: boolean) {
    clearTimeout(expiry);
    // Large provider timestamps must not overflow the Node timer and expire the slot early.
    const wait = () => {
      if (Date.now() >= expiresAt) void finalize(providerExpiry);
      else expiry = timer(wait, Math.min(2_147_000_000, expiresAt - Date.now()));
    };
    wait();
  }

  function noteExpiry(expiresAt: number) {
    if (latestExpiry === expiresAt || finalized) return;
    latestExpiry = expiresAt;
    void options.saveExpiry(expiresAt).catch(() => {});
    scheduleExpiry(expiresAt, true);
  }

  function resetSilence() {
    clearTimeout(silence);
    silence = timer(() => void stop("Session terminée après 60 secondes sans parole."), VOICE_SILENCE_MS);
  }

  function stopWork() {
    abort.abort();
    [deadline, silence, pending].forEach(clearTimeout);
    fragments.length = 0;
    history.length = 0;
  }

  function requestClose() {
    try { sideband?.send({ type: "session.close" }); }
    catch { onDisconnect(); }
  }

  function stop(message?: string) {
    if (!finalized && !closing) {
      closing = true;
      reason = message;
      stopWork();
      closingTimeout = timer(reportUnconfirmed, CLOSE_TIMEOUT_MS);
      requestClose();
    }
    return termination;
  }

  function onDisconnect() {
    sideband = undefined;
    if (finalized) return;
    reason ??= "Le canal de contrôle vocal a été interrompu.";
    void stop(reason);
    if (reattached) {
      reportUnconfirmed();
      return;
    }
    if (attaching) return;
    reattached = true;
    // Never create another session to recover a lost control channel.
    void attach().catch(reportUnconfirmed);
  }

  async function attach() {
    attaching = true;
    try {
      const result = await options.live.attach({ event: receive, disconnect: onDisconnect });
      if (finalized) result.close();
      else {
        sideband = result;
        if (closing) requestClose();
      }
    } finally {
      attaching = false;
    }
  }

  function speak(id: string, content: string) {
    if (abort.signal.aborted) return;
    try {
      sideband?.send({ type: "session.commentary.append", event_id: crypto.randomUUID(), delegation_id: id, content });
    } catch { onDisconnect(); }
  }

  async function handleDelegation(id: string, start: number, end: number, lineId?: string | null, takeoff?: VoiceTakeoffState,
    material?: VoiceMaterialState) {
    try {
      const selected = fragments.filter((fragment) => fragment.end > start && fragment.end <= end)
        .sort((first, second) => first.end - second.end);
      const question = selected.map(({ text }) => text).join("").slice(-TRANSCRIPT_MAX_CHARACTERS).trim();
      if (!question) {
        speak(id, "Je n’ai pas pu transcrire votre demande. Pouvez-vous la reformuler ?");
        return;
      }
      lastQuestionEnd = Math.max(lastQuestionEnd, ...selected.map(({ end }) => end));
      const text = await options.answer(question, history, abort.signal, emit, lineId, takeoff, material);
      if (abort.signal.aborted) return;
      history.push({ role: "user", content: question }, { role: "assistant", content: text });
      if (history.length > 8) history.splice(0, history.length - 8);
      emit({ type: "answer", id, text });
      speak(id, Buffer.byteLength(text) <= 500 ? text : "La réponse détaillée est affichée à l’écran.");
    } catch {
      speak(id, "La lecture a échoué. Vous pouvez reformuler votre demande.");
    } finally {
      processing = false;
    }
  }

  function receive(event: LiveEvent) {
    const snapshot = record(event.session);
    if (event.type === "session.closed" && snapshot.id === options.live.sessionId) {
      if (!reason && ["connection_lost", "content"].includes(String(event.reason))) reason = "La session vocale a été interrompue.";
      void finalize(true);
      return;
    }
    if ((event.type === "session.started" || event.type === "session.updated") && snapshot.id === options.live.sessionId
        && Number.isSafeInteger(snapshot.expires_at) && Number(snapshot.expires_at) > 0
        && Number(snapshot.expires_at) <= Number.MAX_SAFE_INTEGER / 1000) {
      noteExpiry(Number(snapshot.expires_at) * 1000);
    }
    if (abort.signal.aborted) return;
    if (event.type === "error") {
      void stop("Le service vocal a signalé une erreur.");
      return;
    }
    if (event.type === "session.input_transcript.delta" || event.type === "session.output_transcript.delta") {
      if (typeof event.delta !== "string") return;
      if (event.delta.trim()) resetSilence();
      if (event.type === "session.input_transcript.delta" && Number.isFinite(event.end_ms)) {
        const fragment = { end: Number(event.end_ms), text: event.delta.slice(0, TRANSCRIPT_MAX_CHARACTERS), takeoff: options.getTakeoff?.() };
        // Reattachment replays recent events. The working buffer keeps each fragment once.
        if (!fragments.some(({ end, text }) => end === fragment.end && text === fragment.text)) fragments.push(fragment);
        if (fragments.length > 64) fragments.shift();
      }
      return;
    }
    const delegation = record(event.delegation);
    if (event.type !== "session.delegation.created" || delegation.target !== "client" || typeof delegation.id !== "string"
        || !Number.isFinite(event.offset_ms) || delegations.has(delegation.id)) return;
    if (delegations.size >= MAX_DELEGATIONS) {
      void stop("La limite de réponses de la session vocale est atteinte.");
      return;
    }
    const id = delegation.id;
    const end = Number(event.offset_ms) + TRANSCRIPT_WAIT_MS;
    delegations.add(id);
    if (processing) {
      // Consume the full window even if some transcript fragments have yet to arrive.
      lastQuestionEnd = Math.max(lastQuestionEnd, end);
      speak(id, "Une lecture est déjà en cours. Vous pouvez répéter ensuite.");
      return;
    }
    const start = lastQuestionEnd;
    // Remember the row even while the last transcript fragments are in flight.
    const lineId = options.getSelectedLineId?.();
    // The first words may precede the delegation or arrive later. Keep the first known sheet in either case.
    const first = fragments.find(fragment => fragment.end > start && fragment.end <= end && fragment.text.trim());
    const takeoff = first?.takeoff ?? options.getTakeoff?.();
    // The draft as the page showed it when the member spoke: a correction aims at it, and the page checks it still does.
    const material = options.getMaterial?.();
    processing = true;
    pending = timer(() => { void handleDelegation(id, start, end, lineId, takeoff, material); }, TRANSCRIPT_WAIT_MS);
  }

  if (options.live.expiresAt) noteExpiry(options.live.expiresAt);
  else scheduleExpiry(options.reservationExpiresAt, false);
  resetSilence();

  return {
    async start() {
      try { await attach(); }
      catch (error) { onDisconnect(); throw error; }
    },
    stop,
    isClosing: () => closing || finalized,
    retryAt,
    subscribe(listener: Listener) {
      for (const event of display) listener(event);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const voiceDeadline = () => Date.now() + VOICE_MAX_SECONDS * 1_000;
