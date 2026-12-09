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
lancement. Le pointage de l’échelle ouvre le plan en plein écran.
**Confirmer le brief sans lancer** n’analyse rien.

Un lien peut ouvrir la page sur une étape : `metreEtape=plans`, `quantities`,
`postes`, `questions` ou `launch`.

Si un métré déjà lancé attend, la dernière étape indique **Déjà lancé**. Elle
explique aussi pourquoi le métré attend, par exemple la liste des postes à
choisir. Les options restent enregistrées pour ce métré.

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

Le tri retient les pages utiles. Vérifier
la sélection proposée avant de l’accepter, et compléter les pages à la main si
nécessaire. Après avoir enregistré des préparations avec le tri, maintenir des
versions compatibles de l’application et de son worker pour relire les
brouillons et leurs instantanés.

[Plans CAO et indices](plans-cao-et-indices.md)

## Bâtiment et niveau d’un plan

Le bâtiment suggéré par le brief ou le périmètre reste une aide à la saisie.
La localisation corrigée reste une donnée descriptive du plan.

## Niveaux du bâtiment

La section « Niveaux du bâtiment », à l’étape « Quantités à relever », établit
pour chaque bâtiment de l’affaire la pile ordonnée de ses niveaux, du plus haut
au plus bas, avec l’altitude de chacun. Elle ne change pas ce que le lancement
du métré attend.

- **Ce qui est lu.** « Lire les niveaux du dossier » lit, côté serveur, les
  feuilles retenues des plans et les pages triées « coupe ». Une altitude n’est
  lue que sur une ligne qui porte à la fois le niveau et la valeur, par exemple
  « Niveau fini NGF R+1 : 34,35 » ou « SS2-bis - NIVEAU FINI 24,85 m » : la
  nature (fini ou brut), le référentiel (NGF, IGN69…) et l’altitude en mètres.
  La ligne doit dire qu’il s’agit d’une altitude (fini, brut, un référentiel,
  « altitude » ou « cote ») : « Niveau R+2 12,50 » seul reste à saisir. Une
  surface, une hauteur, une épaisseur, un indice, une échelle, un nombre en m²,
  m³, ml, mm, cm ou % ne sont jamais lus. Un signe ne compte que collé aux
  chiffres : « RDC - 31,20 » vaut 31,20. La toiture se range au-dessus de tous
  les niveaux ; « SS2-bis » reste écrit tel quel ; « R+0 » est le rez-de-chaussée,
  sans être renommé. Les feuilles illisibles, et les lignes au-delà du plafond
  de lecture, sont listées.
- **Plusieurs feuilles.** Un même niveau lu avec la même altitude sur plusieurs
  feuilles (zones) donne une seule ligne et garde chaque feuille. Deux altitudes
  différentes pour un même niveau restent en conflit tant que le membre n’en a
  pas choisi une, dès que leurs natures et leurs référentiels peuvent être les
  mêmes (identiques, ou l’un absent). Un niveau lu seulement sur la feuille d’un
  autre niveau est signalé, sans plan rattaché.
- **Bâtiments.** Une lecture n’est rattachée à aucun bâtiment : elle propose les
  niveaux d’un bâtiment unique. Quand plusieurs bâtiments ont le même niveau,
  une nouvelle lecture ne le complète dans aucun d’eux et le signale ; renommer
  un niveau lu ou changer son bâtiment fait de son altitude une valeur saisie.
  Une même ligne lue ne justifie qu’un seul niveau.
- **Ce que le membre valide.** Il corrige une altitude (elle devient une valeur
  saisie, avec le plan d’où elle vient s’il le précise), ajoute, réordonne ou
  retire des niveaux, et ajoute d’un geste un étage courant (R+2 à R+6 sur la
  feuille de R+7, par exemple), dont l’altitude reste à préciser. Une nouvelle
  lecture garde l’ordre validé et ne place que les niveaux qu’elle ajoute. Une
  altitude nouvellement lue n’est enregistrée comme lecture que si le serveur
  l’a lui-même proposée depuis moins de deux heures ; passé ce délai, l’écran
  propose de relire les plans ou de garder ces altitudes comme valeurs saisies
  (les plans que la pile enregistrée ne liait pas sont alors retirés). Une
  altitude lue déjà enregistrée se réenregistre sans nouvelle lecture.
- **Hauteur entre niveaux.** Affichée entre deux lignes voisines, jamais
  enregistrée. Elle n’est calculée que dans un même référentiel. Quand l’une est
  finie et l’autre brute, la hauteur porte la note « natures différentes » ;
  quand une nature est inconnue, « nature à préciser » ; sans altitude, aucune.
- **Enregistrement.** « Enregistrer les niveaux » remplace la pile entière.
  Si la pile a changé entre-temps (autre onglet, autre membre), les
  modifications restent affichées ; « Abandonner mes modifications et
  recharger » les remplace par la version enregistrée. Rouverte, la section
  montre la pile enregistrée sans relire les plans.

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
