# Lecture vectorielle des plans (métré L3)

## Choix de lecture et relecture métier

Les seuils sont des valeurs de départ à réexaminer sur des plans indépendants.
Quand une seconde cote contredit la calibration, le chiffreur revoit les
propositions touchées et justifie les quantités qu’il retient. La signification
d’une teinte pâle reste à trancher avec le client. Un libellé dont la flèche
touche une teinte pâle tenue en revue ne décide pas de son réseau. C’est une
preuve de repli : il donne sa désignation à la conduite de son propre réseau
dont la bande porte la pointe de sa flèche, jamais à une conduite voisine, et
seulement là où aucun libellé n’est posé directement sur elle. Il ne coupe
jamais une conduite ; deux libellés de repli de diamètres différents seuls sur
une conduite la laissent à revoir. De même diamètre, ils donnent la matière et
le calorifuge chacun seulement s’ils l’impriment tous pareil.

Une police embarquée sans table de caractères n’est relue que si son nom, son
fichier, ses codes et ses largeurs concordent, ici comme dans « Lire les
échelles » et la recherche dans les plans.

Revoir le linéaire aux épingles, aux coudes aigus et aux tés ou croix dessinés
d’un seul contour. [Bandes en contour fermé](../../src/lib/takeoff/vectors/pipe-outlines.ts)

Revoir la continuité et le diamètre sur les tirets aux angles, aux raccords,
dans les courbes et sur les conduites parallèles. [Tirets dessinés un par un](../../src/lib/takeoff/vectors/pipe-dashes.ts)

Un diamètre suit sa conduite. Depuis les endroits où ses libellés sont posés
(une conduite libellée plusieurs fois du même diamètre part de chacun), il
gagne les tronçons raccordés les plus proches : la distance d’un tronçon est la
longueur dessinée du libellé le plus proche jusqu’à l’endroit où le diamètre y
entre, jamais la longueur d’une conduite au-delà de l’endroit où il la quitte.
Un coude ne change pas le diamètre d’une conduite : il n’éloigne donc pas un
libellé. Entre
deux libellés concurrents, le plan n’imprime pas où se trouve la réduction, et
la longueur dessinée depuis chaque libellé reste la seule mesure neutre ; à
longueur égale, la position des libellés sur la feuille départage, jamais
l’ordre du dessin. Sur une réduction dessinée, le libellé le plus proche fixe
le côté où passe son diamètre ; deux libellés d’un même diamètre aussi proches
des deux côtés n’en nomment aucun. À un té, il continue tout droit avant de tourner dans une
dérivation. Une dérivation qu’aucun libellé n’atteint en ligne droite reprend le
diamètre de la conduite qu’elle quitte : la preuve de la ligne donne cette
longueur à part et le chiffreur vérifie son diamètre sur le plan. Quand la page,
ou une vue à sa propre échelle, n’imprime qu’un diamètre pour ce réseau, son
réseau parent et ses sous-réseaux, la dérivation le garde sans doute. L’aller
et le retour comptent ensemble ; EU et EV, deux conduites distinctes, ne
comptent ensemble que si une conduite EU/EV est dessinée. [Diamètres le long des conduites](../../src/lib/takeoff/vectors/size-spread.ts)

Limites connues : une dérivation qui quitte la conduite par une courbe
dessinée en courtes cordes, ou par une culotte à moins de 30° de la conduite,
reçoit son diamètre comme une suite droite, sans doute ; à moins de 10°, la
culotte n’est même pas lue comme un té. Un té posé juste avant un coude dessiné
en courtes cordes est lu comme un coude : le diamètre de la dérivation passe
sur la conduite comme une suite.

Un sous-réseau est le texte que le plan imprime en tête de ses libellés
(« EF-Nord - cuivre DN 22 »), jamais une liste du dépôt. La tête s’arrête
avant la matière, le diamètre ou un nombre seul qui suit le code du réseau
(« EF 22 » ; « EF Lot 2 » garde son 2) ; les mots de niveau,
d’emplacement ou d’état (« RDC », « ext », « existant ») sont écartés où qu’ils
soient. Il faut au moins un mot avec une lettre hors du vocabulaire, qui ne soit
ni une matière, ni un niveau, ni un qualificatif (« sanitaire », « bouclage ») :
« EF », « EF 22 » ou « EF Fluxo » n’en donnent pas, et « EF-1 », « EF-2 » ou
« EF 1er étage » se lisent comme le réseau. Il suit la conduite comme son
libellé ; une conduite libellée sans diamètre garde le sien. Un poste qui nomme
un sous-réseau imprimé par le plan ne reçoit que ses longueurs, dites
partielles si une conduite du réseau sans sous-réseau a sa matière et son
diamètre. Un poste qui nomme un sous-réseau que le plan n’imprime pas (ou
l’écrit autrement) ne reçoit que les conduites sans sous-réseau, toujours dites
partielles. Un poste qui nomme le réseau les reçoit toutes. Les sous-codes de
légende et les fluides hors nomenclature restent au réseau ; le banc reste noté
par réseau.

