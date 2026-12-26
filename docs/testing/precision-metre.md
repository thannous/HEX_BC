# Précision du métré : ce qui a été essayé

À lire avant d’améliorer la lecture des plans : résultats des essais des 22 au
25 décembre 2026, voies écartées et pièges de mesure.

L’objectif est de 95 % sur les longueurs et sur les objets comptés.
**Aucun des deux n’est atteint.** Sur des plans jamais vus, la lecture seule
met 41 % des mètres dans le bon réseau : voir
[la note](#note-sur-des-plans-jamais-vus). Sauf mention contraire, les autres
taux viennent d’un seul bâtiment, qui a aussi servi à régler le lecteur de
tuyaux. Ce sont des meilleurs cas, pas ce qu’un nouveau plan donnera.

Les chemins partent de `src/lib/takeoff/`.

## Par où commencer

1. Faire confirmer au métreur les règles retenues par défaut : mesurer jusqu’à
   l’axe de la colonne, compter les petites vannes avec leur mitigeur.
2. Obtenir des plans français neufs, avec un métré fait à la main. Figer les
   règles avant de les ouvrir : tous les lots actuels ont déjà servi.
3. Essayer pour de vrai les [deux étapes de Claude](#deux-étapes-lues-par-claude),
   construites et éteintes. Cet essai est payant et envoie des plans : demander
   d’abord l’accord du propriétaire. Une règle de plus rapporte peu sur les
   autres bureaux.
4. Prendre ensuite la [liste « À faire »](#à-faire-dans-lordre), pas les
   « Écarté ».

Mettre un modèle de vision en production demande l’accord du propriétaire :
fournisseur, plans envoyés, dépense. Dans les fichiers privés du projet,
`metre-comptage-vision` garde les scripts d’essai et le correcteur des objets,
`metre-precision-95/juge-autres-bureaux` celui des longueurs sur les plans
d’autres bureaux. Le banc ci-dessous ne juge que le premier bâtiment.

## Juger un changement

```sh
npm run -s takeoff:bench:tubes -- \
  --dataset <dossier privé> --out <dossier privé> --compare <ancien rapport>
```

Le dossier contient `raw/<id>.pdf` et `truth/tubes/<id>.json`. Lire « bon
réseau et DN », « juste parmi le lu » et « lus loin m ». Plans,
références et rapports restent hors du dépôt. Les plans de réserve ne servent
ni à regarder, ni à régler.

Pour les objets lus sur image : `npm run -s takeoff:bench:objects`, même
dossier, références dans `truth/objects/`. `--prepare <dossier>` écrit images,
demandes et coût prévu, sans rien envoyer. `--answers <fichier>` note les
réponses par position, `--compare` donne l’écart avec un ancien rapport.
`--fake` contrôle le banc sur une feuille fictive. Une lecture faite dans
MergeOne se note aussi : son adresse, suivie de `?banc=<id>`, rend le fichier
attendu par `--answers`.

- **Compter les mètres en place** : bon réseau, bon diamètre, bon endroit.
  Le nombre de lignes à 10 % près trompe : allonger tout de 5 %, sans rien
  lire de plus, le fait monter autant que de vraies corrections. Donner aussi
  le total du bâtiment.
- **Dire quelle référence.** Face à la maquette 3D complète, raccords compris
  et à 3 points près, 89,5 % des mètres horizontaux sont justes. Le banc annonce
  92 % : il oublie les raccords et accepte 6 à 12 points d’écart. Il ne note ni
  les verticales ni le sprinkler, et confond EU, EV et EUV, ainsi que ECS et
  RECS.
- **Compter aussi ce qui est lu en trop**, là où la référence n’a rien.
- **Ne pas corriger la référence d’après les erreurs d’un lecteur.** Elle
  l’avantage alors. Faire contrôler des endroits tirés au sort, sans montrer
  les réponses.
- **Pour les objets, comparer les positions.** Un total juste peut désigner
  de mauvais objets. Publier les trouvés, les faux et les questions qui
  restent.
- **Un bâtiment ne compte que pour un.** Pour promettre « 95 % quand le
  lecteur est sûr », il faudrait 59 plans indépendants sans un seul échec.

## Longueurs

Un tuyau dessiné à l’échelle est fait de deux bords parallèles. Leur écart
est le vrai diamètre extérieur, ce qui prouve l’échelle et le diamètre sans IA
(`vectors/tubes/`).

| Voie | Résultat | Avis |
| --- | --- | --- |
| Apprendre REC, EUR et ses variantes (`vectors/vocabulary.ts`) | +3,5 points de mètres justes | Fait |
| Prolonger un tuyau jusqu’à l’axe de la colonne (`TO_THE_AXIS`) | +1 point | Fait, à confirmer par le métreur |
| Colonnes verticales, par les ronds étiquetés en haut et en bas (`vectors/tubes/risers.ts`) | 87 % des mètres proposés d’office sont réels, mais cela couvre 16 % des verticales : 81 % des ronds lus n’ont qu’une étiquette et restent sans hauteur. 69 % des niveaux sont à 10 % près avec les altitudes, 52 % avec 3,50 m par défaut | Fait, le métreur confirme |
| Mesurer par les traits, nommer par un modèle de vision | 92 % des mètres, contre 84 % pour le lecteur seul et 89 % pour l’image seule. 16 morceaux d’un seul bureau d’études, clé des couleurs fournie | Construit et éteint : [la fiche](#deux-étapes-lues-par-claude) |
| Décider tous les réseaux et diamètres par un calcul global | +0,4 point, impossible à distinguer de zéro | Écarté |
| Lire les teintes et les fluides absents de la légende | Prend l’intérieur d’un clapet pour un tuyau | Écarté |

- Les deux premières lignes ont porté les mètres justes de 85 à 89,5 % face à
  la maquette, et de 90 à 92 % au banc. Les mètres faux augmentent aussi. Sur quatre plans
  publics, le gain est presque nul.
- Les verticales font près de 30 % des mètres. Plus de la moitié sont des
  morceaux de moins de 2 m : ils demandent une règle de hauteur, pas un
  chaînage d’étages. Ne pas brancher tels quels les ronds de
  `vectors/tubes/rings.ts` sur `reperage/chain-passages.ts` : essayé, cela
  ajoute 58 à 93 % de mètres en trop.
- Juger ligne par ligne sur chaque feuille ne peut pas atteindre 95 % avec le
  PDF seul : des tuyaux de la maquette n’y sont pas dessinés.
- La bande commune à deux feuilles est déjà traitée par « Compter une seule
  fois », même quand une feuille a été relue.

## Note sur des plans jamais vus

Donnée une seule fois, le 24 décembre 2026, à la version de lecture 41 :
17 feuilles de 14 bureaux jamais ouverts avant. Les versions 42 à 45, venues
après, n’ont pas été notées sur des plans neufs. **Ne jamais régler sur ces
feuilles ni les noter de nouveau.** La prochaine note demande d’autres plans.

Le membre répond à 0, 5 ou 10 questions de MergeOne sur les réseaux douteux. Ses
réponses sont simulées et toujours justes. Une réponse nomme tous les traits d’un
même stylo, donc parfois des faux en plus. La fiche et le contrôle du dessin sont
les [deux étapes de Claude](#deux-étapes-lues-par-claude), dans une première
version.

| % des mètres vrais dans le bon réseau | 0 réponse | 5 réponses | 10 réponses |
| --- | --- | --- | --- |
| Version en ligne avant ces travaux | 28 | non noté | non noté |
| Lecture 41 seule | 41 | 52 | 61 |
| Avec la fiche | 62 | 66 | 66 |
| Avec la fiche et le contrôle du dessin | 65 | 70 | 70 |

| Mètres faux ou en double, en % des vrais | 0 réponse | 5 réponses | 10 réponses |
| --- | --- | --- | --- |
| Version en ligne avant ces travaux | 26 | non noté | non noté |
| Lecture 41 seule | 18 | 23 | 27 |
| Avec la fiche | 27 | 27 | 27 |
| Avec la fiche et le contrôle du dessin | 11 | 6 | 6 |

- Le pire bureau est à 0 %, le meilleur à 100 %. Un bureau fait près de la
  moitié du gain de la fiche.
- **Des tuyaux existants comptés comme neufs s’ajoutent à ces faux.** Sans
  réponse, ils font 7 % pour la lecture seule, 74 % avec la fiche et 54 % avec
  le contrôle, presque tous dans un seul bureau. Sans ce bureau, faux et
  existants ensemble font 25, 31 et 16 %.
- 28 % des mètres vrais sont perdus sans être dits, avec ou sans Claude, contre
  24 % dans la version en ligne d’avant. Une seule feuille en porte plus de la
  moitié.
- **Les deux étapes de cet essai ne sont pas celles de MergeOne.** La fiche
  comptait ses tuyaux d’office, pouvait contredire la lecture et ne cherchait
  pas l’existant. Le contrôle retirait lui-même les faux. Dans MergeOne, l’une
  ajoute des lignes à vérifier, l’autre pose des questions : sans geste du
  membre, le métré reste celui de la lecture seule.
- La vérité a été relevée par un modèle, pas par un métreur. Chaque fiche a été
  écrite une seule fois : une autre lecture peut donner une note bien
  différente.

## Deux étapes lues par Claude

Construites les 24 et 25 décembre 2026, **fermées pour toutes les entreprises**
(`sheet-look/`). Même ouvertes, elles ne marchent que dans un MergeOne installé
en local : le site hébergé les refuse. Aucune n’a encore appelé Claude pour de
vrai : les réponses des essais viennent d’agents qui lisaient la demande du
produit. Le membre paie avec sa clé et voit un prix et un plafond. Il demande
jusqu’à trois fiches d’un geste, ou le contrôle d’une feuille.

| | Fiche, avant la mesure | Contrôle du dessin, après |
| --- | --- | --- |
| Demande | Le réseau des stylos que les règles laissent ouverts. Un stylo réunit les traits de même couleur, épaisseur et tirets, ou d’un même calque | Si les tracés sans diamètre sont du tuyau, comptés une fois, du bon réseau |
| Effet | Ajoute des lignes « Proposé par l’IA, à vérifier ». Tout le reste est identique à l’octet près | Trois doutes au plus par feuille. Ne change aucune quantité |
| Essai, sans réponse du membre | 13 feuilles de réglage : bon réseau de 81,0 à 89,5 %, faux ou en double de 8,6 à 9,9 % | 14 feuilles de réglage : 24 doutes justes sur 25, dont 11 jugés à l’œil par un agent. 63 % des mètres faux ou en double repérés |
| Limite | Une seule feuille fait la moitié du gain | En moyenne par bureau, 36 % seulement des mètres faux sont repérés. Un quart n’est jamais demandé |
| Prix estimé | 0,30 à 0,41 $ par feuille | 0,36 à 0,62 $ par feuille |

- **Résultats optimistes** : la fiche et le contrôle ont été réglés sur ces
  feuilles.
- **La demande du contrôle est figée.** Changer une phrase ou une image demande
  une nouvelle lecture par des agents qui n’ont rien vu, avec des limites
  écrites avant.
- Rejouer des réponses enregistrées prouve que le code marche, pas que Claude
  répond bien. Avant d’ouvrir, faire l’essai payant sur les feuilles de réglage,
  puis sur des plans jamais vus.
- Ouvrir une étape demande l’accord du propriétaire : dépense, clé, feuille
  entière envoyée à Anthropic, cartouche compris, avec ses textes même
  invisibles pour la fiche. Anthropic garde tout 30 jours aux États-Unis, plus
  longtemps en cas de signalement.
- **Ne pas laisser un modèle retirer des mètres.** Sur les 23 pages de choix,
  lues avec la fiche, les faux et doubles passent de 21 à 8 %, mais 1,55 point
  de vrai tuyau disparaît, pour une limite de 1 fixée avant.

## Plans d’autres bureaux d’études

Version de lecture 40 → 41. Réglage : 26 pages de 22 bureaux. Choix : 23 pages
de 18 bureaux, dont on ne regarde que les totaux. **Elles ont déjà servi à
départager : juger la suite sur d’autres.** Références en partie faites par un
modèle, sans contrôle humain. La moitié des pages de réglage et le tiers des
autres ne sont notées que sur quelques couloirs, pas sur la feuille.

| % des mètres vrais | Réglage | Choix |
| --- | --- | --- |
| Bon réseau, sans aide | 78 → 80 | 43 → 42 |
| Bon réseau et bon diamètre, sans aide | 75 → 80 | 38 → 38 |
| Faux ou comptés deux fois, sans aide | 15 → 11 | 18 → 13 |
| Bon réseau, après 10 réponses | 89 → 93 | 71 → 71 |
| Bon réseau et bon diamètre, après 10 réponses | 84 → 91 | 65 → 67 |
| Faux ou comptés deux fois, après 10 réponses | 19 → 12 | 32 → 29 |
| Perdus sans être dits, après 10 réponses | 9 → 5 | 19 → 19 |
| Questions par feuille | 5,5 → 5,4 | 6,4 → 6,6 |

- **Retenir la colonne « Choix ».** Un plan neuf n’y gagne pas de mètres
  justes : il en compte moins à tort. Ce gain vient du premier groupe de
  règles ; le second gagne au réglage, rien au choix.
- « Bon réseau et diamètre, moins faux », après 10 réponses : +14,0 points au
  réglage (+11,7 sans le meilleur bureau, 16 aidés sur 22, aucun gêné) ; +4,7 au
  choix (9 aidés sur 18 et 4 gênés, comptés avant les dernières corrections).
- Au choix, un tiers des mètres reste à revoir sans aide, et près d’un sur cinq
  est perdu sans être dit : c’est là qu’il faut chercher.
- Premier bâtiment inchangé : 92,66 % au banc.

Ce que chaque règle apporte, coupée seule : points de « juste avec son diamètre,
moins faux » sur le total du réglage, moyenne sans aide et après 10 réponses.
Mesuré avant les deux dernières relectures, qui ont peu changé ces pages.
Bureaux aidés : au réglage ou sur 24 autres feuilles.

| Premier groupe | Gain |
| --- | --- |
| Montées, flèches, vannes, lettres et cadres ne sont pas des tuyaux (`symbol-strokes.ts`, `label-frames.ts`) | 4,8 |
| Un tuyau dessiné par ses deux bords compte une fois (`pipe-edges.ts`) | 3,7 |
| Un diamètre écrit seul va à son tuyau (`bare-sizes.ts`) | 3,0 |
| Plus d’écritures d’étiquettes (`label-writings.ts`) | 0,9 |
| Traits superposés, réponse qui doublait un tuyau | 0,3 chacune |

| Second groupe | Gain | Bureaux aidés |
| --- | --- | --- |
| Trait large imprimé en deux triangles : un tuyau, sur son axe (`pipe-outlines.ts`) | 3,0 | 5, un seul fait presque tout au réglage |
| Légende où le trait existant est avant le texte et le neuf après (`legend.ts`) | 0,5 | 1 |
| Radiateurs : boîtes minces, fermées, toutes pareilles (`repeated-boxes.ts`) | 0,4 | 2 |
| Lettres tracées dans le blanc d’un tuyau (`pipe-own-blank.ts`) | 0,4 | 5 |
| Un tuyau passe sous son nom, même en biais (`pipe-names.ts`) | 0,2 | 3 |
| Croix de siphon, flèche en deux moitiés, cadre jugé sur les textes de sa couleur | 0,4 à trois | 3 chacune |
| Le blanc qu’un stylo répète est du tuyau (`pipe-own-blank.ts`) | 0, mais 1,3 % de moins perdus sans être dits | 6 |
| Fiches de regard (`label-frames.ts`) | hors des références : 28 à 41 % des mètres lus de trois feuilles étaient faux | 3 |
| « 225Ø », « Ø = 600 mm » (`label-writings.ts`) | 0 ici ; deux feuilles étrangères passent de 0 et 2 % à 74 et 37 % de bons diamètres | 2 |
| Gris étiqueté, petits stylos : demandés ou dits, plus jetés (`review-questions.ts`) | 0,4 | 2 |

Deux relectures ont repris des feuilles entières et des plans pièges inventés. Elles
ont trouvé des fautes que les notes ne montraient pas : existant accepté,
tuyaux parallèles ou encadrés effacés, feuille dense lue 70 fois plus lentement.
Chacune a son test (`kept-pipes.test.ts`, `misleading-drawings.test.ts`).

Écarté :

| Voie | Constat | Avis |
| --- | --- | --- |
| Légende qui continue plus bas dans sa colonne | +1,9 point, un seul bureau, aucun effet ailleurs | Première piste : trouver un second bureau |
| Pointe évasée d’un trait large, prise pour une flèche | +1,1, un seul bureau | De même |
| Coude rempli en tranches fines, pris pour une gaine | +0,6, un seul bureau. Retirerait un vrai coude large | De même |
| « PER 16x1,5 », tube et paroi | Une feuille étrangère, 0 → 69 % de bons diamètres. Écriture courante en France | De même |
| Compter une ligne grise ou noire qui porte une étiquette complète (`labelled-lines.ts` ne le fait qu’en couleur) | L’existant est tracé et étiqueté pareil. Retiré : 0,5 point de moins au réglage sans aide, rien après réponses, rien au choix | Écarté, la question reste |
| Suivre le trait de rappel dans un stylo sans réseau | Bon tuyau 2 fois, ailleurs 104 fois | Écarté |
| Dire tous les traits de réseau non mesurés | Trois mètres signalés pour un mètre de tuyau | Écarté |
| Reconnaître une flèche à son nom, sans vérifier que rien ne repart de ce bout | « — EF — EF — » perd plus de la moitié de ses mètres | Écarté |

Pièges de mesure :

- **Regarder ce que le correcteur laisse de côté.** Il écartait en silence les
  tuyaux existants comptés comme neufs : la fiche paraissait meilleure.
- Écrire les limites avant la première réponse, et faire relire par quelqu’un
  qui n’a rien vu. Donner aussi le résultat d’un lecteur parfait et celui d’un
  lecteur qui doute de tout.
- Couper chaque règle une à une, dans l’ensemble réuni : deux règles bonnes
  seules peuvent se gêner. Retirer aussi chaque bureau tour à tour.
- Le banc tolère 0,3 mm autour d’un tiret : remplir un blanc court y compte en
  double, à tort.
- Les fautes hors des zones notées ne se voient qu’à l’œil. Comparer aussi les
  mètres acceptés de la feuille entière.

### Lectures 42 à 45

Notées sur les 26 pages de réglage, après 10 réponses. **Ces 95 % ne sont pas
l’objectif atteint** : les règles ont été réglées sur ces pages, et le diamètre
n’est pas compté. Le correcteur a aussi changé. L’existant compté comme neuf est
une faute, les questions sont posées une seule fois et une vérité en double est
corrigée : ne pas comparer ces taux aux tableaux du dessus.

| Lecture | Ce qui change | Bon réseau | Faux ou en double |
| --- | --- | --- | --- |
| 42 | Le gris du fond et les mots « existant », « à déposer », « hors lot » ne sont plus comptés comme du neuf (`pipe-status.ts`) | 95,0 → 95,0 | 15,3 → 12,0 |
| 43 | Un tuyau plein, dessiné à sa vraie largeur, est demandé au lieu d’être écarté | 95,0 → 95,2 | 12,0 → 12,0 |
| 44 | Petits traits isolés, deuxième couleur d’eau chaude, bords d’une surface aussi large qu’une gaine : « à vérifier » | 95,2 → 95,2 | 12,0 → 9,9 |
| 45 | « NEUF » veut dire à poser, sauf à côté d’un mot de gaine. EXI, SUPPR, DEMOL écartés ; EX, DEP, DEM, CONS, HL, HS demandés | inchangé | inchangé |

- **Chaque gain tient à une ou deux feuilles.** Sur 23 pages d’autres bureaux,
  la lecture 44 ne retire que 0,3 point de faux.
- Aucun plan de réglage n’écrit ses calques comme le veut la lecture 45. Elle a
  été éprouvée en ajoutant ces mots à de vrais noms de calques.
- Choix par défaut, à confirmer un jour : « EP_DEP » est demandé ; un bureau dont
  les initiales sont EX, HL ou HS reçoit une question par calque.

| Écarté | Constat |
| --- | --- |
| Même signe à quatre endroits | Retient les vraies branches répétées des logements et des chambres |
| Relier les échantillons de légende à leur texte | Les faux montent sur les 23 autres pages |
| Flèches évasées, notes encadrées | Aucun effet, et des mètres enlevés sans le dire |

### Lecture 46

Sur les mêmes 26 pages, après 10 réponses, chaque règle seule contre la lecture
45.

**Juger des feuilles entières.** Treize pages n’étaient jugées que sur des
morceaux choisis près des tuyaux. Relevées en entier, la même lecture 45 passe de
9,9 à 68,0 % de faux. Deux plans extérieurs en font 86 %, surtout le dessin du
terrain compté comme du tuyau. Ne pas comparer aux tableaux du dessus.

| Ce qui change | Bon réseau | Faux ou en double | Faux, moyenne par bureau |
| --- | --- | --- | --- |
| Une étiquette cherche son tuyau dans son encre ; le grès et le béton ont leur vraie largeur (`tubes/`) | 91,8 → 88,8 | 68,0 → 13,7 | 33,5 → 20,2 |
| Un trait à tête, dessiné comme trois flèches de la feuille, est une flèche (`riser-arrows.ts`) | 91,8 → 91,8 | 68,0 → 67,9 | 33,5 → 31,8 |
| Un calque sans nom de réseau, en deux couleurs : deux questions (`layer-tints.ts`) | 91,8 → 92,2 | 68,0 → 67,6 | 33,5 → 33,1 |
| Les trois | 91,8 → 89,2 | 68,0 → 13,2 | 33,5 → 18,1 |

- **Ne pas attendre ce gain ailleurs.** Sur 143 autres feuilles lues sans réponse,
  dont 31 plans extérieurs, aucun mètre compté ne change et aucune étiquette de
  grès ou de béton n’est reconnue. Ici, chaque règle gagne sur une ou deux feuilles.
- Le bon réseau baisse avec la première règle : ces tuyaux passent « à vérifier »,
  avec le terrain compté avant. Sur deux plans, il y pèse autant que le vrai tuyau.
- Un tuyau d’une autre encre est lu si deux étiquettes, et la moitié de celles
  restées sans tuyau, l’y trouvent. Sinon le tronçon étiqueté est « à vérifier ».
- Un vide de plus de 2 m (4 diamètres dès Ø500) n’est compté que si un nom écrit
  en texte le remplit. Couvert par autre chose, il est « à vérifier ».
- Le grès suit les diamètres de la charge normale (catalogue KERA de
  Steinzeug-Keramo, norme EN 295). La charge renforcée reste « à vérifier ».
- Les deux couleurs, sur 13 autres bureaux : 7 fois à raison, 2 fois deux
  questions pour un même réseau, 4 fois une question inutile.

Essayé et écarté. Taux de faux après 10 réponses, au total sauf mention :

| Voie | Constat |
| --- | --- |
| Plein et tirets d’un même stylo noir : deux questions | 68,0 → 67,6 ici. Ailleurs, à raison dans 1 bureau sur 8, inutile dans 4, et de l’eau pluviale enterrée sort des questions. Lecture jusqu’à deux fois plus longue |
| Grès et béton sans la règle de l’encre | 68,0 → 70,5 |
| Règle de l’encre sans issue pour un tuyau noir, ou un vide de plus de 2 m | Du vrai tuyau disparaît sans être dit |
| Lire tout stylo qui dessine peu | Faux d’un plan : 10,5 → 24,8 à 40,2 |
| « Schéma de principe » reconnu à son titre | De vrais plans s’appellent « plan de principe ». Il faudrait un signe du dessin ; au mieux 33,5 → 31,8 par bureau |
| Deux légendes, projet et existant | 68,0 → 65,2, un seul bureau. Une deuxième légende du même projet envoie tous ses mètres en question |
| Calques non déclarés, groupés par dessin, couleur et largeur | Un seul bureau, 33,5 → 30,7 en moyenne. Un réseau en trois largeurs est demandé trois fois |
| Grilles barrées | 3 bureaux : un y gagne, deux y perdent |
| Miettes plus courtes que deux largeurs de tuyau | Efface de vraies branches courtes |
| Peinture d’un calque : retenir ce qui est posé dessus | 68,0 → 30,0, un seul bureau. Un tuyau sur la bande peinte de sa tranchée est retenu aussi |
| Mot de travaux après le code du calque | Plus aucun gain dès que le membre répond |
| Trait de rappel parti de la marge d’un cadre | Un seul bureau, et un vrai tuyau effacé |
| Étiquette d’un autre réseau contre la réponse du membre | Contredit ce que le membre a dit |
| Deux bords et un axe, même ouverts | Efface de vrais tuyaux |
| Échantillon de légende dessiné en contour | 0,3 point au mieux |

Restent sans règle : des gaines d’air comptées à tort dans deux bureaux, des
flèches comptées dans au moins cinq.

### À faire, dans l’ordre

- mètres perdus sans être dits, surtout sur des plans jamais vus ;
- deux tuyaux, deux bords ou un axe, quand rien ne tranche : poser la question ;
- planchers chauffants en deux bords, gaines d’air en couleur de réseau ;
- une page tournée, qui se lit encore autrement ;
- blancs réguliers entre des pièces identiques, comptés comme du tuyau ;
- diamètres écrits seulement dans la légende ou les notes ;
- traits larges en deux triangles remplis, sans contour : non lus, sans question ;
- trois attentes alignées, chacune avec un nom de pièce : encore prises pour une
  légende. Trois tuyaux en biais, courts et fléchés : pour des montées.

## Objets

Le produit cherche un symbole à partir d’un exemple encadré, ou envoie des
morceaux de plan à un modèle (`count-mark-worker-server.ts`). Ce modèle reçoit
le libellé du poste et ses précisions, sans image d’exemple. Sur une feuille
A0, un symbole de 3 mm y mesure environ 13 pixels, un WC environ 43. Aucun
modèle n’est qualifié (`count-mark-schedule.ts`).

Sur 59 morceaux de plans de plusieurs bureaux d’études, la recherche par
exemple encadré place 18 % des objets seule et 35 % après questions. Deux
modèles de vision, de deux fournisseurs, en trouvent 97 % et 99 %. Ces
morceaux ont été choisis autour des objets, sans les cas douteux : ce sont des
meilleurs cas. Le produit refuse 3 feuilles sur 9. Sans ces refus, il
proposerait 61 % des objets, surtout en questions.

Sur cinq feuilles entières d’un même bâtiment, presque tout le gain vient
d’une seule petite vanne, plus du tiers des objets, que la première règle ne
demandait pas. La ligne a été corrigée après le premier essai, sur les mêmes
feuilles. Le modèle A regarde chaque morceau une fois. Le modèle B peut
agrandir, sa seconde consigne le lui demandait : comparaison inégale.

| Consigne | A | A sans cette vanne | B | B sans cette vanne |
| --- | --- | --- | --- | --- |
| Règle de départ, quelques images | 53 % | 84 % | 58 % | 92 % |
| Une ligne corrigée : compter cette vanne | 73 % | 88 % | 97 % | 94 % |
| Règle corrigée et phrases, sans images | 84 % | 90 % | non essayé | non essayé |
| Règle corrigée et images, sans phrases | 88 % | 89 % | non essayé | non essayé |
| Règle corrigée et carnet complet | 91 % | 91 % | 97 % | 94 % |

Seuls les objets visibles sur la feuille comptent. La référence a été corrigée
après les réponses, sans contrôle humain. Pour B, le carnet n’ajoute rien de
mesurable sur ce bâtiment.

Sur une feuille d’un autre bureau, A et B trouvent environ neuf objets sur dix.
Près de la moitié des réponses de A y sont mauvaises, contre une sur cinq au
plus pour B. La ligne corrigée pour le premier bâtiment y a fait apparaître de
fausses vannes chez A.

Ce qu’il faut reprendre dans un essai :

- **Faire valider la règle par le métreur avant l’essai**, sorte par sorte :
  ce qui compte ou non.
- **Faire un carnet par affaire** : une image encadrée et une phrase par
  sorte d’objet, prises dans les plans de ce bureau, hors des zones notées.
  Images et phrases aident chacune à trouver. Seules les deux ensemble ont
  réduit les faux, de moitié environ.
- **Montrer le symbole assez grand.** Les essais utilisent environ 157 pixels
  par mètre réel et une image deux fois plus fine. Une étude conseille
  48 pixels par symbole, avec une marge. Essayer aussi 24 : le coût suit le
  carré de la taille.
- **Couvrir la feuille bout à bout.** Un objet compte dans le morceau qui
  contient son centre. Une marge grisée d’un mètre montre ce qui est coupé.
- **Se méfier d’un décalage constant.** Un modèle peut mesurer depuis le bord
  du dessin au lieu du bord de l’image. Ses points semblent tous faux.
- **Une réponse vide n’est pas zéro.** Trop d’images dans une demande
  donnent des listes vides. Les traiter comme non lues.
- **Croiser deux modèles pour trier, pas pour trouver plus.** À deux, ils
  trouvent 97 % des objets, comme B seul. Accord : l’objet est compté.
  Désaccord : une question au métreur, environ six par feuille ici, sept fois
  plus sur la feuille de l’autre bureau. Leur accord n’y est pas toujours juste.
- **Réduire le coût, à essayer.** Avec le carnet, A coûte environ 9 $ et
  3 minutes par feuille. Les trois quarts paient des morceaux sans objet.
  Placer le carnet au début de la demande pour le cache.

## Moteur PDF

Le serveur lit les traits d’une page avec PDFium, en WebAssembly dans un
processus Node (`vectors/extraction-child/`). Même précision que pdf.js :
4,5 millions de traits identiques sur le banc privé. Temps de lecture réduit
d’un tiers, mémoire aussi. Un plan public de 700 000 traits, jamais lu avant,
se lit en 7 à 9 s, limite 15 s. Choix du propriétaire : chaque clic dans une
pièce relit toute la page.

- `@hyzyla/pdfium` (MIT). `@embedpdf/pdfium` n’expose pas la fonction qui
  repère les calques cachés.
- Une page est lue en entier ou refusée, avec sa raison. pdf.js s’arrêtait
  parfois au milieu sans le dire. Le lecteur du navigateur
  (`plan-traces/drawn-strokes-pdf.ts`) a encore ce défaut.
- Les textes restent lus par pdf.js : sur des plans nouveaux, 5 % de ceux de
  PDFium diffèrent, et une page y change de 8 % en mètres.
- Le nom d’un stylo (couleur, épaisseur, tirets) garde l’arrondi de pdf.js :
  les réponses des membres sont rangées sous ce nom.
- Une page légère lue seule coûte 0,1 s de plus : deux moteurs à charger.

## Autres voies

| Voie | Constat | Avis |
| --- | --- | --- |
| Demander le DWG | Les calques nomment les réseaux. Retirer le numéro ajouté par Revit aux noms de blocs regroupe les objets par famille | Lu et contrôlé par MergeOne, voir [releve-dwg-ifc.md](releve-dwg-ifc.md) |
| Demander l’IFC des fluides et celui de l’architecte | Longueur, réseau et diamètre, verticales comprises. Contrôler le fichier : dans un autre, 30 % des tuyaux seulement ont une longueur écrite | De même |
| Lire les commentaires « AutoCAD SHX Text » du PDF | Sur certaines feuilles étrangères, les diamètres n’existent que là. Absent du banc, qui ne montre aucun gain | Fait (`vectors/cad-page.ts`) |
| Contrôler l’échelle du cartouche par les vues d’AutoCAD (`/VP`) | Retirée si seul le format la confirme et que la vue principale en a une autre ou reste incertaine, y compris pour les lectures en image. Sur 169 pages publiques, 13 n’avaient qu’elle, toutes fausses : 1/100 écrit, 1/119 à 1/305 dessiné. Un dessin en cm ou un lot de feuilles peut perdre une échelle juste | Fait (`vectors/cad-page.ts`) |
| Donner à la page l’échelle de ses vues | Un détail agrandi dans une vue garde l’échelle de la vue : longueurs fausses, pour 2 pages gagnées sur 169 | Écarté |
| Redresser une étiquette penchée avant de la lire en image | Diamètres lus : de 4 à 81 %, images propres, angle connu | Utile pour les scans |
| Lire les lettres dessinées en contours | Copies propres de nos feuilles : 0 % sans textes, 91 % avec les lettres relues comme avec les vraies. 11 vraies pages françaises : 0 m avec diamètre, et des Ø inventés à la place de C, G, 5 ou 8 | Écarté tant que les plans français sans calques sont mal lus. L’écran demande le DWG |
| Lire un plan scanné par zones, avec PP-OCRv6 small | Une grande feuille en une seule image est lue à 80 dpi. Par zones à 200 dpi, sur 18 plans publics en faux scans, la recherche retrouve 56 % des 4 581 libellés, contre 43 % avec PP-OCRv5 en une image et 47 % avec PP-OCRv6 en une image. 300 dpi ne gagne rien. Échelles imprimées : 17 sur 19 dans tous les cas | Fait pour la recherche (`takeoff/plan-sheet-ocr.ts`), pas pour les échelles |
| Entraîner un détecteur (RF-DETR) | Demande des plans annotés de plusieurs bureaux | Plus tard |
| SAM 3 | Cherché par le nom : moins de la moitié des objets, dans un essai publié. Avec un exemple encadré, aucun essai sur des plans | Écarté par le nom |

**Licences.** OpenTakeoff est sous AGPL : reprendre des idées, jamais du code.
MuPDF et YOLO sont sous AGPL ou payants. T-Rex2 et GeCo3 sont réservés à la
recherche. Les dessins de LegendSpot sont interdits d’usage commercial.

**Ailleurs.** Aucun outil trouvé ne publie un taux de mètres par réseau et par
diamètre sur de vrais plans.
