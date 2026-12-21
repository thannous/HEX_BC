"use client";

import { useContext, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { useDashboardAssistant } from "@/components/assistant/dock-context";
import { withToolOutputs } from "@/lib/takeoff/review-tool-results";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";
import { TakeoffBrowserToolsEnabledContext, TakeoffToolViewContext } from "./takeoff-tool-view";

const input = z.strictObject({});
const output = z.strictObject({
  lotPrioritaire: z.string().nullable(), total: z.int().positive(), debut: z.int().nonnegative(),
  classementPartiel: z.boolean(),
  feuilles: z.array(z.strictObject({
    plan: z.string(), page: z.int().positive(), type: z.string().nullable(), lots: z.array(z.string()),
    specialites: z.array(z.string()), source: z.string(), aVerifier: z.boolean(), motif: z.string().nullable(),
    cochee: z.boolean(),
  })).min(1).max(60),
});

/** Read the open list only. The preparation also opens in the affaire, outside the takeoff route. */
export function useLocalSheetTool(view: z.infer<typeof output> | null) {
  const dock = useDashboardAssistant();
  const inTakeoff = useContext(TakeoffToolViewContext) !== null;
  const browserEnabled = useContext(TakeoffBrowserToolsEnabledContext);
  const enabled = inTakeoff ? browserEnabled : dock?.webMcp === true;
  const list = useRef<HTMLUListElement>(null);
  const shown = useRef<{ view: z.infer<typeof output>; href: string } | null>(null);
  useLayoutEffect(() => {
    shown.current = enabled && view ? { view, href: window.location.href } : null;
    return () => { shown.current = null; };
  }, [enabled, view]);

  const [tools] = useState(() => withToolOutputs([{
    name: "lire_classement_feuilles",
    description: "Lit les indices du classement local affiché après « Classer sans IA ». Seule la tranche affichée est rendue. Les lots sont indicatifs. Une case cochée ne valide pas le contenu. Aucun fichier n’est ouvert ni aucune sélection modifiée.",
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    inputSchema: z.toJSONSchema(input),
    async execute(args, { signal }) {
      if (!input.safeParse(args).success) return { erreur: "Cet outil ne prend aucun paramètre." };
      const current = shown.current;
      const element = list.current;
      if (signal.aborted || current?.href !== window.location.href || !element?.isConnected
        || element.closest('[hidden], [inert], [aria-hidden="true"]') || element.checkVisibility?.({ visibilityProperty: true }) === false) {
        return { erreur: "Le classement des feuilles n’est plus affiché." };
      }
      return current.view;
    },
  }], { lire_classement_feuilles: output }));
  useWebMcpTools(enabled && view !== null, tools);
  return list;
}
