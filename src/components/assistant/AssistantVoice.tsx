"use client";

import { Mic, Square } from "lucide-react";
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";

import { assistantTurnSettings } from "@/components/ai/AssistantAiSettings";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { voiceMeter, voiceSubtitle } from "@/lib/assistant/dock-presentation";
import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import { connectAssistantVoice, IDLE_VOICE, type VoiceStatus, type VoiceView } from "@/lib/assistant/voice-client";
import { VOICE_KEY_PRICE, voiceEstimateVersion, type VoiceStart } from "@/lib/assistant/voice-contract";
import { cn } from "@/lib/utils";

import { AssistantInteractionContext } from "./interaction-context";

const LABELS: Record<VoiceStatus, string> = {
  idle: "", connecting: "Connexion du micro…", listening: "À l’écoute", speaking: "L’assistant parle",
  ended: "Session vocale terminée", error: "Session vocale interrompue",
};
const WAVE = [6, 14, 9, 16, 7];

/** The round controls of the composer and of the voice bar: 34 px, bordered. */
export const ROUND_CONTROL = "size-[34px] shrink-0 rounded-full border border-(--workbook-composer-border) bg-transparent text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)";

export type VoiceAnswer = { id: string; text: string };
/** What the conversation shows of a running session: it folds while the voice is active and lists its readings. */
export type VoiceThreadState = { active: boolean; activities: string[] };
export type VoiceControls = {
  active: boolean;
  /** The microphone button of the composer. */
  mic: ReactNode;
  /** The voice bar, while a session connects, listens or speaks. */
  bar: ReactNode;
  /** The end or error message once a session is over. */
  notice: ReactNode;
};

function voiceStatusLabel(view: VoiceView) {
  return view.closing ? "Micro coupé · confirmation en cours…"
    : view.selectingLine ? "Mise à jour de la ligne sélectionnée…" : view.message ?? LABELS[view.status];
}

/**
 * The voice session of one conversation. It is mounted again when the page or
 * the conversation changes, which stops a running session. Written answers of
 * the voice go to the conversation through `onAnswer`, once each; the member's
 * speech is neither shown nor kept.
 */
