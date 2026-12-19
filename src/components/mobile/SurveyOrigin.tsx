"use client";

import { useEffect } from "react";

/** Which mounted part last stated each attribute. */
const writers = new Map<string, object>();

type SurveyOriginProps = { affaireId: string; affaire: string } | { posteId: string; poste: string; zone?: string | null };

/**
 * What the page shown states of itself to « Relevé » of the iOS and Android apps (mobile/README.md): the affaire, and on
 * the detail of a poste, the poste and where its plan is. The app reads these attributes of the document when a reading
 * is opened, to say where it was started; it never writes with them. Each part removes only what it was the last to
 * write, so a page on its way out never clears what the next one has already stated, the same words included.
 */
export function SurveyOrigin(props: SurveyOriginProps) {
  const entries = "affaireId" in props
    ? { releveAffaireId: props.affaireId, releveAffaire: props.affaire }
    : { relevePosteId: props.posteId, relevePoste: props.poste, releveZone: props.zone ?? "" };
  const stated = JSON.stringify(entries);
  useEffect(() => {
    const written = JSON.parse(stated) as Record<string, string>;
    const { dataset } = document.documentElement;
    const writer = {};
    for (const [key, value] of Object.entries(written)) {
      dataset[key] = value;
      writers.set(key, writer);
    }
    return () => {
      for (const key of Object.keys(written)) {
        if (writers.get(key) !== writer) continue;
        writers.delete(key);
        delete dataset[key];
      }
    };
  }, [stated]);
  return null;
}
