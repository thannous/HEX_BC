"use client";

import { Mic, Square } from "lucide-react";
import { useContext, useEffect, useRef, useState } from "react";

import { assistantTurnSettings } from "@/components/ai/AssistantAiSettings";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { AssistantAiOptions } from "@/lib/assistant/request-settings";
import { connectAssistantVoice, IDLE_VOICE, type VoiceStatus } from "@/lib/assistant/voice-client";
import { VOICE_KEY_PRICE, voiceEstimateVersion, type VoiceStart } from "@/lib/assistant/voice-contract";

import { AssistantInteractionContext } from "./interaction-context";

const LABELS: Record<VoiceStatus, string> = {
  idle: "", connecting: "Connexion du micro…", listening: "À l’écoute", speaking: "L’assistant parle",
  ended: "Session vocale terminée", error: "Session vocale interrompue",
};

export function AssistantVoice({ input, options, blocked }: {
  input: Omit<VoiceStart, "aiSettings">;
  options: AssistantAiOptions | null | undefined;
  blocked: boolean;
}) {
  const aiSettings = assistantTurnSettings({
    source: "personal_api_key", preferences: options?.sources.personal_api_key?.preferences ?? null,
  }, options);
  const [view, setView] = useState(IDLE_VOICE);
  const connection = useRef<ReturnType<typeof connectAssistantVoice> | null>(null);
  const started = useRef(false);
  const interaction = useContext(AssistantInteractionContext);
  const versionId = voiceEstimateVersion(input.scope);
  const selectedLineId = versionId && interaction
    ? interaction.selection?.versionId === versionId ? interaction.selection.lineId : null
    : undefined;
  const audio = useRef<HTMLAudioElement>(null);
  const captions = useRef<HTMLDivElement>(null);
  const answers = useRef<HTMLElement>(null);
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
    const box = captions.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [view.transcript]);
  useEffect(() => {
    const box = answers.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [view.answers]);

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
      setView(next);
    }, interaction?.showWorkflow);
    if (started.current) connection.current = attempt;
  }

  return (
    <div className="min-w-0 space-y-1.5">
      <audio ref={audio} autoPlay />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {active ? (
          <Button type="button" variant="outline" size="sm" leftIcon={<Square aria-hidden="true" />}
            disabled={view.closing} onClick={() => connection.current?.stop()}>Arrêter la voix</Button>
        ) : aiSettings ? (
          <Button type="button" variant="outline" size="sm" leftIcon={<Mic aria-hidden="true" />}
            onClick={start} disabled={blocked}>Démarrer la voix</Button>
        ) : (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger render={<span tabIndex={0} className="inline-flex cursor-not-allowed" />}
                data-testid="assistant-voice-unavailable">
                <Button type="button" variant="outline" size="sm" leftIcon={<Mic aria-hidden="true" />}
                  disabled className="pointer-events-none">Démarrer la voix</Button>
              </TooltipTrigger>
              <TooltipContent role="tooltip">La voix est disponible uniquement avec une clé API OpenAI.</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
        {aiSettings ? <span className="text-xs text-muted-foreground">Clé API OpenAI</span> : null}
      </div>
      {aiSettings ? <p className="text-xs text-muted-foreground">{VOICE_KEY_PRICE}</p> : null}
      {active || view.status === "ended" ? (
        <p role="status" className="text-xs text-muted-foreground">{view.closing ? "Micro coupé · confirmation en cours…" : view.selectingLine ? "Mise à jour de la ligne sélectionnée…" : view.message ?? LABELS[view.status]}</p>
      ) : null}
      {view.status === "error" ? <p role="alert" className="text-sm text-destructive">{view.message ?? LABELS.error}</p> : null}
      {view.answers.length ? (
        <section ref={answers} aria-label="Réponses de l’assistant vocal" tabIndex={0}
          className="max-h-32 space-y-2 overflow-y-auto whitespace-pre-wrap break-words text-sm">
          {view.answers.map(({ id, text }) => <p key={id}>{text}</p>)}
        </section>
      ) : null}
      {view.transcript ? (
        <div ref={captions} role="region" aria-label="Transcription de la réponse vocale"
          tabIndex={0} className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-xs text-muted-foreground">{view.transcript}</div>
      ) : null}
      {view.activities.length ? (
        <ul aria-label="Lectures de l’assistant vocal" className="max-h-16 overflow-y-auto text-xs text-muted-foreground">
          {view.activities.map((activity, index) => <li key={index}>{activity}</li>)}
        </ul>
      ) : null}
    </div>
  );
}
