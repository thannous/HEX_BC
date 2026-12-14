"use client";

import { useEffect, useState } from "react";

import { aiAccessApi } from "@/components/ai/ai-access-api";
import type { ApiKeyAccessState } from "@/lib/ai/access/contracts";
import { aiCeiling, formatAiCeiling, type AiCeilingKind } from "@/lib/ai/request-ceilings";

/** Screens that follow Mon profil without their own source selector. Only metadata is read. */
export function useProfileKeyCeiling(kind: AiCeilingKind, enabled = true) {
  const [state, setState] = useState<ApiKeyAccessState | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void aiAccessApi.state().then(next => {
      if (active) setState(next);
    }).catch(() => {
      // The server refuses personal-key dispatch without a current offer. Keep the plan usable.
      if (active) setState(null);
    });
    return () => { active = false; };
  }, [enabled]);
  if (!enabled || state?.status !== "saved" || state.analysisPreferences?.billingSource !== "personal_api_key") return null;
  return { offerId: state.connection.offerId, notice: "Clé API OpenAI · Plafond de " + formatAiCeiling(aiCeiling(kind, state)) + " par demande." };
}
