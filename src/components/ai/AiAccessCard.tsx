"use client";

import dynamic from "next/dynamic";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { AiSpendingLimits } from "@/components/ai/AiSpendingLimits";
import { AiAnalysisPreferencesCard } from "@/components/ai/AiAnalysisPreferencesCard";
import { useAssistantAiSettings } from "@/components/ai/AssistantAiSettings";
import { ApiKeyAccessEntry } from "@/components/ai/ApiKeyAccessEntry";
import { ChatGptConnectionCard, type ChatGptAnalysisOptions } from "@/components/ai/ChatGptConnectionCard";
import { RevealOnHash } from "@/components/ui/reveal-on-hash";
import { PageSection } from "@/components/layout/page-section";
import type { ApiKeyAccessState } from "@/lib/ai/access/contracts";

// Loaded only where the page offers it: elsewhere the profile neither carries nor asks anything about a Claude key.
const ClaudeKeyEntry = dynamic(
  () => import("@/components/ai/ClaudeKeyEntry").then((module) => ({ default: module.ClaudeKeyEntry })),
  { ssr: false, loading: () => null },
);

/** « Accès IA » in Mon profil. The member chooses the default payer, model and reasoning effort here. */
export function AiAccessCard({ claudeKey = false }: { /** claudeKeyOffered */ claudeKey?: boolean }) {
  const [keyState, setKeyState] = useState<ApiKeyAccessState | null>(null);
  const [chatgpt, setChatGpt] = useState<ChatGptAnalysisOptions | null>();
  const assistant = useAssistantAiSettings();
  const previous = useRef({ keyState, chatgpt });
  // The dashboard keeps the assistant mounted across pages. Refresh an existing catalogue after a
  // profile change and drop any unsent override from the old profile.
  const refreshLoadedOptions = useEffectEvent(() => {
    assistant?.choose();
    if (assistant?.options || assistant?.pending || assistant?.error) assistant.refresh();
  });
  useEffect(() => {
    const { keyState: key, chatgpt: plan } = previous.current;
    previous.current = { keyState, chatgpt };
    // Loading the two cards on a visit is not a profile edit. A disconnected plan reports null.
    const planChanged = plan !== undefined && (Boolean(plan) !== Boolean(chatgpt)
      || plan?.preferences?.model !== chatgpt?.preferences?.model
      || plan?.preferences?.reasoningEffort !== chatgpt?.preferences?.reasoningEffort);
    if ((key !== null && key !== keyState) || planChanged) refreshLoadedOptions();
  }, [keyState, chatgpt]);

  return (
    <PageSection title="Accès IA" className="[&_h3]:scroll-mt-6 [&_h3:target]:text-primary">
      {/* The profile initially renders a loader. Revisit deep links once their sections mount. */}
      <RevealOnHash targetId="section-abonnement-chatgpt" />
      <RevealOnHash targetId="section-cle-api" />
      <div className="divide-y divide-border-subtle">
        {keyState || chatgpt ? (
          <div className="pb-6">
            <RevealOnHash targetId="section-reglages-ia-par-defaut" />
            <AiAnalysisPreferencesCard keyState={keyState} chatgpt={chatgpt ?? null} onKeyStateChange={setKeyState} onChatGptChange={setChatGpt} />
          </div>
        ) : null}
        {keyState && keyState.status !== "unavailable" && (
          <div className="py-6">
            <AiSpendingLimits key={keyState.status === "saved" ? keyState.connection.connectionId : "empty"} besideClaude={claudeKey} state={keyState} onSaved={setKeyState} />
          </div>
        )}
        <div className="py-6">
          <ChatGptConnectionCard onOptionsChange={setChatGpt} selectedModel={chatgpt?.preferences?.model} />
        </div>
        <div className="pt-6 not-last:pb-6">
          <ApiKeyAccessEntry besideClaude={claudeKey} state={keyState} onStateChange={setKeyState} />
        </div>
        {claudeKey ? <ClaudeKeyEntry className="pt-6" saidAbove={keyState?.status === "unavailable" ? keyState.message : null} /> : null}
      </div>
    </PageSection>
  );
}
