"use client";

import { useContext, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import { TakeoffBrowserToolsEnabledContext } from "@/components/takeoff/takeoff-tool-view";
import { symbolAreaSchema, type SymbolExample, type SymbolSearchResponse } from "@/lib/takeoff/count-marks-symbol-contracts";
import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

type VisibleCountSheet = {
  itemId: string;
  answerId: string;
  page: number;
  planName: string | null;
  example: SymbolExample | null;
  search: (example: SymbolExample, signal: AbortSignal) => Promise<SymbolSearchResponse | { erreur: string }>;
};

const readInput = z.strictObject({});
const proposalInput = z.strictObject({
  poste: z.uuid().describe("Identifiant du poste renvoyé par lire_feuille_comptage."),
  reponse: z.uuid().describe("Identifiant de la réponse renvoyé par lire_feuille_comptage."),
  page: symbolAreaSchema.shape.page,
  exemple: z.strictObject({
    cadre: symbolAreaSchema.shape.box.describe("Rectangle serré autour d’un symbole de la page, coordonnées [0,1] depuis le haut gauche."),
    equipement: z.boolean().optional().describe("Vrai uniquement si ce symbole d’exemple est lui-même un équipement à compter."),
  }).optional().describe("Laissez vide pour utiliser l’exemple déjà encadré par le chiffreur sur cette feuille."),
});
const missing = { erreur: "La feuille ou le poste a changé. Relisez la feuille de comptage." };

export function useCountSymbolTools(available: boolean, sheet: VisibleCountSheet | null, painted: boolean) {
  const enabled = useContext(TakeoffBrowserToolsEnabledContext);
  const current = useRef<{ sheet: VisibleCountSheet; location: string } | null>(null);
  const lastPaint = useRef<string | null>(null);
  useLayoutEffect(() => {
    const location = window.location.href;
    const identity = enabled && available && sheet ? `${location}:${sheet.answerId}:${sheet.page}` : null;
    if (painted || lastPaint.current !== identity) lastPaint.current = painted ? identity : null;
    current.current = sheet && identity !== null && lastPaint.current === identity ? { sheet, location } : null;
    return () => { current.current = null; };
  }, [available, enabled, painted, sheet]);

  function visible(signal: AbortSignal) {
    return !signal.aborted && current.current?.location === window.location.href ? current.current.sheet : null;
  }

  const [tools] = useState<readonly WebMcpTool[]>(() => [
    {
      name: "lire_feuille_comptage",
      description: "Lit l’identité de la feuille et du poste à compter affichés, et l’exemple de symbole déjà encadré lorsqu’il est sur cette feuille.",
      inputSchema: z.toJSONSchema(readInput),
      annotations: { readOnlyHint: true, untrustedContentHint: true },
      async execute(input, { signal }) {
        if (!readInput.safeParse(input ?? {}).success) return { erreur: "Cet outil n’attend aucun argument." };
        const shown = visible(signal);
        return shown ? { poste: shown.itemId, reponse: shown.answerId, page: shown.page, plan: shown.planName, exemple: shown.example } : missing;
      },
    },
    {
      name: "proposer_reperes_metre",
      description: "Recherche les occurrences du symbole et les propose dans la revue des repères. Le chiffreur décide quoi retenir et reporter au devis.",
      inputSchema: z.toJSONSchema(proposalInput),
      annotations: { untrustedContentHint: true },
      async execute(input, { signal }) {
        const args = proposalInput.safeParse(input);
        const shown = visible(signal);
        if (!args.success) return { erreur: "Indiquez le poste, la réponse, la page et éventuellement le cadre d’un symbole." };
        if (!shown || shown.itemId !== args.data.poste || shown.answerId !== args.data.reponse || shown.page !== args.data.page) return missing;
        const selection = args.data.exemple;
        const example = selection ? { answerId: shown.answerId, page: shown.page, box: selection.cadre,
          ...(selection.equipement && { isEquipment: true as const }) } : shown.example;
        if (!example) return { erreur: "Encadrez un symbole d’exemple sur cette feuille ou fournissez son rectangle." };
        const result = await shown.search(example, signal);
        const after = visible(signal);
        if (!after || after.itemId !== shown.itemId || after.answerId !== shown.answerId || after.page !== shown.page) return missing;
        if ("erreur" in result) return result;
        return { repères_proposés: result.added, état: result.stale === false ? "à vérifier dans la revue des repères" : "périmètre à revérifier" };
      },
    },
  ]);
  useWebMcpTools(enabled && available, tools);
}
