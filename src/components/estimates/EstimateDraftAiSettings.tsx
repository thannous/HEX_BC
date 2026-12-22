"use client";

import { useEffect, useState } from "react";

import { loadEstimateDraftAiOptions } from "@/app/dashboard/estimates/_actions/draft-ai-settings";
import { AssistantAiFeatureSettings } from "@/components/ai/AssistantAiSettings";
import { Alert } from "@/components/ui/alert";
import { aiCeiling } from "@/lib/ai/request-ceilings";
import { confirmedAiRequest, defaultAiRequestSettings, type AiRequestSettingsValue } from "@/lib/ai/request-settings";
import type { EstimateDraftAiRequest } from "@/lib/estimates/schemas";

type Options = Awaited<ReturnType<typeof loadEstimateDraftAiOptions>>;

export function useEstimateDraftAiSettings(versionId: string, enabled: boolean) {
  const [loaded, setLoaded] = useState<{ versionId: string; data: Options | null }>();
  const [choice, setChoice] = useState<{ versionId: string; value: AiRequestSettingsValue }>();
  useEffect(() => {
    if (!enabled) {
      setLoaded(undefined);
      setChoice(undefined);
      return;
    }
    let active = true;
    void loadEstimateDraftAiOptions(versionId).then(
      (data) => { if (active) setLoaded({ versionId, data }); },
      () => { if (active) setLoaded({ versionId, data: null }); },
    );
    return () => { active = false; };
  }, [enabled, versionId]);

  const options = enabled && loaded?.versionId === versionId ? loaded.data : undefined;
  const value = options
    ? (choice?.versionId === versionId ? choice.value : defaultAiRequestSettings(options.defaultSource, options.sources))
    : undefined;
  const request: EstimateDraftAiRequest | null = confirmedAiRequest(value, options);

  return {
    options, value, request,
    setValue: (value: AiRequestSettingsValue) => setChoice({ versionId, value }),
  };
}

export function EstimateDraftAiSettings({ settings, locked = false }: {
  settings: ReturnType<typeof useEstimateDraftAiSettings>;
  locked?: boolean;
}) {
  const { options, value, setValue } = settings;
  if (options === null) {
    return <Alert variant="danger">Impossible de charger les réglages IA. Rouvrez la fenêtre pour réessayer.</Alert>;
  }
  if (!options) {
    return <p role="status" className="text-sm text-muted-foreground">Chargement des réglages IA…</p>;
  }
  return (
    <AssistantAiFeatureSettings
      sources={options.sources}
      defaultSource={options.defaultSource}
      value={value}
      onChange={setValue}
      sourcePicker={{ label: "Source d’IA" }}
      keyCeiling={{ nanoUsd: aiCeiling("generationOrDocument", options.sources.personal_api_key) }}
      locked={locked}
    />
  );
}