export function AssistantVoice({ input, options, blocked, onAnswer, onStateChange, children }: {
  input: Omit<VoiceStart, "aiSettings">;
  options: AssistantAiOptions | null | undefined;
  blocked: boolean;
  onAnswer(answer: VoiceAnswer): void;
  onStateChange?(state: VoiceThreadState): void;
  children(voice: VoiceControls): ReactNode;
}) {
  const aiSettings = assistantTurnSettings({
    source: "personal_api_key", preferences: options?.sources.personal_api_key?.preferences ?? null,
  }, options);
  const [view, setView] = useState(IDLE_VOICE);
  const [now, setNow] = useState(() => Date.now());
  const connection = useRef<ReturnType<typeof connectAssistantVoice> | null>(null);
  const started = useRef(false);
  const delivered = useRef(new Set<string>());
  const answer = useRef(onAnswer);
  const report = useRef(onStateChange);
  useEffect(() => {
    answer.current = onAnswer;
    report.current = onStateChange;
  });
  const interaction = useContext(AssistantInteractionContext);
  const versionId = voiceEstimateVersion(input.scope);
  const selectedLineId = versionId && interaction
    ? interaction.selection?.versionId === versionId ? interaction.selection.lineId : null
    : undefined;
  const audio = useRef<HTMLAudioElement>(null);
  const priceId = useId();
  const active = ["connecting", "listening", "speaking"].includes(view.status);
  useEffect(() => () => {
    started.current = false;
    connection.current?.stop();
    connection.current = null;
  }, []);
  useEffect(() => {
    if (selectedLineId !== undefined) connection.current?.selectLine(selectedLineId);
  }, [selectedLineId]);
  useEffect(() => {
    report.current?.({ active, activities: active ? view.activities : [] });
  }, [active, view.activities]);
  useEffect(() => () => report.current?.({ active: false, activities: [] }), []);
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(tick);
  }, [active]);

  function start() {
    if (!audio.current || started.current || !aiSettings || blocked) return;
    started.current = true;
    const attempt = connectAssistantVoice({
      ...input, ...(selectedLineId === undefined ? {} : { selectedLineId }),
      ...(interaction?.materialDraftOnPage ? { materialDraftOnPage: true } : {}), aiSettings,
    }, audio.current, (next) => {
      if (!started.current) return;
      if (next.status === "ended" || next.status === "error") {
        started.current = false;
        connection.current = null;
      }
      for (const written of next.answers) {
        if (delivered.current.has(written.id)) continue;
        delivered.current.add(written.id);
        answer.current({ id: written.id, text: written.text });
      }
      setView(next);
    }, interaction?.showWorkflow);
    if (started.current) connection.current = attempt;
  }

  const roundMic = cn(ROUND_CONTROL, "disabled:opacity-50");
  const mic = aiSettings ? (
    <>
      <Tooltip>
        <TooltipTrigger render={<Button type="button" variant="ghost" size="icon" aria-label="Démarrer la voix"
          aria-describedby={priceId} className={roundMic} onClick={start} disabled={blocked} />}>
          <Mic aria-hidden="true" className="size-4" />
        </TooltipTrigger>
        <TooltipContent className="max-w-72">{VOICE_KEY_PRICE}</TooltipContent>
      </Tooltip>
      <span id={priceId} className="sr-only">{VOICE_KEY_PRICE}</span>
    </>
  ) : (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="inline-flex shrink-0 cursor-not-allowed rounded-full" />}
        data-testid="assistant-voice-unavailable">
        <Button type="button" variant="ghost" size="icon" aria-label="Démarrer la voix" disabled
          className={cn(roundMic, "pointer-events-none")}>
          <Mic aria-hidden="true" className="size-4" />
        </Button>
      </TooltipTrigger>
      <TooltipContent role="tooltip">La voix est disponible uniquement avec une clé API OpenAI.</TooltipContent>
    </Tooltip>
  );

  const meter = voiceMeter(view.startedAt ? now - view.startedAt : 0, aiSettings?.source === "personal_api_key");
  const subtitle = voiceSubtitle(view.transcript);
  const bar = active ? (
    <div className="flex min-w-0 items-center gap-2.5 px-3 py-2 text-[13px] leading-[1.45] text-(--workbook-composer-text)">
      <span aria-hidden="true"
        className="grid size-[34px] shrink-0 place-items-center rounded-full bg-(--workbook-composer-send) text-(--workbook-composer-send-text) shadow-[0_0_0_4px_color-mix(in_oklab,var(--workbook-composer-send)_30%,transparent)]">
        <span className="flex h-4 items-center gap-0.5">
          {WAVE.map((height, index) => (
            <i key={index} style={{ height, animationDelay: `${index * 120}ms` }}
              className={cn("w-[3px] rounded-[2px] bg-(--workbook-composer-send-text)",
                view.status === "speaking" && "animate-[assistant-voice-wave_900ms_ease-in-out_infinite] motion-reduce:animate-none")} />
          ))}
        </span>
      </span>
      <div className="min-w-0 flex-1">
        <p role="status" className="text-[11.5px] font-[550] text-(--workbook-composer-muted)">{voiceStatusLabel(view)}</p>
        {subtitle ? <p aria-hidden="true" className="truncate">« {subtitle} »</p> : null}
      </div>
      <p className="whitespace-nowrap text-end text-[11.5px] tabular-nums text-(--workbook-composer-muted)">
        <span className="block">{meter.elapsed}</span>
        {meter.cost ? <span className="block">{meter.cost}</span> : null}
      </p>
      <Button type="button" variant="ghost" size="icon" aria-label="Arrêter la voix" className={ROUND_CONTROL}
        disabled={view.closing} onClick={() => connection.current?.stop()}>
        <Square aria-hidden="true" className="size-3.5 fill-current" />
      </Button>
    </div>
  ) : null;
  const notice = view.status === "error"
    ? <p role="alert" className="px-2 text-[13px] text-(--workbook-composer-text)">{view.message ?? LABELS.error}</p>
    : view.status === "ended"
      ? <p role="status" className="px-2 text-[11.5px] text-(--workbook-composer-muted)">{view.message ?? LABELS.ended}</p>
      : null;

  return (
    <>
      <audio ref={audio} autoPlay />
      {children({ active, mic, bar, notice })}
      {view.transcript ? (
        <div role="region" aria-label="Transcription de la réponse vocale" className="sr-only">{view.transcript}</div>
      ) : null}
    </>
  );
}
