"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import type { LabVectorPage } from "@/lib/takeoff/lab/contracts";
import { withToolOutputs } from "@/lib/takeoff/review-tool-results";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import { useWebMcpTools } from "@/lib/webmcp/use-webmcp-tools";

const input = z.strictObject({ suite: z.uuid().optional().describe("Curseur suivant renvoyé pour cette lecture uniquement.") });
const size = z.number().nonnegative();
const percent = size.max(100);
const output = z.strictObject({
  page: z.int().positive(),
  support: z.enum(["layers", "colours", "raster"]),
  echelle: z.enum(["verified", "calibrated", "format", "unverified", "zoned"]),
  cartouche: z.string().nullable(), denominateur: size.nullable(), cotesCoherentes: z.int().nonnegative(),
  alerte: z.string().nullable(), groupesSansDimension: z.int().nonnegative(),
  axes: z.array(z.strictObject({
    reseau: z.string(), sousReseau: z.int().positive().nullable(), matiere: z.string().nullable(), dimension: z.string().nullable(),
    longueurPapierMm: size, longueurEnPlanM: size.nullable(),
  })),
  indicesSepares: z.array(z.strictObject({
    couleur: z.string(), dimensionProche: z.string(), paires: z.int().positive(), papierMm: size, exempleX: percent, exempleY: percent,
  })),
  totalAxes: z.int().nonnegative(), totalIndices: z.int().nonnegative().nullable(),
  suivant: z.uuid().nullable(),
});

export function scaleWarning(scale: LabVectorPage["scale"]) {
  if (scale.status !== "unverified") return null;
  switch (scale.reason) {
    case "no_dimension_format_differs": return "Le format du PDF diffère du cartouche. Vérifiez une cote avant de convertir les longueurs.";
    case "dimension_mismatch": return "Une cote contredit l’échelle. Vérifiez le dessin avant toute conversion.";
    case "ambiguous_scale": return "Plusieurs échelles sont possibles. Vérifiez la zone du dessin.";
    default: return "Échelle non vérifiée. Repérez une cote lisible avant de convertir les longueurs.";
  }
}

export function axisPage(reading: LabVectorPage, start: number) {
  const { scale, networks, side_hints: hints } = reading;
  const singleScale = ["verified", "format", "calibrated"].includes(scale.status);
  const items = hints ?? [];
  const end = start + 5;
  return {
    page: reading.page, support: reading.mode, echelle: scale.status,
    cartouche: scale.cartouche?.match(/^\s*1\s*[:/]\s*\d{1,5}\s*$/)?.[0] ?? null,
    denominateur: singleScale ? scale.denominator : null, cotesCoherentes: scale.consistent_cotes,
    groupesSansDimension: networks.filter(row => !row.printed_size).length,
    alerte: reading.mode === "raster" ? "Lecture sur image. L’absence d’axe ne signifie pas une quantité nulle." : scaleWarning(scale),
    axes: networks.slice(start, end).map(axis => ({
      reseau: axis.network, sousReseau: axis.sub_network ?? null, matiere: axis.material, dimension: axis.printed_size ?? null,
      longueurPapierMm: Math.round(axis.length_pt * MM_PER_POINT * 100) / 100,
      longueurEnPlanM: singleScale && scale.denominator && reading.mode !== "raster" ? axis.length_m : null,
    })),
    indicesSepares: items.slice(Math.max(0, start - networks.length), Math.max(0, end - networks.length))
      .map(hint => ({ couleur: hint.color, dimensionProche: hint.nearby_size, paires: hint.pairs,
        papierMm: hint.paper_mm, exempleX: hint.x_pct, exempleY: hint.y_pct })),
    totalAxes: networks.length, totalIndices: hints === null ? null : items.length,
    suivant: end < networks.length + items.length ? crypto.randomUUID() : null,
  };
}

export function useLabAxisTool(enabled: boolean, reading: LabVectorPage | null, failed = false) {
  const unavailable = useRef(false);
  const shown = useRef<{ reading: LabVectorPage; href: string; cursor?: string; start: number } | null>(null);
  useLayoutEffect(() => {
    unavailable.current = enabled && failed;
    shown.current = enabled && reading ? { reading, href: window.location.href, start: 0 } : null;
    return () => { shown.current = null; };
  }, [enabled, reading, failed]);

  const [tools] = useState(() => withToolOutputs([{
    name: "lire_axes_feuille", browserOnly: true,
    description: "Lit la feuille entière du labo, hors devis. Axes bruts groupés par réseau, sous-réseau (numéro local), matière et dimension, sans déduction des zones communes ni ajout des verticales. " +
      "Si groupesSansDimension > 0, les totaux par dimension sont incomplets. Les indices de traits parallèles sont séparés, jamais à additionner. Dimension voisine à vérifier, exemple en % depuis le haut gauche. " +
      "Un totalIndices à null indique un calcul interrompu. Ne pas convertir sans échelle vérifiée. Renvoyer suivant dans suite.",
    annotations: { readOnlyHint: true, untrustedContentHint: true },
    inputSchema: z.toJSONSchema(input),
    async execute(args, { signal }) {
      const current = shown.current;
      const parsed = input.safeParse(args);
      if (!current && unavailable.current) return { erreur: "Lecture indisponible. Utilisez « Réessayer la lecture » sur la feuille." };
      if (!current || signal.aborted || current.href !== window.location.href) return { erreur: "Relisez la feuille active." };
      if (!parsed.success || (parsed.data.suite && current.cursor !== parsed.data.suite)) {
        return { erreur: "Lecture périmée ou inconnue. Recommencez sans curseur." };
      }
      const start = parsed.data.suite ? current.start : 0;
      const result = axisPage(current.reading, start);
      current.cursor = result.suivant ?? undefined;
      current.start = start + result.axes.length + result.indicesSepares.length;
      return result;
    },
  }], { lire_axes_feuille: output }));
  // Keep the native handle alive across document changes. The ref refuses calls during the transition.
  useWebMcpTools(enabled, tools);
}
