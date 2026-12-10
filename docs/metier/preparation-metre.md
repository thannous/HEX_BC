# Préparation enregistrée du métré

## Activation

Après le déploiement de la page d’affaire qui montre l’état du métré, le
propriétaire fixe les dates du démarrage automatique et des avis de fin d’analyse.
Activer l’analyse par plan après ces deux dates et la mise à jour du Mac
autorisé. Mesurer la réservation de départ d’un appel avant cette bascule.
Appliquer les conditions d’autorisation du dépôt pour la migration et le
déploiement. [Consignes du dépôt](../../AGENTS.md)

## Cadrage avant le lancement

Depuis **Dossier → Confirmer le brief** ou **Métrés → Paramètres du métré**,
la page suit les étapes **Mes documents**, **Ce que je veux mesurer**,
**Postes à mesurer**, **Points à préciser** puis **Vérifier et lancer**.
L’étape **Postes à mesurer** n’apparaît que si le lancement lit une liste de
postes. Sans liste retenue, le métré ne démarre pas. La liste vient de la DPGF
exploitable, d’une proposition des plans validée (un appel à l’IA
choisie dans Mon profil) ou d’un gabarit (sans IA).

**Vérifier et lancer** récapitule ce que le métré lit et comment. Chaque ligne
mène à son réglage par **Modifier**. Une seule case, **Je confirme ce
récapitulatif**, donne les cinq confirmations que le serveur exige : documents
et pages, objectifs, périmètre, conventions de mesure, destination et revue.
Toute modification décoche la case. Le serveur vérifie la préparation avant le
lancement. Le pointage de l’échelle ouvre le plan en plein écran. Une cote
concordante peut retenir l’échelle de sa feuille.
**Confirmer le brief sans lancer** n’analyse rien.

Un lien peut ouvrir la page sur une étape : `metreEtape=plans`, `quantities`,
`postes`, `questions` ou `launch`.

Si un métré déjà lancé attend, la dernière étape indique **Déjà lancé**. Elle
explique aussi pourquoi le métré attend, par exemple la liste des postes à
choisir. Les options restent enregistrées pour ce métré.

## Lire ou relire un plan

Dans **Métrés**, chaque ligne correspond à un plan du jeu retenu. Les niveaux vont du plus bas au plus haut, puis les zones se suivent. Un plan ajouté apparaît avec **Jamais analysé**. Confirmez son périmètre dans **Paramètres du métré** pour pouvoir lancer sa première lecture.

**Analyser ce plan** et **Relancer ce plan** ouvrent les réglages de la demande. Choisissez ce qu’il faut mesurer, les postes et les pages à lire. Vous pouvez choisir d’autres pages du même PDF ou vider le champ pour toutes les lire. La **Consigne du chiffreur** peut préciser un détail en 2 000 caractères au maximum. Les règles de mesure de MergeOne restent prioritaires. Vérifiez le moyen de paiement et le plafond avant de confirmer.

À la prochaine relance, le dialogue reprend les choix de ce plan. Si un collègue confirme de nouveaux réglages pendant que le dialogue est ouvert, rouvrez-le pour les vérifier. Si le reçu se perd, confirmez de nouveau pour retrouver la demande déjà enregistrée. **Repartir des réglages de l’affaire** rétablit les valeurs de la préparation. **Tout relire** demande une confirmation distincte et applique les choix aux plans affichés. Modifier la préparation ou ajouter un plan ne déclenche aucune de ces relectures.

## Inconnues et états

**Points à préciser** liste ce que les plans ne disent pas. Chaque point
reçoit une réponse retenue et le nom de qui la décide. Il est ensuite retenu,
gardé en réserve ou mis hors périmètre. La lecture des plans reçoit chaque
réponse. L’envoi au devis rappelle chaque réserve. Une réserve engage un
responsable sur le périmètre. La revue des résultats
reste nécessaire : le périmètre écrit guide l’analyse sans établir que
chaque quantité en relève.

