import { z } from "zod";

import { routeContractUuidSchema as uuidSchema, type RouteContract } from "@/lib/openapi/route-contracts";
import { sheetCardPreviewSchema, sheetLookRequestSchema, sheetLookViewSchema } from "@/lib/takeoff/sheet-look/contracts";

const path = "/api/affaires/{projectId}/takeoff/sheet-looks";
const projectParameter = { name: "projectId", schema: uuidSchema, description: "Affaire cible." };

/** « Fiche de l’IA » : le regard de Claude sur une feuille entière, avant son métré. */
export const takeoffSheetLookContracts: RouteContract[] = [
  {
    id: "list-affaire-takeoff-sheet-looks",
    method: "get",
    path,
    summary: "Suivre les fiches demandées sur les feuilles d’une affaire",
    description: "Lecteurs de l’affaire, module Métré actif. Fermé pour l’entreprise, ou sur une installation hébergée, tout répond 404 avant toute autre lecture. Pour chaque feuille, la dernière fiche demandée, par n’importe quel membre : son état, combien de traits ont reçu un réseau, combien semblent existants ou hors lot, ce qu’elle a coûté, ou pourquoi elle n’a rien donné. Un coût nul (null) sur une fiche échouée veut dire qu’il n’est pas connu. N’écrit rien et n’envoie rien.",
    tags: ["Takeoff"],
    pathParameters: [projectParameter],
    success: [{ status: "200", description: "Les fiches, la plus récente d’abord.", schema: {
      schemaName: "ApiTakeoffSheetLooksResponse", schema: z.object({ ok: z.literal(true), data: z.array(sheetLookViewSchema) }), io: "output",
    } }],
  },
  {
    id: "ask-affaire-takeoff-sheet-look",
    method: "post",
    path,
    summary: "Annoncer le prix d’une fiche ou la demander",
    description: "Opérateur du métré de l’affaire, module Métré actif, fiche ouverte pour l’entreprise et MergeOne installé sur l’ordinateur du membre (sinon 404). « preview » lit une à trois feuilles sur cette machine et annonce, pour chacune, le nombre de traits demandés, le prix attendu et le plafond, ou pourquoi elle n’a pas de fiche ; rien n’est écrit ni envoyé. « launch » demande la fiche d’une feuille pour la clé et le plafond annoncés, et refuse si l’un d’eux a changé, ou si une autre fiche a réussi depuis (« lastCardId » répète ce que l’annonce disait : la dernière fiche réussie, nul (null) sans aucune) ; elle se paie avec la clé API Claude du membre, part une seule fois et continue après la réponse. La même clé d’intention rend la même fiche sans en demander une seconde. Juste avant l’envoi, l’ouverture de la fiche, la personne qui paie, la version du plan, les contours, les zones masquées et le plafond sont vérifiés de nouveau.",
    tags: ["Takeoff"],
    pathParameters: [projectParameter],
    body: { schema: sheetLookRequestSchema, description: "Les feuilles à annoncer, ou la feuille demandée avec la clé et le plafond annoncés, en centimes d’euro, et la dernière fiche réussie que l’annonce disait." },
    success: [
      { status: "200", description: "Le prix de chaque feuille, ou pourquoi elle n’a pas de fiche.", schema: {
        schemaName: "ApiTakeoffSheetCardPreviewResponse", schema: z.object({ ok: z.literal(true), data: sheetCardPreviewSchema }), io: "output",
      } },
      { status: "202", description: "La fiche demandée.", schema: {
        schemaName: "ApiTakeoffSheetCardLaunchResponse", schema: z.object({ ok: z.literal(true), data: sheetLookViewSchema }), io: "output",
      } },
    ],
    extraErrors: [
      { status: "409", description: "MergeOne ouvert ailleurs que sur l’ordinateur du membre, clé ou prix changé depuis l’annonce, plan remplacé, fiche de cette feuille déjà en cours ou réussie depuis l’annonce, ou même intention avec une autre feuille ou un autre plafond : rien n’est envoyé." },
      { status: "422", description: "Rien à demander sur cette feuille, feuille scannée ou non lue en entier par le métré, zones masquées dans l’affaire, plafond au-delà du maximum de l’entreprise, ou clé Claude absente." },
    ],
  },
];
