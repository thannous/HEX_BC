"use client";

import { Mic, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { AI_REQUEST_SOURCE_LABELS } from "@/lib/ai/request-settings";
import { connectAssistantVoice, IDLE_VOICE, type VoiceStatus } from "@/lib/assistant/voice-client";
import { VOICE_KEY_PRICE, type VoiceStart } from "@/lib/assistant/voice-contract";

const LABELS: Record<VoiceStatus, string> = {
  idle: "", connecting: "Connexion du micro…", listening: "À l’écoute", speaking: "L’assistant parle",
  ended: "Session vocale terminée", error: "Session vocale interrompue",
};

export function AssistantVoice({ input, blocked }: { input: VoiceStart; blocked: boolean }) {
  const [view, setView] = useState(IDLE_VOICE);
  const stop = useRef<(() => void) | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const captions = useRef<HTMLDivElement>(null);
  const active = ["connecting", "listening", "speaking"].includes(view.status);
  useEffect(() => () => {
    const release = stop.current;
    stop.current = null;
    release?.();
  }, []);
  useEffect(() => {
    const box = captions.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [view.transcript]);

  function start() {
    if (!audio.current || stop.current) return;
    stop.current = () => {};
    const attempt = connectAssistantVoice(input, audio.current, (next) => {
      if (!stop.current) return;
      if (next.status === "ended" || next.status === "error") stop.current = null;
      setView(next);
    });
    if (stop.current) stop.current = attempt;
  }

  return (
    <div className="min-w-0 space-y-1.5">
      <audio ref={audio} autoPlay />
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {active ? (
          <Button type="button" variant="outline" size="sm" leftIcon={<Square aria-hidden="true" />}
            disabled={view.closing} onClick={() => stop.current?.()}>Arrêter la voix</Button>
        ) : (
          <Button type="button" variant="outline" size="sm" leftIcon={<Mic aria-hidden="true" />}
            onClick={start} disabled={blocked}>Démarrer la voix</Button>
        )}
        <span className="text-xs text-muted-foreground">{AI_REQUEST_SOURCE_LABELS[input.aiSettings.source]}</span>
      </div>
      {input.aiSettings.source === "personal_api_key" ? <p className="text-xs text-muted-foreground">{VOICE_KEY_PRICE}</p> : null}
      {active || view.status === "ended" ? (
        <p role="status" className="text-xs text-muted-foreground">{view.closing ? "Fermeture de la voix…" : view.message ?? LABELS[view.status]}</p>
      ) : null}
      {view.status === "error" ? <p role="alert" className="text-sm text-destructive">{view.message ?? LABELS.error}</p> : null}
      {view.transcript ? (
        <div ref={captions} role="region" aria-label="Transcription de la réponse vocale"
          tabIndex={0} className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-sm">{view.transcript}</div>
      ) : null}
      {view.activities.length ? (
        <ul aria-label="Lectures de l’assistant vocal" className="max-h-16 overflow-y-auto text-xs text-muted-foreground">
          {view.activities.map((activity, index) => <li key={index}>{activity}</li>)}
        </ul>
      ) : null}
    </div>
  );
}
