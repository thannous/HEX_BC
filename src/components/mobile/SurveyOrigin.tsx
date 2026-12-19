"use client";

import { useEffect } from "react";

type SurveyOriginProps = { affaireId: string; affaire: string } | { posteId: string; poste: string; zone?: string | null };

/**
 * What the page shown states of itself to « Relevé » of the iOS and Android apps (mobile/README.md): the affaire, and on
 * the detail of a poste, the poste and where its plan is. The app reads these attributes of the document when a reading
 * is opened, to say where it was started; it never writes with them. Each part removes only what it wrote, so a page on
 * its way out never clears what the next one has already stated.
 */
export function SurveyOrigin(props: SurveyOriginProps) {
  const entries = "affaireId" in props
    ? { releveAffaireId: props.affaireId, releveAffaire: props.affaire }
    : { relevePosteId: props.posteId, relevePoste: props.poste, releveZone: props.zone ?? "" };
  const stated = JSON.stringify(entries);
  useEffect(() => {
    const written = JSON.parse(stated) as Record<string, string>;
    const { dataset } = document.documentElement;
    for (const [key, value] of Object.entries(written)) dataset[key] = value;
    return () => {
      for (const [key, value] of Object.entries(written)) if (dataset[key] === value) delete dataset[key];
    };
  }, [stated]);
  return null;
}
