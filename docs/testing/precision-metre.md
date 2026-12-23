# Précision du métré : ce qui a été essayé

À lire avant d’améliorer la lecture des plans : résultats des essais des 22 et
23 décembre 2026, voies écartées et pièges de mesure.

L’objectif est de 95 % sur les longueurs et sur les objets comptés.
**Aucun des deux n’est prouvé.** Sauf mention contraire, les taux viennent
d’un seul bâtiment, qui a aussi servi à régler le lecteur de tuyaux. Ce sont
des meilleurs cas, pas ce qu’un nouveau plan donnera.

Les chemins partent de `src/lib/takeoff/`.

## Par où commencer

1. Demander au métreur ses règles : mesurer jusqu’à l’axe de la colonne ?
   Compter à part les petites vannes d’un mitigeur ?
2. Obtenir un second bâtiment, avec un métré fait à la main. Figer les règles
   avant d’ouvrir ses plans.
3. Prendre ensuite les lignes « À faire » des tableaux, pas les « Écarté ».

Mettre un modèle de vision en production demande l’accord du propriétaire :
fournisseur, plans envoyés, dépense. Les scripts d’essai et le correcteur sont
dans les fichiers privés du projet, dossier `metre-comptage-vision`.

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
| Mesurer par les traits, nommer par un modèle de vision | 92 % des mètres, contre 84 % pour le lecteur seul et 89 % pour l’image seule. 16 morceaux d’un seul bureau d’études, clé des couleurs fournie | À essayer sur les réseaux douteux |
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
  fois ». Cas restant : [#1673](https://github.com/thannous/HEX_BC/issues/1673).

## Plans d’autres bureaux d’études

Pages publiques, version de lecture 38 → 39. Réglage : 13 pages de 10 bureaux.
Jamais vus : 16 pages de 11 autres bureaux. **Ce second lot est désormais ouvert :
juger la suite sur des pages neuves.** Références faites par un modèle, sans
contrôle humain. « Sans » : calques enlevés. Environ 20 questions par page.

| % des mètres | Réglage | Sans | Jamais vus | Sans |
| --- | --- | --- | --- | --- |
| Bon réseau, sans aide | 53 → 77 | 26 → 49 | 35 → 52 | 31 → 48 |
| Bon réseau, après réponses | 71 → 89 | 63 → 80 | 61 → 80 | 57 → 83 |
| Hors tuyau, sans aide | 48 → 15 | 16 → 9 | 26 → 20 | 28 → 17 |
| Hors tuyau, après réponses | 53 → 17 | 35 → 15 | 38 → 25 | 40 → 23 |
| Bon diamètre (si connu), sans aide | 11 → 14 | 0 → 6 | 33 → 33 | 33 → 33 |

Jamais vus : gain dû surtout à 2 bureaux sans aide. En moyenne par bureau, 22 → 29 %
sans aide et 56 → 75 % après réponses. Premier bâtiment inchangé : 93 %.

Écarté : reconnaître une flèche à son nom sans vérifier que rien ne repart de ce
bout, tout droit ou en tournant. « — EF — EF — » y perd plus de la moitié de ses
mètres, une culotte sa jambe en biais.

Limite : trois tuyaux en biais ou plus, de même longueur, 30 mm de papier au plus,
avec leur réseau écrit au bout dans leur sens, une flèche au pied, ou coupés par une
flèche ou une vanne, passent encore pour des flèches de montée, sans question.

À faire :

- traits larges imprimés en 2 triangles ;
- cadres d’étiquette en 4 traits ;
- diamètre écrit seul, dans ou près du tuyau ;
- paires de tirets prises pour 2 bords de tuyau ;
- textes dessinés en traits ;
- larges flèches pleines, gaines d’air en couleur de réseau.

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
- Le nom d’un crayon (couleur, épaisseur, tirets) garde l’arrondi de pdf.js :
  les réponses des membres sont rangées sous ce nom.
- Une page légère lue seule coûte 0,1 s de plus : deux moteurs à charger.

## Autres voies

| Voie | Constat | Avis |
| --- | --- | --- |
| Demander le DWG | Les calques nomment les réseaux. Retirer le numéro ajouté par Revit aux noms de blocs regroupe les objets par famille | Lu et contrôlé par MergeOne, voir [releve-dwg-ifc.md](releve-dwg-ifc.md) |
| Demander l’IFC des fluides et celui de l’architecte | Longueur, réseau et diamètre, verticales comprises. Contrôler le fichier : dans un autre, 30 % des tuyaux seulement ont une longueur écrite | De même |
| Lire les commentaires « AutoCAD SHX Text » du PDF | Sur certaines feuilles étrangères, les diamètres n’existent que là. Absent du banc, qui ne montre aucun gain | Fait (`vectors/cad-page.ts`) |
| Contrôler l’échelle du cartouche par les vues d’AutoCAD (`/VP`) | Retirée si seul le format la confirme et que la vue principale en a une autre ou reste incertaine, sauf pour les lectures en image. Sur 169 pages publiques, 13 n’avaient qu’elle, toutes fausses : 1/100 écrit, 1/119 à 1/305 dessiné. Un dessin en cm ou un lot de feuilles peut perdre une échelle juste | Fait (`vectors/cad-page.ts`) |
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
