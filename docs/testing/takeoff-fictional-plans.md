# Plans fictifs de plomberie à vérité calculée (TI-747)

Sur un plan réel, une longueur lue fausse ne dit pas si la faute vient de la
géométrie ou du périmètre du devis. Sur un plan construit, elle le dit : la
longueur attendue sort du générateur. Ce jeu sert à développer la
[lecture vectorielle](../metier/lecture-vectorielle.md), jamais à la qualifier :
ses planches sont publiques et déjà lues.

## Ce que contient le dépôt

- Le générateur : [`src/lib/takeoff/bench/fictional-plans/`](../../src/lib/takeoff/bench/fictional-plans/).
  `cases.ts` décrit les planches, `model.ts` les conduites et leurs tracés,
  `sheet.ts` écrit les opérateurs du PDF, `dataset.ts` écrit le jeu.
- Le jeu de développement, écrit par le générateur avec la graine 747 :
  [`docs/test-fixtures/takeoff-fictional-plans/`](../test-fixtures/takeoff-fictional-plans/).
  Il est au format du banc (`manifest.json`, `raw/`, `truth/`,
  `truth/measured/`, `truth/pages/`, `truth/noise.json`). `generator.json` dit
  en plus ce que chaque planche isole, ses vues et leurs échelles, ce qu'elle
  dessine hors vérité (conduites et leurres) et la liste des fichiers du jeu.
- Ses fichiers ne se modifient pas à la main : un test les compare, octet pour
  octet, à ce que le générateur écrit.

La longueur de référence d'une clé est la somme des segments d'axe de sa
conduite, en plan et en mètres, écrite au millimètre. Elle est prise au modèle
avant le rendu du PDF : ni chute verticale, ni surlongueur, ni arrondi par
tronçon. La même valeur va dans `truth/<id>.json` et dans
`truth/measured/<id>.json`.

Tout y est inventé : bâtiment, locaux, libellés, formes. Aucun calque,
cartouche ni libellé ne vient d'un plan réel.

## Commandes

```sh
# Réécrire le jeu du dépôt (graine 747), ou tirer un autre jeu ailleurs.
npm run takeoff:fictional-plans
npm run takeoff:fictional-plans -- --out <dossier> --seed <entier>

# Contrôler le jeu, puis le lire par mots-clés seuls, sans modèle ni dépense.
npm run takeoff:bench:check -- --dataset docs/test-fixtures/takeoff-fictional-plans
npm run takeoff:bench -- --pipeline vector --dataset docs/test-fixtures/takeoff-fictional-plans \
  --docs all --out <run_path de storage-guard>
```

- La même graine donne les mêmes octets. Une autre graine déplace les conduites
  dans leurs couloirs et change leurs longueurs ; les cas restent les mêmes.
- Le générateur n'écrit que dans un dossier vide, absent, ou qui ne porte qu'un
  jeu de sa main. Il ne supprime que les fichiers que ce jeu liste dans son
  `generator.json`, et refuse un dossier qui en porte d'autres (les entrées
  cachées, comme `.DS_Store`, sont laissées).
