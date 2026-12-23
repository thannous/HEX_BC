"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";

import type { WebMcpTool } from "@/lib/webmcp/model-context";
import { FLOW_DIRECTIONS, type LabVectorPage } from "@/lib/takeoff/lab/contracts";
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
    couleur: z.string(), dimensionProche: z.string(), paires: z.int().positive(), pairesReliees: z.int().nonnegative(), papierMm: size, exempleX: percent, exempleY: percent,
  })),
  totalAxes: z.int().nonnegative(), totalIndices: z.int().nonnegative().nullable(),
  suivant: z.uuid().nullable(),
});

export function scaleWarning(scale: LabVectorPage["scale"]) {
  if (scale.status !== "unverified") return null;
  switch (scale.reason) {
    case "no_dimension_format_differs": return "Le format du PDF diffère du cartouche. Vérifiez une cote avant de convertir les longueurs.";
    case "dimension_mismatch": return "Une cote contredit l’échelle. Vérifiez le dessin avant toute conversion.";
    case "view_scale_differs": return "Le fichier dessine cette vue à une autre échelle que le cartouche. Vérifiez une cote avant de convertir les longueurs.";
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
      .map(hint => ({ couleur: hint.color, dimensionProche: hint.nearby_size, paires: hint.pairs, pairesReliees: hint.linked_pairs ?? 0,
        papierMm: hint.paper_mm, exempleX: hint.x_pct, exempleY: hint.y_pct })),
    totalAxes: networks.length, totalIndices: hints === null ? null : items.length,
    suivant: end < networks.length + items.length ? crypto.randomUUID() : null,
  };
}

const flowOutput = z.strictObject({
  page: z.int().positive(),
  surImage: z.boolean(), statut: z.enum(["read", "no_legend", "unsupported", "limit"]),
  niveau: z.strictObject({
    nom: z.string(), referentiel: z.string(), finition: z.enum(["brut", "fini"]), altitudeM: z.number(),
  }).nullable(),
  points: z.array(z.strictObject({
    sens: z.enum(FLOW_DIRECTIONS), couleur: z.string(), reseauProche: z.string().nullable(),
    dimensionProche: z.string().nullable(), xPct: percent, yPct: percent,
  })),
  totalIndices: z.int().nonnegative().nullable(), suivant: z.uuid().nullable(),
});

function flowPage(reading: LabVectorPage, start: number) {
  const flow = reading.mode === "raster" && !reading.flow?.vector_overlay ? undefined : reading.flow;
  const level = flow?.level;
  const points = flow?.status === "read" ? flow.points : null;
  const end = start + 10;
  return {
    page: reading.page, surImage: !!flow?.vector_overlay, statut: flow?.status ?? "unsupported",
    niveau: level ? { nom: level.label, referentiel: level.datum, finition: level.finish, altitudeM: level.altitude_m } : null,
    points: (points ?? []).slice(start, end).map(p => ({
      sens: p.direction, couleur: p.color, reseauProche: p.nearby_network, dimensionProche: p.nearby_size,
      xPct: p.x_pct, yPct: p.y_pct,
    })),
    totalIndices: points?.length ?? null, suivant: points && end < points.length ? crypto.randomUUID() : null,
  };
}

type Cursor = { next: string | null; start: number };
type Shown = { reading: LabVectorPage; href: string; axes?: Cursor; flow?: Cursor };

export function useLabAxisTool(enabled: boolean, reading: LabVectorPage | null, failed = false) {
  const unavailable = useRef(false);
  const shown = useRef<Shown | null>(null);
  useLayoutEffect(() => {
    unavailable.current = enabled && failed;
    shown.current = enabled && reading ? { reading, href: window.location.href } : null;
    return () => { shown.current = null; };
  }, [enabled, reading, failed]);

  const [tools] = useState(() => {
    function reader(kind: "axes" | "flow", name: string, description: string): WebMcpTool {
      return {
        name, browserOnly: true, description: description + " Renvoyer suivant dans suite.",
        annotations: { readOnlyHint: true, untrustedContentHint: true },
        inputSchema: z.toJSONSchema(input),
        async execute(args, { signal }) {
          const current = shown.current;
          const parsed = input.safeParse(args);
          if (!current && unavailable.current) return { erreur: "Lecture indisponible. Utilisez « Réessayer la lecture » sur la feuille." };
          if (!current || signal.aborted || current.href !== window.location.href) return { erreur: "Relisez la feuille active." };
          const cursor = current[kind];
          if (!parsed.success || (parsed.data.suite && cursor?.next !== parsed.data.suite)) {
            return { erreur: "Lecture périmée ou inconnue. Recommencez sans curseur." };
          }
          const start = parsed.data.suite && cursor ? cursor.start : 0;
          const result = kind === "axes" ? axisPage(current.reading, start) : flowPage(current.reading, start);
          const length = "axes" in result ? result.axes.length + result.indicesSepares.length : result.points.length;
          current[kind] = { next: result.suivant, start: start + length };
          return result;
        },
      };
    }
    return withToolOutputs([
      reader("axes", "lire_axes_feuille",
        "Lit la feuille entière du labo, hors devis. Axes bruts par réseau, sous-réseau (numéro local), matière et dimension, sans retrait des zones communes ni ajout des verticales. " +
        "Si groupesSansDimension > 0, les totaux par dimension sont incomplets. Ne jamais additionner les indices de traits parallèles aux axes. " +
        "Dimension voisine à vérifier, dont pairesReliees par un joint. Exemple en % depuis le haut gauche. Calcul interrompu si totalIndices vaut null. Vérifier l’échelle avant conversion."),
      reader("flow", "lire_verticales_feuille",
        "Lit les indices de verticales du labo selon la légende de la feuille, en % depuis le haut gauche. Une arrivée peut signaler un raccordement. " +
        "Vérifier réseau, dimension, recouvrements et hauteur. Une traversée compte pour un seul indice. Ne rien ajouter au devis. " +
        "Une altitude isolée ne donne aucune longueur. Si surImage, seuls les tracés superposés sont lus. Si totalIndices vaut null, lecture indisponible. Une liste vide ne prouve pas une quantité nulle."),
    ], { lire_axes_feuille: output, lire_verticales_feuille: flowOutput });
  });
  // Keep the native handles alive across document changes. The ref refuses calls during the transition.
  useWebMcpTools(enabled, tools);
}
