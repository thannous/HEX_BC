"use client";

import { Mic, MicOff, Square } from "lucide-react";
import { useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";

import { AssistantKeyLink, needsKeyRepair } from "@/components/ai/AssistantAiSettings";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { voiceMeter, voiceSubtitle } from "@/lib/assistant/dock-presentation";
import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import { connectAssistantVoice, IDLE_VOICE, type VoiceStatus, type VoiceView } from "@/lib/assistant/voice-client";
import { voiceKeyPrice, voiceEstimateVersion, type VoiceMaterialState, type VoiceStart } from "@/lib/assistant/voice-contract";
import { cn } from "@/lib/utils";

import { FIELD_CONTROL } from "./AssistantComposer";
import { AssistantInteractionContext } from "./interaction-context";
import { useTakeoffReviewState } from "./takeoff-review-state";

const LABELS: Record<VoiceStatus, string> = {
  idle: "", connecting: "Connexion du micro…", listening: "À l’écoute", speaking: "L’assistant parle",
  ended: "Session vocale terminée", error: "Session vocale interrompue",
};
const WAVE = [8, 18, 12, 22, 10, 16];
const NO_READINGS: string[] = [];
const NO_MATERIAL = JSON.stringify({ blocked: null, draft: null } satisfies VoiceMaterialState);
const noMaterialChange = () => () => undefined;

/** A written answer of the voice, with the readings made since the previous one. */
export type VoiceAnswer = { id: string; text: string; activities: string[] };
export type VoiceControls = {
  active: boolean;
  /** The readings of the running session, shown in the conversation while it runs. */
  activities: string[];
  /** The microphone button of the composer. */
  mic: ReactNode;
  /** The voice bar, while a session connects, listens or speaks. */
  bar: ReactNode;
  /** The end or error message once a session is over. */
  notice: ReactNode;
  /** A new written turn checks the key again. Keep all notices about closing or usage. */
  dismissKeyError(): void;
  /** The audio output and the transcript for screen readers: rendered once, anywhere in the conversation. */
  media: ReactNode;
};

type Session = {
  /** Grows with every new session: a stopped session's number never comes back. */
  id: number;
  started: boolean;
  connection: ReturnType<typeof connectAssistantVoice> | null;
};
const newSession = (id: number): Session => ({ id, started: false, connection: null });

function voiceStatusLabel(view: VoiceView) {
  if (view.closing) return "Micro coupé · confirmation en cours…";
  const status = view.selectingLine ? "Mise à jour de la ligne sélectionnée…" : view.message ?? LABELS[view.status];
  if (!view.microphoneMuted) return status;
  return status === LABELS.listening ? "Micro coupé" : `Micro coupé · ${status}`;
}

/**
 * The voice session of one conversation. A session belongs to its `sessionKey`
 * (page, conversation, key connection) and to the conversation being shown:
 * when either changes, the running session stops and its view is cleared, while
 * the composer that holds the microphone stays mounted. Written answers of the
 * voice go to the conversation through `onAnswer`, once each; the member's
 * speech is neither shown nor kept.
 *
 * Starting from the microphone puts the focus on « Arrêter la voix »; when the
 * session ends, the focus comes back to the microphone (or the composer field)
 * unless the member moved it out of the assistant meanwhile.
 */
export function useAssistantVoice({ enabled, sessionKey, input, follows, options, selection, blocked, writtenError, onAnswer, root, returnFocus }: {
  enabled: boolean;
  sessionKey: string;
  input: Omit<VoiceStart, "aiSettings">;
  /**
   * What of the page the session follows, as the composer's label says: its selected line and screen, its screen
   * alone (no line), or nothing of it (the affaire, MergeOne's help).
   */
  follows: "selection" | "screen" | "nothing";
  options: AssistantAiOptions | null | undefined;
  selection: VoiceStart["aiSettings"] | null;
  blocked: boolean;
  writtenError?: string;
  onAnswer(answer: VoiceAnswer): void;
  /** The conversation’s element, inside the assistant’s panel. */
  root: RefObject<HTMLElement | null>;
  /** The composer field, when the microphone cannot take the focus back. */
  returnFocus(): HTMLElement | null;
}): VoiceControls {
  const aiSettings = selection?.source === "personal_api_key" ? selection : null;
  // A new page, conversation, key connection or a hidden conversation opens a new session number. The view belongs
  // to a number, not to a key that can come back: a stopped session is never shown again.
  const key = JSON.stringify([enabled, sessionKey]);
  const [generation, setGeneration] = useState({ key, id: 0 });
  if (generation.key !== key) setGeneration({ key, id: generation.id + 1 });
  const sessionId = generation.key === key ? generation.id : generation.id + 1;
  const [state, setState] = useState<{ id: number; view: VoiceView }>({ id: 0, view: IDLE_VOICE });
  const view = state.id === sessionId ? state.view : IDLE_VOICE;
  const [now, setNow] = useState(() => Date.now());
  const session = useRef<Session>(newSession(0));
  const answer = useRef(onAnswer);
  const fallback = useRef(returnFocus);
  useEffect(() => {
    answer.current = onAnswer;
    fallback.current = returnFocus;
  });
  const interaction = useContext(AssistantInteractionContext);
  // The page's pricing round (TI-746): a line it left before a spoken question may be asked about again.
  const roundAsked = useRef(() => {});
  useEffect(() => {
    roundAsked.current = () => interaction?.pricingRound?.asked();
  });
  const versionId = voiceEstimateVersion(input.scope);
  const selectedLineId = versionId && interaction
    ? follows === "selection" && interaction.selection?.versionId === versionId ? interaction.selection.lineId : null
    : undefined;
  const followed = follows === "nothing" ? null : interaction;
  // On the takeoff page, the item whose detail is shown: the server opens a preparation on that item only.
  const takeoffReview = followed?.takeoffReview ?? null;
  const { itemId: takeoffItemId, planRef } = useTakeoffReviewState(takeoffReview);
  const takeoffPlanRef = planRef ?? undefined;
  // The page's material draft (TI-744): why it refuses a new one, and the open draft to correct, followed while the
  // session runs as it is when the member speaks. Compared as text: a new snapshot only when something changed.
  const materialOnPage = Boolean(followed?.materialDraftOnPage);
  const material = useSyncExternalStore(interaction?.subscribeMaterialDraft ?? noMaterialChange, useCallback(() => {
    if (!materialOnPage) return NO_MATERIAL;
    const blocked = interaction?.materialDraftBlocked?.() ?? null;
    return JSON.stringify({ blocked, draft: blocked === "open" ? interaction?.materialDraftView?.() ?? null : null } satisfies VoiceMaterialState);
  }, [interaction, materialOnPage]), () => NO_MATERIAL);
  const audio = useRef<HTMLAudioElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const focusStop = useRef(false);
  const wasActive = useRef(false);
  const priceId = useId();
  const active = enabled && ["connecting", "listening", "speaking"].includes(view.status);

  // A new session number ends the running session; its late updates, its end included, are ignored.
  useEffect(() => {
    const current = newSession(sessionId);
    session.current = current;
    return () => {
      current.started = false;
      current.connection?.stop();
      current.connection = null;
    };
  }, [sessionId]);
  useEffect(() => {
    if (selectedLineId !== undefined) session.current.connection?.selectLine(selectedLineId);
  }, [selectedLineId]);
  useEffect(() => {
    if (takeoffReview) session.current.connection?.selectTakeoffItem?.(takeoffItemId, takeoffPlanRef);
  }, [takeoffReview, takeoffItemId, takeoffPlanRef]);
  useEffect(() => {
    if (materialOnPage) session.current.connection?.followMaterial?.(JSON.parse(material) as VoiceMaterialState);
  }, [materialOnPage, material]);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(tick);
  }, [active]);
  useEffect(() => {
    if (active && focusStop.current) {
      focusStop.current = false;
      stopButton.current?.focus();
    }
    if (!active && wasActive.current) {
      const focused = document.activeElement;
      const chatbox = root.current?.closest("#mergeone-assistant") ?? root.current;
      if (!focused || focused === document.body || chatbox?.contains(focused)) {
        const mic = root.current?.querySelector<HTMLButtonElement>("[data-assistant-mic]:not([disabled])");
        (options?.defaultSource === "personal_api_key" && mic && !mic.closest("[hidden]") ? mic : fallback.current())?.focus({ preventScroll: true });
      }
    }
    wasActive.current = active;
  }, [active, root, options?.defaultSource]);

  function start() {
    const current = session.current;
    if (!enabled || current.id !== sessionId || !audio.current || current.started || !aiSettings || blocked) return;
    current.started = true;
    focusStop.current = true;
    // What this connection handed over: its own answers and readings, counted from zero. The conversation already
    // ignores an answer it holds.
    const run = { delivered: new Set<string>(), readings: 0 };
    const page = JSON.parse(material) as VoiceMaterialState;
    const attempt = connectAssistantVoice({
      ...input, ...(selectedLineId === undefined ? {} : { selectedLineId }),
      ...(materialOnPage ? { materialDraftOnPage: true } : {}),
      ...(materialOnPage && page.blocked ? { materialDraftBlocked: page.blocked } : {}),
      ...(materialOnPage && page.draft ? { materialDraft: page.draft } : {}),
      ...(takeoffReview ? { takeoffItemId, takeoffPlanRef } : {}), aiSettings,
    }, audio.current, (next) => {
      if (!current.started) return;
      if (next.status === "ended" || next.status === "error") {
        current.started = false;
        current.connection = null;
      }
      for (const written of next.answers) {
        if (run.delivered.has(written.id)) continue;
        run.delivered.add(written.id);
        // The client keeps the last readings only: count from its running total, not from the list's length.
        const total = next.activityCount ?? next.activities.length;
        const fresh = Math.min(Math.max(total - run.readings, 0), next.activities.length);
        run.readings = total;
        answer.current({ id: written.id, text: written.text, activities: fresh ? next.activities.slice(-fresh) : [] });
      }
      setState({ id: current.id, view: next });
    }, interaction?.showWorkflow, () => roundAsked.current());
    if (current.started) current.connection = attempt;
  }

  // The voice speaks through the member's API key: without one, the source does not allow it and no microphone shows.
  const mic = enabled && aiSettings ? (
    <>
      <Tooltip>
        <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" aria-label="Démarrer la voix" data-assistant-mic=""
          aria-describedby={priceId} className={FIELD_CONTROL} onClick={start} disabled={blocked} />}>
          <Mic aria-hidden="true" className="size-4" />
        </TooltipTrigger>
        <TooltipContent className="max-w-72">
          <span><strong className="block">Démarrer la voix</strong> {voiceKeyPrice(options?.sources.personal_api_key)}</span>
        </TooltipContent>
      </Tooltip>
      <span id={priceId} className="sr-only">{voiceKeyPrice(options?.sources.personal_api_key)}</span>
    </>
  ) : null;

  const meter = voiceMeter(view.startedAt ? now - view.startedAt : 0, aiSettings?.source === "personal_api_key");
  const subtitle = voiceSubtitle(view.transcript);
  const microphoneLabel = view.microphoneMuted ? "Réactiver le micro" : "Couper le micro";
  const MicrophoneIcon = view.microphoneMuted ? MicOff : Mic;
  const bar = active ? (
    <div className="flex min-w-0 items-center gap-2 text-sm leading-reading text-(--workbook-composer-text)">
      <span aria-hidden="true" className="flex h-6 shrink-0 items-center gap-1">
        {WAVE.map((height, index) => (
          <i key={index} style={{ height, animationDelay: `${index * 120}ms` }}
            className={cn("w-[3px] rounded-tag bg-(--workbook-composer-text)",
              view.status === "speaking" && "animate-[assistant-voice-wave_900ms_ease-in-out_infinite] motion-reduce:animate-none")} />
        ))}
      </span>
      <div className="min-w-0 flex-1">
        <p role="status" className="m-0 font-semibold">{voiceStatusLabel(view)}</p>
        {subtitle ? <p aria-hidden="true" className="m-0 truncate text-(--workbook-composer-muted)">« {subtitle} »</p> : null}
      </div>
      <p className="m-0 whitespace-nowrap font-mono text-xs tabular-nums text-(--workbook-composer-muted) max-sm:flex max-sm:flex-col max-sm:items-end">
        <span>{meter.elapsed}</span>
        {meter.cost && <>
          <span className="max-sm:hidden"> · </span>
          <span>{meter.cost}</span>
        </>}
      </p>
      <Tooltip>
        <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" aria-label={microphoneLabel}
          className={cn(FIELD_CONTROL, "size-11 rounded-full", view.microphoneMuted && "bg-(--workbook-composer-control)")}
          disabled={view.closing} onClick={() => session.current.connection?.setMicrophoneMuted(!view.microphoneMuted)} />}>
          <MicrophoneIcon aria-hidden="true" className="size-4" />
        </TooltipTrigger>
        <TooltipContent>{microphoneLabel}</TooltipContent>
      </Tooltip>
      <Button ref={stopButton} type="button" size="icon" aria-label="Arrêter la voix"
        className="size-11 shrink-0 rounded-full border-0 bg-(--workbook-composer-send) text-(--workbook-composer-send-text) shadow-none hover:bg-(--workbook-composer-send-hover) hover:text-(--workbook-composer-send-text)"
        disabled={view.closing} onClick={() => session.current.connection?.stop()}>
        <Square aria-hidden="true" className="size-3.5 fill-current" />
      </Button>
    </div>
  ) : null;
  const keyError = view.status === "error" && needsKeyRepair(view.errorCode);
  const notice = !enabled || (keyError && view.errorCode === writtenError) ? null : view.status === "error"
    ? <p role="alert" className="px-2 text-sm text-(--workbook-composer-text)">
        {view.message ?? LABELS.error}{keyError && <AssistantKeyLink />}
      </p>
    : view.status === "ended"
      ? <p role="status" className="px-2 text-xs text-(--workbook-composer-muted)">{view.message ?? LABELS.ended}</p>
      : null;
  const media = (
    <>
      <audio ref={audio} autoPlay />
      {enabled && view.transcript ? (
        <div role="region" aria-label="Transcription de la réponse vocale" className="sr-only">{view.transcript}</div>
      ) : null}
    </>
  );

  function dismissKeyError() {
    if (keyError) setState({ id: sessionId, view: IDLE_VOICE });
  }

  return { active, activities: active ? view.activities : NO_READINGS, mic, bar, notice, dismissKeyError, media };
}
