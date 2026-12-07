"use client";

import { useMemo } from "react";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import type { PageNavigation } from "@/components/shell/page-navigation";

/** Project names are supplied by the estimator; only the navigation's built-in labels are translated. */
export function useAffaireNavigationLanguage<T extends PageNavigation | null>(source: T): T {
  const { language, text } = useUiLanguage();
  return useMemo(() => {
    if (!source || language === "fr" || !source.scope?.startsWith("affaire:")) return source;
    return {
      ...source,
      label: text(source.label),
      items: source.items.map((item) => ({
        ...item,
        sourceLabel: item.label,
        label: text(item.id === "submission" ? "Remise de l’offre" : item.label),
        description: item.description && text(item.description),
      })),
    } as T;
  }, [source, language, text]);
}