Une suggestion tirée d’un nom de fichier reste une indication à examiner sur
le plan pour établir la présence de l’ouvrage.

## Tri des pages

Le tri retient les pages utiles : vérifier sa sélection avant de l’accepter, la
compléter à la main si besoin, par pages ou plages (« 1-3, 5 »). Une saisie
sans pages valides n’est pas retenue ; elle bloque le lancement et la sortie de
la préparation jusqu’à sa correction. Après avoir enregistré des préparations
avec le tri, maintenir des versions compatibles de l’application et de son
worker pour relire les brouillons et leurs instantanés.

[Plans CAO et indices](plans-cao-et-indices.md)

## Bâtiment et niveau d’un plan

Le bâtiment suggéré par le brief ou le périmètre reste une aide à la saisie.
La localisation corrigée reste une donnée descriptive du plan.

## Niveaux du bâtiment

La section « Niveaux du bâtiment » du cadrage établit, par bâtiment, la pile des
niveaux et leur altitude. Elle ne change pas ce que le lancement du métré attend.

- **Lecture.** Une altitude n’est lue que sur une ligne qui porte le niveau, la
  valeur et sa qualité d’altitude (fini, brut, un référentiel, « altitude » ou
  « cote »), comme « Niveau fini NGF R+1 : 34,35 ». Le reste se saisit.
- **Preuve.** Une altitude « lue » est une altitude que le serveur a lui-même
  relevée sur une feuille, depuis moins de deux heures quand elle est
  enregistrée. Corrigée, renommée ou changée de bâtiment, elle devient une
  valeur saisie. Une ligne lue ne justifie qu’un seul niveau.
- **Conflit.** Deux altitudes différentes pour un même niveau restent à
  arbitrer par le membre dès que leurs natures et leurs référentiels peuvent
  être les mêmes.
- **Limites.** La lecture propose un seul bâtiment, sans nom, et ne complète pas
  un niveau présent dans plusieurs bâtiments. Une altitude sans décimale n’est
  pas lue. La hauteur entre deux niveaux est affichée, jamais enregistrée, et
  seulement dans un même référentiel.

## Reprise après duplication

Examiner un brouillon supplémentaire laissé sans analyse après une
interruption ou des lancements simultanés. Le garder protège une éventuelle
édition concurrente.

## CCTP sans texte

Un CCTP numérisé, protégé, sans prescription ou lu hors délai ne bloque pas la
confirmation : le lecteur de plans n’en reçoit rien, ni son nom. Après tout
lancement, automatique ou confirmé par un membre, la zone Métré le nomme avec
sa raison et compte, pour les autres CCTP, les passages chiffrés non transmis et
les pages non lues en entier, sans en montrer le texte.

## Qualification

Un appel simulé ne qualifie pas un appel réel au forfait ou à Decisions.

## Contrôles à automatiser

- Un lien vers un jeu de plans ou une version présélectionne ce choix à l’ouverture, puis un choix manuel reste sélectionné tant qu’il est proposé.
- De la confirmation au premier appel, le mandat engage le payeur, la connexion, les réglages et le plafond affichés lors de la confirmation, sans repli vers une autre source de paiement.
- Le suivi public et le répartiteur appliquent la même règle à l’état de chaque plan.
- En cas de changement de session, la zone du métré et le centre d’activité écartent toute réponse en vol de l’ancienne session.
- Une mise à jour en arrière-plan du centre d’activité garde le focus, la sélection et la saisie en cours.
- Les adaptateurs de lecture de plans reçoivent uniquement le plan et ses références admises, en excluant la DPGF et ses extraits.
- Les voies manuelle et automatique appliquent les mêmes limites aux plans et aux pièces, la première bloquant sur une référence illisible et la seconde la signalant puis l’écartant.
- Un échec ou une reprise après duplication préserve les brouillons, les analyses et les éditions concurrentes.
