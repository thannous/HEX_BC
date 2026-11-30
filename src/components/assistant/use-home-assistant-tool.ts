"use client";

import { useEffect, useMemo, useRef } from "react";
import { z } from "zod";

import { loadAssistantAiOptions } from "@/app/dashboard/_actions/assistant";
import { assistantTurnSettings } from "@/components/ai/AssistantAiSettings";
import { AI_REQUEST_SOURCE_LABELS, defaultAiRequestSettings } from "@/lib/ai/request-settings";
import { assistantPageForPath, assistantPageInfo } from "@/lib/assistant/page-context";
import type { AssistantSourceLink } from "@/lib/assistant/session-context";
import type { VoiceStart } from "@/lib/assistant/voice-contract";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

const MAX_QUESTION_LENGTH = 4000;
const questionInput = z.object({ question: z.string().trim().min(1).max(MAX_QUESTION_LENGTH) }).strict();
export type HomeAssistantAnswer = { reponse: string; liens: AssistantSourceLink[] } | { erreur: string };
type Ask = (question: string, settings: VoiceStart["aiSettings"], signal: AbortSignal) => Promise<HomeAssistantAnswer>;

export function useHomeAssistantTool(onHome: boolean, userId: string, tenantId: string, open: () => void, ask: Ask) {
  const current = useRef({ open, ask });
  useEffect(() => { current.current = { open, ask }; }, [open, ask]);

  const tools = useMemo<WebMcpTool[]>(() => {
    let active = false;
    return [{
      name: "poser_question_assistant_accueil",
      description: "Pose une question à l’assistant MergeOne sur l’accueil. Ouvre la chatbox, envoie seulement la question à la source IA par défaut de Mon profil (forfait ChatGPT ou clé API OpenAI facturée selon les plafonds de l’assistant) et renvoie la réponse.",
      inputSchema: {
        type: "object", required: ["question"], additionalProperties: false,
        properties: { question: { type: "string", minLength: 1, maxLength: MAX_QUESTION_LENGTH } },
      },
      annotations: { untrustedContentHint: true },
      async execute(input, { signal }) {
        const parsed = questionInput.safeParse(input);
        if (!parsed.success) return { erreur: "Saisissez une question de 1 à 4 000 caractères." };
        if (active) return { erreur: "Une question Web MCP est déjà en cours." };
        const onHomePage = () => assistantPageForPath(window.location.pathname) === "home";
        if (signal.aborted || !onHomePage()) return { erreur: "Ouvrez l’accueil de MergeOne pour utiliser cet outil." };
        active = true;
        try {
          const options = await loadAssistantAiOptions(undefined, { userId, tenantId });
          signal.throwIfAborted();
          if (!onHomePage()) return { erreur: "Ouvrez l’accueil de MergeOne pour utiliser cet outil." };
          if (!options.ok) return { erreur: options.message };
          const defaults = defaultAiRequestSettings(options.data.defaultSource, options.data.sources);
          const settings = assistantTurnSettings(defaults, options.data);
          if (!settings) return { erreur: "Vérifiez la source IA par défaut et son modèle dans Mon profil." };
          current.current.open();
          const answer = await current.current.ask(parsed.data.question, settings, signal);
          signal.throwIfAborted();
          return "erreur" in answer ? answer : { page: assistantPageInfo("home").page, source: AI_REQUEST_SOURCE_LABELS[settings.source], ...answer };
        } catch {
          return { erreur: signal.aborted ? "La question Web MCP a été interrompue." : "La question Web MCP n’a pas pu être envoyée." };
        } finally {
          active = false;
        }
      },
    }];
  }, [userId, tenantId]);
  useWebMcpTools(onHome, tools);
}
