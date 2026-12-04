# Lecture vectorielle des plans (métré L3)

## Choix de lecture et relecture métier

Les seuils sont des valeurs de départ à réexaminer sur des plans indépendants.
Quand une seconde cote contredit la calibration, le chiffreur revoit les
propositions touchées et justifie les quantités qu’il retient. La signification
d’une teinte pâle reste à trancher avec le client.

Revoir le linéaire aux épingles, aux coudes aigus et aux tés ou croix dessinés
d’un seul contour. [Bandes en contour fermé](../../src/lib/takeoff/vectors/pipe-outlines.ts)

Revoir la continuité et le diamètre sur les tirets aux angles, aux raccords,
dans les courbes et sur les conduites parallèles. [Tirets dessinés un par un](../../src/lib/takeoff/vectors/pipe-dashes.ts)

## Decisions dans le métré

Garder la définition des panneaux lors d’un changement de rendu, car le
classement est sensible à de faibles variations de cadrage. Arbitrer le
parallélisme du dessin en tenant compte du pic de mémoire avec l’extraction
et de la cible de 15 s par page pour les groupes. Pour le forfait local, laisser
la bande comme indice avant le modèle préserve les distinctions de sens.

Avant d’enregistrer de nouvelles lectures vectorielles sur la base partagée,
déployer un lecteur qui sait relire leurs champs et motifs d’arrêt.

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
