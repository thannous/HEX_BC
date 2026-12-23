import { z } from "zod";

import { objectBookPicturesSchema, objectBookSchema, objectReadingCommandSchema, objectReadingPreviewSchema, objectReadingRequestSchema, objectReadingSheetSchema, objectReadingStatusSchema } from "@/lib/takeoff/object-reading/contracts";
import { routeContractUuidSchema as uuidSchema, type RouteContract } from "@/lib/openapi/route-contracts";

/** « Compter les objets » : the book of an affaire, then the reading of a sheet. */
export const takeoffObjectContracts: RouteContract[] = [
  {
    id: "get-affaire-takeoff-object-book",
    method: "get",
    path: "/api/affaires/{projectId}/takeoff/object-book",
    summary: "Lire le carnet des objets à compter d’une affaire",
    description: "Lecteurs de l’affaire, module Métré actif. Les sortes d’objets à compter (libellé, consigne, poste rattaché ou aucun, exemples encadrés sur les plans) et les zones des plans qui ne sont jamais envoyées. Révision 0 : l’affaire n’a pas encore de carnet, les sortes usuelles sont proposées, rattachées à leur poste quand un seul les nomme. Le comptage des objets fermé pour l’entreprise répond 404 avant toute autre lecture. N’écrit rien.",
    tags: ["Takeoff"],
    pathParameters: [{ name: "projectId", schema: uuidSchema, description: "Affaire cible." }],
    success: [{ status: "200", description: "Le carnet et sa révision.", schema: {
      schemaName: "ApiTakeoffObjectBookResponse", schema: z.object({ ok: z.literal(true), data: objectBookSchema }), io: "output",
    } }],
  },
  {
    id: "save-affaire-takeoff-object-book",
    method: "put",
    path: "/api/affaires/{projectId}/takeoff/object-book",
    summary: "Enregistrer le carnet des objets à compter",
    description: "Opérateur du métré de l’affaire, module Métré actif, comptage des objets ouvert (sinon 404). Remplace le carnet entier au-dessus de la révision vue : un exemple est un cadre sur la copie d’un plan, aucune image n’est stockée. Une lecture déjà lancée garde le carnet qu’elle a scellé ; seules les zones masquées depuis s’y ajoutent, pour les images qu’il lui reste à dessiner. Quand une sorte change de poste ou en reçoit un, ce que la dernière lecture complète de chaque feuille, et celles arrêtées depuis, ont trouvé pour elle est proposé sur ce poste, gratuitement ; ce qui était encore à vérifier sur l’ancien le quitte. Si cela échoue, le carnet reste enregistré et la lecture dit ce qui reste à proposer.",
    tags: ["Takeoff"],
    pathParameters: [{ name: "projectId", schema: uuidSchema, description: "Affaire cible." }],
    body: { schema: objectBookSchema, description: "Révision vue, sortes d’objets dans l’ordre, zones à ne pas envoyer." },
    success: [{ status: "200", description: "Le carnet enregistré, sous sa nouvelle révision.", schema: {
      schemaName: "ApiTakeoffObjectBookSaveResponse", schema: z.object({ ok: z.literal(true), data: objectBookSchema }), io: "output",
    } }],
    extraErrors: [
      { status: "409", description: "Carnet modifié ailleurs depuis la révision vue : rien n’est écrit." },
      { status: "422", description: "Une sorte nomme un poste qui n’est pas de cette affaire : rien n’est écrit." },
    ],
  },
  {
    id: "get-affaire-takeoff-object-book-pictures",
    method: "get",
    path: "/api/affaires/{projectId}/takeoff/object-book/pictures",
    summary: "Voir les exemples encadrés du carnet des objets",
    description: "Lecteurs de l’affaire, module Métré actif, comptage des objets ouvert (sinon 404). Chaque exemple du carnet enregistré, découpé dans son plan à son cadre, zones masquées en blanc. À part du carnet : le dessin prend quelques secondes. N’écrit rien et n’envoie rien.",
    tags: ["Takeoff"],
    pathParameters: [{ name: "projectId", schema: uuidSchema, description: "Affaire cible." }],
    success: [{ status: "200", description: "Une image PNG en base64 par cadre (empreinte du plan, page et cadre) ; null quand l’exemple est à encadrer de nouveau.", schema: {
      schemaName: "ApiTakeoffObjectBookPicturesResponse", schema: z.object({ ok: z.literal(true), data: objectBookPicturesSchema }), io: "output",
    } }],
  },
  {
    id: "find-affaire-takeoff-object-reading",
    method: "get",
    path: "/api/affaires/{projectId}/takeoff/object-readings",
    summary: "Retrouver la lecture des objets d’une feuille",
    description: "Lecteurs de l’affaire, module Métré actif, comptage des objets ouvert (sinon 404). La lecture en cours de cette feuille, sinon la dernière terminée ou arrêtée, qui que ce soit qui l’ait lancée et quelle que soit la copie du plan ouverte ; null quand la feuille n’a jamais été lue. N’écrit rien.",
    tags: ["Takeoff"],
    pathParameters: [{ name: "projectId", schema: uuidSchema, description: "Affaire cible." }],
    queryParameters: [
      { name: "sha256", schema: objectReadingSheetSchema.shape.sha256, description: "Empreinte du fichier du plan.", required: true },
      { name: "page", schema: objectReadingSheetSchema.shape.page, description: "Page du plan.", required: true },
    ],
    success: [{ status: "200", description: "La lecture telle qu’elle est, ou null.", schema: {
      schemaName: "ApiTakeoffObjectReadingFoundResponse", schema: z.object({ ok: z.literal(true), data: objectReadingStatusSchema.nullable() }), io: "output",
    } }],
  },
  {
    id: "ask-affaire-takeoff-object-reading",
    method: "post",
    path: "/api/affaires/{projectId}/takeoff/object-readings",
    summary: "Annoncer ou lancer la lecture des objets d’une feuille",
    description: "Opérateur du métré de l’affaire, module Métré actif, comptage des objets ouvert (sinon 404). « preview » découpe la feuille en zones et annonce ce qui serait envoyé, le prix attendu et le plafond proposé, sans rien écrire ni envoyer ; avec « readingId », il annonce le prix de cette lecture déjà lancée, avec le carnet et les zones qu’elle a scellés, à la personne qui l’a lancée. « launch » reprend ce que la personne a vu (révision du carnet, prix attendu, clé, plafond) et refuse si l’un d’eux a changé ; la lecture se paie avec la clé API OpenAI personnelle du membre et continue après la réponse. Tous deux demandent MergeOne ouvert sur l’ordinateur du membre. La même clé d’intention avec le même plafond rend la même lecture sans en lancer une seconde, même si le carnet, la clé ou le plan a changé depuis. Aucune image ne part avant que l’ouverture du comptage, la personne qui paie et le reste du plafond aient été vérifiés, zone par zone.",
    tags: ["Takeoff"],
    pathParameters: [{ name: "projectId", schema: uuidSchema, description: "Affaire cible." }],
    body: { schema: objectReadingRequestSchema, description: "La feuille à annoncer, ou l’annonce confirmée avec son plafond en centimes d’euro." },
    success: [
      { status: "200", description: "Les zones, le prix attendu et le plafond proposé.", schema: {
        schemaName: "ApiTakeoffObjectReadingPreviewResponse", schema: z.object({ ok: z.literal(true), data: objectReadingPreviewSchema }), io: "output",
      } },
      { status: "202", description: "La lecture lancée.", schema: {
        schemaName: "ApiTakeoffObjectReadingLaunchResponse", schema: z.object({ ok: z.literal(true), data: objectReadingStatusSchema }), io: "output",
      } },
    ],
    extraErrors: [
      { status: "409", description: "MergeOne ouvert ailleurs que sur l’ordinateur du membre, carnet, prix, clé ou plan changé depuis l’annonce, plan jamais ouvert dans le métré, même intention avec un autre plafond, ou lecture de cette feuille déjà en cours : rien n’est envoyé." },
      { status: "422", description: "Aucune sorte à compter, échelle inconnue, trop de zones, rien à lire, image du plan ou de la page d’un exemple impossible à dessiner, clé API absente ou plafond au-delà du maximum de l’entreprise." },
    ],
  },
  {
    id: "get-affaire-takeoff-object-reading",
    method: "get",
    path: "/api/affaires/{projectId}/takeoff/object-readings/{readingId}",
    summary: "Suivre la lecture des objets d’une feuille",
    description: "Lecteurs de l’affaire, module Métré actif, comptage des objets ouvert (sinon 404). Les zones et leur état, les objets trouvés et rapprochés d’une zone à l’autre, ce que la lecture a coûté et ce qu’elle peut encore coûter ; pour chaque sorte, ses objets, ses questions, le poste du carnet où ils sont proposés, combien ne le sont pas encore et pourquoi. « interrupted » : plus rien ne lit une lecture qui n’est pas finie. Avec « banc », le fichier brut des réponses que takeoff:bench:objects sait noter, à la place de l’état. N’écrit rien.",
    tags: ["Takeoff"],
    pathParameters: [
      { name: "projectId", schema: uuidSchema, description: "Affaire cible." },
      { name: "readingId", schema: uuidSchema, description: "Lecture suivie." },
    ],
    queryParameters: [{ name: "banc", schema: z.string(), description: "Nom de la référence du banc à laquelle comparer la lecture." }],
    success: [{ status: "200", description: "La lecture telle qu’elle est.", schema: {
      schemaName: "ApiTakeoffObjectReadingResponse", schema: z.object({ ok: z.literal(true), data: objectReadingStatusSchema }), io: "output",
    } }],
  },
  {
    id: "command-affaire-takeoff-object-reading",
    method: "post",
    path: "/api/affaires/{projectId}/takeoff/object-readings/{readingId}",
    summary: "Arrêter, reprendre une lecture, relire des zones ou proposer ses objets",
    description: "Opérateur du métré de l’affaire, module Métré actif, comptage des objets ouvert (sinon 404). « stop » n’envoie plus rien ; les zones déjà parties arrivent et sont gardées. « resume » n’envoie que les zones qui attendent, « reread » n’envoie que les zones non lues qui sont nommées, deux fois au plus chacune, et laisse les autres en attente : tous deux demandent la personne qui a lancé la lecture, sur son ordinateur, et au besoin un nouveau plafond, qui couvre aussi ce que la lecture a déjà coûté. Une zone lue n’est jamais renvoyée. « publish » propose sur leurs postes les objets qu’ils n’ont pas encore, à vérifier, gratuitement et sans rien compter ; il ne demande ni cette personne ni son ordinateur, et répété n’ajoute rien. Un poste déjà décidé ou vérifié est laissé tel quel, sauf pour les sortes nommées dans « again ».",
    tags: ["Takeoff"],
    pathParameters: [
      { name: "projectId", schema: uuidSchema, description: "Affaire cible." },
      { name: "readingId", schema: uuidSchema, description: "Lecture visée." },
    ],
    body: { schema: objectReadingCommandSchema, description: "Le geste ; les zones à relire et le nouveau plafond confirmé ou aucun ; ou les sortes à proposer quand même." },
    success: [{ status: "202", description: "La lecture après le geste.", schema: {
      schemaName: "ApiTakeoffObjectReadingCommandResponse", schema: z.object({ ok: z.literal(true), data: objectReadingStatusSchema }), io: "output",
    } }],
    extraErrors: [
      { status: "409", description: "MergeOne ouvert ailleurs que sur l’ordinateur du membre, lecture déjà en cours, dernières zones encore attendues, plan remplacé, zone déjà lue deux fois, lecteur changé depuis ou repères modifiés au même moment : rien n’est envoyé ni proposé." },
      { status: "422", description: "Zone inconnue, exemple qui ne peut plus être dessiné ou plafond au-delà du maximum de l’entreprise." },
    ],
  },
];