- Un tirage réservé (rejugement à l'aveugle) prend une graine gardée hors du
  dépôt et un dossier hors du dépôt : une autre graine que 747 exige `--out`,
  et le générateur refuse un `--out` dans le dépôt. Ce tirage n'est pas produit
  ici.
- `report.md` du banc n'imprime que des parts et des écarts. Les longueurs par
  clé sont dans `report.json` (`couples[].passes[].scopes[].keys[]`).

Avec la graine 747, la commande régénère aussi le couple TI-699 depuis la
[fixture commune à TKR09 et `overview-detail.test.ts`](../../src/lib/takeoff/bench/fictional-plans/overview-detail.ts).
Le CLI et `generator.json` (`overview_detail`) indiquent les chemins de
[l’ensemble au 1/100](../test-fixtures/takeoff-fictional-plans/ti-699-ensemble-detail/plan-ensemble-R+1-Z1.pdf),
du [détail au 1/50](../test-fixtures/takeoff-fictional-plans/ti-699-ensemble-detail/plan-detail-R+1-Z2.pdf)
et de leur [vérité commune](../test-fixtures/takeoff-fictional-plans/ti-699-ensemble-detail/truth.json).
Pour la recette, `runs` donne les axes en mètres dans le repère du bâtiment et
le statut de chaque tronçon (commun, absent du détail, hors de son emprise ou
échantillon de légende). Ce témoin public hors manifeste accompagne uniquement
le jeu de développement. Le banc conserve ses dix planches et son empreinte.

## Les planches

Chaque planche est la planche témoin avec une chose changée. Toutes les
planches d'une graine dessinent les trois réseaux du témoin, au même endroit,
d'un même tirage ; ce qu'un cas ajoute vient d'un tirage à lui. Deux réseaux
peuvent se croiser, mais aucune conduite ne finit à moins de 3 mm sur le papier
d'une conduite d'un autre réseau, sauf raccord voulu par le cas (le bouclage de
`d-plan-79`). Toutes les planches sont au format A3, au 1/100 sauf le détail de
`d-plan-75`, avec une cote de contrôle de 26,00 m.

État de la lecture par mots-clés au 1er décembre 2026 (jeu `297c0aa9…`,
jugement à ±10 % de la longueur du générateur) :

| Planche | Ce qu'elle change | Lecture | Ticket |
| --- | --- | --- | --- |
| `d-plan-71` témoin | Rien : trois réseaux d'un trait, légende de codes, échelle de cartouche, cote de contrôle | 3 longueurs sur 3, au centimètre | |
| `d-plan-72` barre graduée | Une barre d'échelle 0, 2, 4, 6 m | 3 sur 3, au centimètre | |
| `d-plan-73` contour et remplissage | EF d'un trait recouvert d'un trait clair, ECS de deux bords autour d'une âme teintée, EU d'un contour fermé sur un polygone rempli | 3 sur 3, EU au centimètre (à +31 % avant TI-751) | |
| `d-plan-74` pointillés | EF au motif de tirets du PDF, ECS en tirets dessinés un par un | 3 sur 3, au centimètre (ECS à −98 % avant TI-752) | |
| `d-plan-75` deux échelles | Un détail encadré au 1/50 d'une zone laissée vide sur le plan | 0 sur 6 : échelle ambiguë | TI-753 |
| `d-plan-76` hors liste | Un réseau « eau mitigée » (EM) en légende et sur le plan | 3 sur 3 ; EM reste « à revoir » | |
| `d-plan-77` leurres | Axes de trame, traits de fond, gaine d'air, eau froide existante d'une teinte plus claire | 3 sur 3 ; les 20,8 m explicitement conservés sont exclus du métré | |
| `d-plan-78` légende à échantillon avant | L'échantillon, puis « Eau froide (EF) » | 3 sur 3, au centimètre | |
| `d-plan-79` bouclage de la même teinte | Un bouclage (RECS) en tirets dans le rouge de l'eau chaude | EF et EU lues ; ECS et RECS « à revoir » | TI-756 |
| `d-plan-80` calques | Le même dessin sur des calques nommés | 3 sur 3, au centimètre | |

Ce tableau date : `reading.test.ts` dit ce que la lecture réussit aujourd'hui.

## Tests

[`dataset.test.ts`](../../src/lib/takeoff/bench/fictional-plans/dataset.test.ts) :

- le jeu du dépôt est ce que le générateur écrit pour sa graine ;
- `takeoff:bench:check` l'accepte ;
- chaque conduite tracée d'un seul trait est remesurée depuis les opérateurs de
  son PDF par une seconde lecture (pdf-lib et zlib, sans pdfjs ni le code de
  dessin), et rend la longueur de sa vérité à 0,05 mm sur le papier ;
- une autre graine donne un autre jeu, encore au format du banc ;
- chaque planche reprend les réseaux de son témoin, et, sur 401 graines, aucune
  conduite ne finit à moins de 3 mm d'un autre réseau sans raccord voulu ;
- l'écrivain refuse un dossier qui n'est pas le sien ou qui porte d'autres
  fichiers que ceux de son jeu, et ne supprime que les fichiers de son jeu.
- le CLI régénère le témoin TI-699 uniquement pour la graine 747 et préserve
  l’empreinte du banc et les deux PDF déjà éprouvés.

[`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts)
passe le jeu par le banc (extraction réelle, lecture, score) et garde chaque
cas réussi. Il garde aussi les doutes de la règle de confiance (TI-749) : aucun sur
le témoin, et la haute confiance retirée aux longueurs comptées deux fois
(`d-plan-73`) ou lues par morceaux (`d-plan-74`). Un cas en échec n'y a ni test rouge ni test désactivé : son ticket
ajoute son test avec son correctif.

## Ajouter une planche

1. L'écrire dans `cases.ts`, à la fin de la liste de `fictionalCases` : les
   planches existantes gardent leurs identifiants et leurs tracés.
2. `npm run takeoff:fictional-plans`, puis
   `npm run takeoff:bench:check -- --dataset docs/test-fixtures/takeoff-fictional-plans`.
3. Lire la planche au banc. Si la lecture réussit, ajouter son test à
   `reading.test.ts` et le voir rougir en cassant la ligne qu'il garde. Sinon,
   écrire la cause relevée sur la page dans un ticket.
4. Mettre à jour le tableau ci-dessus.