## Gaines d’air

Une couleur de légende d’air ne classe que son encre exacte : une conduite
tracée dans une nuance proche reste soumise à Decisions, qui ne propose que
les réseaux de plomberie et de chauffage. Sur un calque, un code ou un mot
d’air ne compte qu’à côté d’un mot du métier (gaine, air, ventilation, CVC).
[Règles des gaines](regles-metre.md#gaines-dair-mesurées-en-preuve)

## Decisions dans le métré

Garder la définition des panneaux lors d’un changement de rendu, car le
classement est sensible à de faibles variations de cadrage. Arbitrer le
parallélisme du dessin en tenant compte du pic de mémoire avec l’extraction
et de la cible de 15 s par page pour les groupes. Pour le forfait local, laisser
la bande comme indice avant le modèle préserve les distinctions de sens.

Avant d’enregistrer de nouvelles lectures vectorielles sur la base partagée,
déployer un lecteur qui sait relire leurs champs et motifs d’arrêt. Le
sous-réseau d’une géométrie en est un : un lecteur plus ancien refuse sa ligne.
Les gaines d’air aussi : leurs codes de réseau, leurs doutes et leur motif
d’exclusion.

## Score au banc

Le devis peut inclure des chutes, des majorations et des arrondis par tronçon
que le dessin ne montre pas. Comparer les longueurs au plan permet de juger la
lecture de l’axe indépendamment de ces conventions de chiffrage.

Pour la mesure de référence, suivre à la main l’axe en plan, sans chute,
majoration ni arrondi, sans consulter les quantités du devis ni les résultats
de la lecture. Mesurer chaque clé retenue pour le plan. Les clés d’une vérité
de niveau ou de lot peuvent dépasser le périmètre d’un plan.

Pour interpréter les latences, comparer à concurrence égale et distinguer le
temps écoulé de la somme des durées des appels.

L’eau mitigée « E-M. » rattachée à l’ECS, les branches HRW pâles rattachées à
HRC et WTS/WTR hors des réseaux à métrer sont des conventions à faire valider
par le client. Corriger la vérité terrain si le client refuse la convention.
Les rapports publiés de la réserve gardent leur déclaration initiale.

## Banc de comptage par repères

Un détail dépourvu de titre ou de cadre identifiable peut être proposé lors du
comptage. Le métreur peut le retirer avec le motif « Légende ou détail ».

Pour qualifier une famille, réserver des dossiers réels indépendants et faire
vérifier intégralement les zones par un métreur, y compris les zones vides.
Vérifier toute la portée du poste pour juger son total. Pour la réserve du banc
vectoriel, fixer les empreintes des fichiers et leurs métrés au trait avant
l’exécution.

La précision et le rappel des repères demandent des positions vérifiées par une
lecture indépendante. Deux DN intervertis peuvent donner deux totaux exacts
avec des repères mal typés.

Les copies fictives du banc jugent chaque règle de comparaison d’une copie à son
modèle. Un réglage n’est retenu que s’il fait baisser les faux comptes sans
faire baisser les vrais, sur le corpus comme sur les copies.

## Plans fictifs à vérité calculée

Faire varier un seul choix de dessin par rapport au témoin pour isoler la
cause d’un écart. Pour rejuger à l’aveugle, tirer un corpus neuf avec une graine
gardée hors du dépôt. [Guide des plans fictifs](../testing/takeoff-fictional-plans.md)

## Contrôles à automatiser

- Sur les mêmes octets avec les mêmes options et versions, la lecture sans modèle restitue les mêmes groupes, échelles et mesures.
- Le contrôle d’une calibration doit conserver le contour utile d’une pièce remplie, y compris ses trous, pour déterminer si la pièce recouvre la zone contredite.
- Les erreurs de linéaire liées aux contours fermés et aux tirets doivent rester détectables par tronçon lors de la relecture.
- Le rapport du banc local doit rendre comparables les mesures en donnant le mode, la version de classification et le parallélisme effectif.
- Les rapports et les traces d’échec de Decisions au banc doivent garder la clé hors des sorties.
