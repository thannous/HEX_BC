import { z } from "zod";

import { routeContractUuidSchema as uuidSchema, type RouteContract } from "@/lib/openapi/route-contracts";
import { drawingCheckLaunchedSchema, drawingCheckPreviewSchema, drawingCheckRequestSchema, drawingCheckViewSchema } from "@/lib/takeoff/sheet-look/check-contracts";

const path = "/api/takeoff/jobs/{jobId}/drawing-checks";
const jobParameter = { name: "jobId", schema: uuidSchema, description: "Métré cible." };

/** « Contrôle du dessin » : le regard de Claude sur les tracés comptés d’une feuille, une fois mesurée. */
export const takeoffDrawingCheckContracts: RouteContract[] = [
  {
    id: "list-takeoff-job-drawing-checks",
    method: "get",
    path,
    summary: "Suivre les contrôles du dessin d’un métré",
    description: "Lecteurs de l’affaire, module Métré actif. Fermé pour l’entreprise, ou sur une installation hébergée, tout répond 404 avant toute autre lecture. Pour chaque feuille contrôlée, le dernier contrôle demandé, par n’importe quel membre : son état, ce qu’il a coûté ou pourquoi il n’a rien donné. Un coût nul (null) sur un contrôle échoué veut dire qu’il n’est pas connu. « found » dit ce que le dernier contrôle réussi (« lastCheckId ») signale encore aujourd’hui, même si un autre est en cours ou a échoué depuis : les lignes corrigées, écartées ou acceptées depuis n’y sont plus. Chaque doute donne ses lignes et la place de leurs traits dans la géométrie de la ligne. Dix doutes au plus pour tout le métré, les plus longs ; aucun pour une feuille dont plus de la moitié de la longueur est en doute (« tooMany »). « metres » est nul (null) pour ce qui semble compté plusieurs fois : la longueur retenue serait trop forte. N’écrit rien et n’envoie rien.",
    tags: ["Takeoff"],
    pathParameters: [jobParameter],
    success: [{ status: "200", description: "Les contrôles, un au plus par feuille du métré.", schema: {
      schemaName: "ApiTakeoffDrawingChecksResponse", schema: z.object({ ok: z.literal(true), data: z.array(drawingCheckViewSchema) }), io: "output",
    } }],
  },
  {
    id: "ask-takeoff-job-drawing-check",
    method: "post",
    path,
    summary: "Annoncer le prix du contrôle d’une feuille ou le demander",
    description: "Opérateur du métré de l’affaire, module Métré actif, contrôle ouvert pour l’entreprise et MergeOne installé sur l’ordinateur du membre (sinon 404). « preview » relit sur cette machine les tracés d’une feuille d’un métré terminé et pas encore envoyé au devis, et annonce le prix attendu et le plafond ; rien n’est écrit ni envoyé. « launch » demande ce contrôle pour la clé et le plafond annoncés, et refuse si l’un d’eux a changé, ou si un autre contrôle a réussi depuis (« lastCheckId » répète ce que l’annonce disait : le dernier contrôle réussi, nul (null) sans aucun) ; il se paie avec la clé API Claude du membre, part une seule fois et continue après la réponse. La même clé d’intention rend le même contrôle sans en demander un second. Juste avant l’envoi, l’ouverture du contrôle, la personne qui paie, la version du plan, les contours, les zones masquées, le plafond et l’état du métré sont vérifiés de nouveau. Un contrôle ne change jamais une quantité : le membre décide.",
    tags: ["Takeoff"],
    pathParameters: [jobParameter],
    body: { schema: drawingCheckRequestSchema, description: "La feuille lue par ce métré (« vectorPageId »), et pour la demander la clé et le plafond annoncés, en centimes d’euro, et le dernier contrôle réussi que l’annonce disait." },
    success: [
      { status: "200", description: "Le prix du contrôle de la feuille.", schema: {
        schemaName: "ApiTakeoffDrawingCheckPreviewResponse", schema: z.object({ ok: z.literal(true), data: drawingCheckPreviewSchema }), io: "output",
      } },
      { status: "202", description: "Le contrôle demandé : son identifiant seul, son état se lit dans la liste.", schema: {
        schemaName: "ApiTakeoffDrawingCheckLaunchResponse", schema: z.object({ ok: z.literal(true), data: drawingCheckLaunchedSchema }), io: "output",
      } },
    ],
    extraErrors: [
      { status: "404", description: "Contrôle fermé (TAKEOFF_LOOKS_DISABLED) ou MergeOne hébergé, métré introuvable, ou plan qui n’est plus dans l’affaire ou dont MergeOne ne sait plus quelle version ce métré a lue (TAKEOFF_LOOKS_PLAN_UNKNOWN)." },
      { status: "409", description: "MergeOne ouvert ailleurs que sur l’ordinateur du membre, clé ou prix changé depuis l’annonce, plan remplacé depuis la mesure, demande déjà en cours pour cette feuille, autre contrôle réussi depuis l’annonce, ou même intention avec une autre feuille ou un autre plafond : rien n’est envoyé." },
      { status: "422", description: "Feuille d’un autre métré, métré en cours ou déjà envoyé au devis, rien à contrôler sur cette feuille, feuille non lue en entier par le métré, zones masquées dans l’affaire, plafond au-delà du maximum de l’entreprise, ou clé Claude absente." },
    ],
  },
];
