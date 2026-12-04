# Référentiel du métré : règles validées, preuves et cas

Ce référentiel rassemble les bonnes pratiques du métré de plomberie et de génie
climatique. Il relie chaque règle validée par le responsable métier au test ou
au rapport qui prouve que MergeOne l'applique. Il sert à
[TI-654](https://linear.app/ti-max/issue/TI-654). Relu sur le code de `main` le
3 décembre 2026 (`cfbb9c196`).

Les règles viennent de deux sources :

- les 19 décisions **M653-01 à M653-19**, validées par le responsable métier
  (Maxime) les 9 et 11 novembre 2026 dans
  [TI-653](https://linear.app/ti-max/issue/TI-653) ;
- sa **méthode de comptage**, donnée le 1er décembre 2026 et consignée dans
  TI-654. Elle porte ici l'identifiant **M654-01**.

Tous les exemples sont fictifs. Les planches citées sont celles du
[jeu de plans fictifs](../testing/takeoff-fictional-plans.md) (graine 747). Les
plans de clients, les classeurs et les retours bruts de la collecte restent hors
du dépôt.

Ce document décrit ce que le produit prouve aujourd'hui. Il ne change pas le
moteur. Les [règles actuelles du métré](regles-metre.md), les
[quantités de référence](quantites-reference-metre.md) et les
[règles de calcul](regles-de-calcul.md) décrivent le comportement du code.

## Lire les états

**État dans le produit**

| État | Sens |
| --- | --- |
| Appliqué | Le produit applique la règle et un test du dépôt le prouve. |
| Partiel | Une partie est appliquée et prouvée. Le reste est à écrire. |
| Contredit | Le produit fait autrement. La règle est à écrire. |
| À écrire | Le produit ne le fait pas, ou le fait sans test qui le garde. |
| Hors produit | Le produit ne couvre pas ce sujet aujourd'hui : supportage, kits et ensembles, conversions de calorifuge, approvisionnement. |

**Preuve.** Un test cité garde la règle : il rougit si le comportement casse.
Un rapport cité consigne un passage effectivement joué. Sans l'un ni l'autre, la
case dit « à tester ».

**État d'un cas test**

| État | Sens |
| --- | --- |
| Proposé | Un énoncé seul. Aucune planche fictive ne le rejoue. |
| Exécutable | Une planche fictive du dépôt le rejoue, mais aucun test ni rapport n'en consigne le résultat. |
| Exécuté | Un test ou un rapport consigne le résultat attendu. |

## Matrice des règles

| Règle | Étape | État | Preuve |
| --- | --- | --- | --- |
| M653-01 Remplir la DPGF, sortie Excel | Validation | Partiel | Import : [`dpgf-import.e2e.ts`](../../e2e/army/critical/dpgf-import.e2e.ts). Trame du client dans l'Excel : à tester |
| M653-02 Premier métré sans la DPGF | Preuve | Partiel | Aucune lecture ne reçoit la DPGF : [`plan-reading-inputs.test.ts`](../../src/lib/takeoff/plan-reading-inputs.test.ts), [`processor.test.ts`](../../src/lib/takeoff/processor.test.ts), [`poste-reading-job-server.test.ts`](../../src/lib/takeoff/poste-reading-job-server.test.ts), [`plan-reading-adapters.test.ts`](../../src/lib/takeoff/plan-reading-adapters.test.ts). Quantités séparées : [`item-send-plan.test.ts`](../../src/lib/takeoff/item-send-plan.test.ts). Passages chiffrés du CCTP : à tester |
| M653-03 Ouvrages ajoutés et repérables | Validation | Partiel | [`item-send-plan.test.ts`](../../src/lib/takeoff/item-send-plan.test.ts). Marquage visuel : à tester |
| M653-04 Tuyauterie au ratio par mètre | Transformations | À écrire | À tester |
| M653-05 Comptage proposé, pas de micro-arbitrage | Décompte | Partiel | [`count-marks.test.ts`](../../src/lib/takeoff/count-marks.test.ts), [`takeoff-count-marks.test.sql`](../../supabase/tests/database/takeoff-count-marks.test.sql), [`takeoff-targeted-quantity-review.test.sql`](../../supabase/tests/database/takeoff-targeted-quantity-review.test.sql) |
| M653-06 Robinetterie en kit métier | Décompte | Hors produit | À tester |
| M653-07 Calorifuge séparé du tube | Décompte | Partiel | [`items.test.ts`](../../src/lib/takeoff/vectors/items.test.ts), [`dpgf-apply-quantities.test.ts`](../../src/lib/takeoff/dpgf-apply-quantities.test.ts) |
| M653-08 Pertes sur les tubes seuls | Transformations | Partiel | [`estimate-fo-provision.test.sql`](../../supabase/tests/database/estimate-fo-provision.test.sql), [`unified-kfo.test.sql`](../../supabase/tests/database/unified-kfo.test.sql), [`engine-v3-unified-kfo.e2e.ts`](../../e2e/army/local/engine-v3-unified-kfo.e2e.ts) |
| M653-09 Transport différencié | Transformations | Partiel | [`fo-provision.test.ts`](../../src/lib/estimates/fo-provision.test.ts), [`engine-v3-fo-provision.e2e.ts`](../../e2e/army/local/engine-v3-fo-provision.e2e.ts), [`company-default-supply-types.test.sql`](../../supabase/tests/database/company-default-supply-types.test.sql) |
| M653-10 Supportage par groupe de tubes | Transformations | Hors produit | À tester |
| M653-11 Arrondi du total au mètre supérieur | Transformations | Contredit en partie | [`targeted-policy.e2e.ts`](../../e2e/army/takeoff/targeted-policy.e2e.ts) (TKQ01), [`takeoff-dpgf-accumulation.test.sql`](../../supabase/tests/database/takeoff-dpgf-accumulation.test.sql) |
| M653-12 Pas de conditionnement d'achat | Approvisionnement | À écrire | À tester |
| M653-13 Quantité DPGF non retrouvée | Validation | Partiel | [`takeoff-page-once.test.sql`](../../supabase/tests/database/takeoff-page-once.test.sql), [`takeoff-protective-quantities.test.sql`](../../supabase/tests/database/takeoff-protective-quantities.test.sql), [`risk-radar.test.ts`](../../src/lib/takeoff/risk-radar.test.ts) |
| M653-14 Mesure à l'axe sans déduction | Décompte | Appliqué | [`measure.test.ts`](../../src/lib/takeoff/vectors/measure.test.ts) |
| M653-15 Unité du calorifuge adaptable | Transformations | Partiel | [`rules.test.ts`](../../src/lib/takeoff/rules/rules.test.ts). Choix de l'unité : à tester |
| M653-16 Surface au périmètre extérieur de l'isolant | Transformations | Hors produit | À tester |
| M653-17 Forfaits personnels de calorifuge | Transformations | Hors produit | À tester |
| M653-18 Estimation confirmée avant chiffrage | Validation | Partiel | [`targeted-policy.e2e.ts`](../../e2e/army/takeoff/targeted-policy.e2e.ts) (TKQ06), [`quantity-rules.e2e.ts`](../../e2e/army/takeoff/quantity-rules.e2e.ts) (TKR07, TKR08), [`takeoff-hypothesis-preselection.test.sql`](../../supabase/tests/database/takeoff-hypothesis-preselection.test.sql) |
| M653-19 Révision qui remplace un plan | Validation | Partiel | [`page-once.e2e.ts`](../../e2e/army/takeoff/page-once.e2e.ts) (TKD02), [`page-contributions.test.ts`](../../src/lib/takeoff/page-contributions.test.ts), [`takeoff-page-once.test.sql`](../../supabase/tests/database/takeoff-page-once.test.sql) |
| M654-01 Méthode de comptage | Décompte | À écrire | À tester |

Bilan sur 20 règles : 1 appliquée, 12 partielles ou contredites, 3 à écrire,
4 hors produit. Aucune règle n'est « appliquée » sans test. Le second lecteur a
reclassé trois lignes (voir [Contre-lecture](#contre-lecture)).

## Le guide, étape par étape

Le métré suit cinq étapes : **preuve → décompte → transformations → validation
→ approvisionnement**. Chaque règle est rangée à l'étape où elle agit.

### 1. Preuve

#### M653-02 — Premier métré sans la DPGF

Faire la première passe de métré sans accès à la DPGF. Elle sert ensuite au
rapprochement et au remplissage. Garder distincts le relevé d'origine, la
quantité documentaire et la quantité retenue au chiffrage. Ne jamais réécrire le
relevé pour retrouver la DPGF.

*Exemple fictif.* La DPGF prévoit 100 m d'eau froide, le plan en montre 80 m.
Les deux valeurs restent visibles ; le relevé reste à 80 m.

**État : partiel.**

- **Aucune lecture de plan ne reçoit la DPGF.** Une lecture reçoit les plans
  qu'elle mesure et le CCTP. Elle ne reçoit rien d'une DPGF, d'un devis, d'un
  bordereau de prix ou d'une annexe non classée : ni le fichier, ni son texte
  converti, ni son nom, son identifiant ou son indice, ni une réserve née de
  cette pièce. La règle est dans le code, à un seul endroit
  ([`plan-reading-inputs.ts`](../../src/lib/takeoff/plan-reading-inputs.ts)), et
  non dans une consigne. Elle lit le type de la pièce, jamais ce que la
  préparation a coché : une préparation scellée avant cette règle, qui retenait
  sa DPGF, est lue sans elle. La DPGF reste une source active de la préparation,
  consultable dans l'affaire.
  [`plan-reading-inputs.test.ts`](../../src/lib/takeoff/plan-reading-inputs.test.ts)
  garde la règle ; les tests ci-dessous lisent la requête telle que le lecteur
  la reçoit (la consigne et chaque pièce jointe décodée) et n'y trouvent aucun
  chiffre d'une DPGF fictive en CSV, en classeur ou en PDF, ni d'une annexe.
- **Chemins couverts.**
  - Extraction libre de niveau C et B, chaque fragment d'un plan découpé, une
    nouvelle tentative après un appel en échec, et les quatre retours d'une
    demande vers l'extraction libre :
    [`processor.test.ts`](../../src/lib/takeoff/processor.test.ts) (« what the
    free extraction hands its reader »).
  - Deux dossiers qui ne diffèrent que par la quantité et le montant de la DPGF
    donnent, pour un même plan, des requêtes identiques : même fichier (« sends
    identical requests for two dossiers… »).
  - Lecture par postes et nouvelle mesure d'un poste :
    [`poste-reading-job-server.test.ts`](../../src/lib/takeoff/poste-reading-job-server.test.ts)
    (« sends its reader the plan, the item, the CCTP and the member's own
    words… », « sends the new measure of one item the same pieces… ») et
    [`poste-exchange.test.ts`](../../src/lib/takeoff/poste-exchange.test.ts)
    (« gives the model neither an identifier, nor a reference quantity… »).
  - Les deux accès au modèle, forfait ChatGPT et clé API, qui recopient une
    pièce en texte dans la requête :
    [`plan-reading-adapters.test.ts`](../../src/lib/takeoff/plan-reading-adapters.test.ts).
  - Chargement et scellement : la DPGF n'est ni cherchée ni téléchargée pour le
    lecteur, et ne compte pas dans ses limites
    ([`preparation-reference-loader.test.ts`](../../src/lib/takeoff/preparation-reference-loader.test.ts),
    [`launch-request-server.test.ts`](../../src/lib/takeoff/launch-request-server.test.ts)).
  - L'ancien niveau A lit le seul fichier déposé pour son analyse, tel que le
    membre l'a soumis : aucun écran ne le lance plus, et un classeur déposé
    ainsi part converti en texte, sans filtre.
- **Les réserves suivent leur origine.** Une réserve du cadrage née d'une pièce
  que le lecteur ne reçoit pas ne lui est pas transmise, ni sa question, ni sa
  réponse. Une réserve écrite par un membre sans pièce part telle quelle, chiffre
  compris : [`prompts.test.ts`](../../src/lib/takeoff/prompts.test.ts) (« tells
  both readers a member's reservation as written, and nothing of one raised from
  the DPGF »).
- **La comparaison vient après la lecture.** L'objectif « Comparer au DPGF »
  demande au lecteur les quantités des plans, sans nommer la DPGF
  ([`prompts.test.ts`](../../src/lib/takeoff/prompts.test.ts), « asks neither
  reader to compare with the DPGF… »). L'application calcule ensuite l'écart :
  [`dpgf-compare.test.ts`](../../src/lib/takeoff/dpgf-compare.test.ts) pour une
  analyse, le tableau des postes pour une lecture par postes. « Lire des
  quantités documentaires » porte, pour le lecteur, sur ce que le plan imprime :
  nomenclatures, tableaux, étiquettes.
- La référence, la valeur saisie, la mesure et la quantité retenue restent
  séparées : [`item-send-plan.test.ts`](../../src/lib/takeoff/item-send-plan.test.ts)
  (« keeps the reference, the entered value, the measure and the quantity
  retained apart ») et
  [`takeoff-protective-quantities.test.sql`](../../supabase/tests/database/takeoff-protective-quantities.test.sql).
- **Reste à écrire.**
  - Le CCTP est joint en entier. Un passage qui porte une quantité prévue, un
    prix ou un forfait atteint encore le lecteur, avec la seule consigne de ne
    pas le prendre pour une mesure.
  - Le libellé d'un poste tiré de la DPGF part tel quel, même s'il contient un
    chiffre.
  - Une extraction libre n'est comparée à la DPGF que si une version de devis la
    porte ; sans elle, l'écart n'est pas calculé.
  - Le périmètre part tel quel. Celui d'un cadrage déduit du dossier vient du
    brief, lui-même tiré de toutes les pièces. Une valeur de périmètre proposée
    par l'aide à la préparation puis acceptée par le membre ne garde pas sa
    pièce d'origine.
  - Une réserve qu'un membre rattache lui-même à une pièce écartée, ou dont la
    pièce a été retirée de la préparation, n'est plus transmise au lecteur,
    réponse comprise. Aucun écran ne le signale encore.
  - Le cas C6 n'est pas rejoué.

#### Observations non validées

Ces points viennent de la collecte d'octobre. Ils ne sont pas des règles
M653 ; le produit en applique certains.

- **Traçabilité par occurrence** : source, révision, page, coordonnées ; pour un
  classeur, onglet, cellule, formule et valeur mémorisée. L'import de DPGF garde
  la ligne source ([`dpgf-import.e2e.ts`](../../e2e/army/critical/dpgf-import.e2e.ts)).
  Formule et valeur mémorisée : à tester.
- **Le texte et les vecteurs aident, l'œil valide.** Un comptage lu sur le plan
  arrive « à vérifier », jamais présélectionné
  ([`count-marks.test.ts`](../../src/lib/takeoff/count-marks.test.ts)).

### 2. Décompte

#### M654-01 — Méthode de comptage

Commencer par le plan. Pour les panoplies et les éléments denses, croiser le plan
avec les synoptiques, les carnets de détails et les schémas de principe.
L'habitude sert à repérer un élément usuel et important qui semble oublié ; elle
ne fournit jamais une quantité.

*Exemple fictif.* Le plan d'un étage montre trois panoplies de comptage. Le
synoptique en détaille les organes : deux vannes, un filtre et un compteur par
panoplie. Une panoplie sans clapet alors que les deux autres en ont un fait
poser la question « clapet oublié ? ». Elle n'ajoute pas de clapet d'office.

**État : à écrire.** Le tri des pages reconnaît un schéma de principe ou un
synoptique ([`page-triage.ts`](../../src/lib/takeoff/page-triage.ts)), mais rien
ne croise ces pièces avec le plan. Preuve : à tester.

#### M653-14 — Mesure à l'axe sans déduction

Mesurer la tuyauterie courante à l'axe, sans déduire l'encombrement des coudes
et des tés : ils sont compris dans le ratio au mètre.

*Exemple fictif.* Un cheminement de 20 m avec quatre coudes reste un relevé de
20 m.

**État : appliqué** par la lecture vectorielle.
[`measure.test.ts`](../../src/lib/takeoff/vectors/measure.test.ts) : « measures
a mitred outline along its axis… » et « uses a single diameter leader at the
junction of a true tee ». Limite connue : un té dessiné d'un seul polygone perd une
demi-largeur de bande par branche ([lecture vectorielle](lecture-vectorielle.md)).

#### M653-05 — Comptage proposé, sans micro-arbitrage

Un comptage sur plan est proposé ; il ne remplace pas d'office le ratio
habituel. Ne pas demander à l'usager de trancher chaque petit écart (« 12 ou
14 coudes »). Réserver l'attention aux pièces coûteuses et aux enjeux importants.

**État : partiel.** Un comptage de la machine arrive « à vérifier », sans
quantité, et ne remplace pas le total groupé :
[`count-marks.test.ts`](../../src/lib/takeoff/count-marks.test.ts),
[`takeoff-count-marks.test.sql`](../../supabase/tests/database/takeoff-count-marks.test.sql).
Le contrôle ciblé et les avertissements non bloquants (TI-681) sont prouvés par
[`takeoff-targeted-quantity-review.test.sql`](../../supabase/tests/database/takeoff-targeted-quantity-review.test.sql)
et [`quantity-review-policy.test.ts`](../../src/lib/takeoff/quantity-review-policy.test.ts).
Le produit n'a pas de ratio de raccords : « ne remplace pas le ratio » est à tester.

#### M653-06 — Robinetterie en kit métier

Chiffrer la robinetterie en kit : l'organe et ses accessoires de montage
(brides, union d'un côté et raccord fixe de l'autre, boulonnerie,
consommables). Ces accessoires sortent du ratio de raccords de la tuyauterie et
ne sont jamais comptés deux fois.

*Exemple fictif.* Une vanne DN 50 à brides : un kit « vanne + 2 brides +
boulonnerie ». Les brides n'entrent pas dans le ratio du tube DN 50.

**État : hors produit.** Seul le kit métier générique existe
([règles de calcul](regles-de-calcul.md)). Aucune règle n'associe les brides ou
la boulonnerie à un organe. Preuve : à tester.

#### M653-07 — Calorifuge séparé

Toujours dissocier le calorifuge du prix du tube.

**État : partiel.** La lecture vectorielle crée une ligne de calorifuge à côté
du tube, qui garde toute sa longueur :
[`items.test.ts`](../../src/lib/takeoff/vectors/items.test.ts) (« adds an
insulation item… »). Une mesure de calorifuge n'alimente pas la ligne du tube :
[`dpgf-apply-quantities.test.ts`](../../src/lib/takeoff/dpgf-apply-quantities.test.ts).
Une lecture par le modèle n'a pas cette garde : à écrire.

#### Observations non validées

- **Une occurrence, une fois.** Partiel. Une page relue n'entre qu'une fois au
  devis, et la base le garantit :
  [`takeoff-page-once.test.sql`](../../supabase/tests/database/takeoff-page-once.test.sql),
  [`takeoff-single-reading-per-page.test.sql`](../../supabase/tests/database/takeoff-single-reading-per-page.test.sql).
  Une conduite vue sur deux plans de zone qui se recouvrent est signalée, avec
  la réduction à faire, mais ne bloque pas : les deux lignes peuvent entrer au
  devis si personne n'agit
  ([`quantity-rules.e2e.ts`](../../e2e/army/takeoff/quantity-rules.e2e.ts),
  TKR01 : 7 m après réduction, jamais 8). Plan, coupe et maquette 3D : hors
  produit, le produit ne lit pas de 3D.
- **DN et diamètre extérieur ne se confondent pas.** « DN 100 » et « Ø 100 »
  restent distincts ; un DN ambigu reste en relecture. Appliqué :
  [`size-notation.test.ts`](../../src/lib/takeoff/vectors/size-notation.test.ts),
  [`printed-size.test.ts`](../../src/lib/takeoff/rules/printed-size.test.ts),
  [`network-materials.test.ts`](../../src/lib/takeoff/rules/network-materials.test.ts).
- **Un diamètre déduit d'une conduite voisine n'est pas prouvé.** La lecture
  calcule ce doute sans le retenir pour la confiance :
  [`doubts.test.ts`](../../src/lib/takeoff/vectors/doubts.test.ts). Partiel.

### 3. Transformations

La chaîne est : longueur à l'axe → total du poste → arrondi → pertes et
transport. Chaque étape garde la valeur d'avant. Le conditionnement d'achat
n'entre pas dans le premier devis (M653-12).

#### M653-04 — Tuyauterie au ratio par mètre

Chiffrer la tuyauterie courante au mètre linéaire. Le prix du poste comprend
les raccords courants (coudes à 90° et 45°, tés, réductions) et le supportage.
Les valeurs des ratios ne sont pas fixées.

**État : à écrire.** Le métré garde un poste « y compris supports » en longueur
([`rules.test.ts`](../../src/lib/takeoff/rules/rules.test.ts)), mais le
chiffrage n'a pas de ratio de raccords ni de supportage. Un prix au mètre composé
reste possible à la main. Preuve : à tester.

#### M653-08 — Pertes sur les tubes seuls

Pertes de 10 % sur les tubes, paramétrables par type de produit. Elles ne
s'appliquent ni aux raccords ni au supportage. Elles restent internes et ne
s'affichent pas comme des mètres.

**État : partiel.** Le K FO unique (TI-534) applique la règle au chiffrage. Les pertes des tubes ne
passent pas au calorifuge ni aux familles inconnues :
[`estimate-fo-provision.test.sql`](../../supabase/tests/database/estimate-fo-provision.test.sql).
Un administrateur règle la base par famille :
[`unified-kfo.test.sql`](../../supabase/tests/database/unified-kfo.test.sql).
La quantité reste à 101 m, le prix porte la majoration :
[`engine-v3-unified-kfo.e2e.ts`](../../e2e/army/local/engine-v3-unified-kfo.e2e.ts)
(FO53410).

**Écart.** L'objectif d'analyse « Préparer les achats » demande au modèle des
quantités d'achat avec pertes, arrondis et conditionnements
([`preparation.ts`](../../src/lib/takeoff/preparation.ts),
[`prompts.ts`](../../src/lib/takeoff/prompts.ts)). Rien n'empêche ces quantités
d'entrer au devis : à écrire.

#### M653-09 — Transport différencié

Transport de 3 % sur les tubes, de 2 % sur les autres fournitures, distinct des
pertes. Exemple validé : K FO des tubes de 1,13 = 0,10 de pertes + 0,03 de
transport.

**État : partiel.** Les bases 1,13 et 1,02, et leur retrait quand le prix est
« transport compris » (1,10 et 1,00), sont prouvés :
[`fo-provision.test.ts`](../../src/lib/estimates/fo-provision.test.ts),
[`engine-v3-fo-provision.e2e.ts`](../../e2e/army/local/engine-v3-fo-provision.e2e.ts),
[`company-default-supply-types.test.sql`](../../supabase/tests/database/company-default-supply-types.test.sql).
Le transport n'est pas un réglage séparé des pertes : les deux tiennent dans un
seul coefficient par famille.

#### M653-10 — Supportage par groupe de tubes

Réseau aller-retour : supporter les tubes deux par deux. Évacuation PVC simple :
un tube. Grands ensembles : regroupement modifiable pour un support commun.

*Exemple validé.* 100 m de cheminement aller-retour donnent 200 ml de tubes au
devis ; le ratio de supportage appliqué à ces 200 ml est divisé par deux.

**État : hors produit.** Le supportage se saisit à la main
([`rules.test.ts`](../../src/lib/takeoff/rules/rules.test.ts) : « Fourniture et
pose de supports » est une quantité non observable). Aucun ratio ni doublement
aller-retour. Preuve : à tester.

#### M653-11 — Arrondi du total au mètre supérieur

Arrondir le total de chaque poste de tuyauterie courante au mètre supérieur, une
seule fois, en gardant le relevé d'origine. Ne pas généraliser : un poste
coûteux ou en très petite quantité garde ses décimales, le calorifuge en m²
n'est pas arrondi par principe.

*Exemples.* 100,40 m → 101 m. Deux tronçons de 2,2 m sur le même poste → 5 m,
jamais 3 m + 3 m.

**État : contredit en partie.**

- Appliqué et prouvé : l'arrondi une seule fois sur le total, le relevé
  conservé, les m² non arrondis.
  [`targeted-policy.e2e.ts`](../../e2e/army/takeoff/targeted-policy.e2e.ts)
  (TKQ01 : 2,2 + 2,2 → 5 ; 2,2 + 1,3 → 4 ; 12,14 m → 13 ; 12,14 m² gardé ;
  relevés inchangés),
  [`takeoff-dpgf-accumulation.test.sql`](../../supabase/tests/database/takeoff-dpgf-accumulation.test.sql)
  (« …rounded up once to 21, never 11 + 11 »),
  [`item-send-plan.test.ts`](../../src/lib/takeoff/item-send-plan.test.ts)
  (« rounds a length once, on the sum of the compartment »).
- **Écart.** L'arrondi dépend de la seule unité. Toute ligne en m ou ml est
  arrondie, y compris un poste coûteux, une petite quantité et le calorifuge au
  mètre (migration
  [`…_takeoff_send_grouped_lines_and_parts.sql`](../../supabase/migrations/20261121085058_takeoff_send_grouped_lines_and_parts.sql),
  [`page-replacement.ts`](../../src/lib/takeoff/page-replacement.ts)).
- L'exemple 100,40 → 101 n'est joué que dans la recette manuelle
  [TI-534](../testing/ti-534-unified-kfo.md).

#### M653-15 — Unité du calorifuge adaptable

Pas d'unité unique : elle dépend de l'isolant, de l'usager et du client. Exemples
de pratique, modifiables : manchon souple au ml ; laine de roche et mousse
phénolique au m².

**État : partiel.** Une ligne de calorifuge en m² est acceptée sans règle de
DN : [`rules.test.ts`](../../src/lib/takeoff/rules/rules.test.ts). La lecture
vectorielle rend toujours des ml, et aucun réglage ne choisit l'unité. Choix de
l'unité : à tester.

#### M653-16 — Surface au périmètre extérieur de l'isolant

Une surface de calorifuge se calcule sur le périmètre extérieur de l'isolant,
épaisseur comprise.

*Exemple fictif.* Tube de Ø 60 mm, isolant de 30 mm, 10 m :
π × (0,060 + 2 × 0,030) × 10 ≈ 3,77 m². Le tube nu donnerait 1,88 m².

**État : hors produit.** Aucune conversion ml → m² ; l'épaisseur d'isolant
n'est pas modélisée. Preuve : à tester.

#### M653-17 — Forfaits personnels de calorifuge

Les surfaces forfaitaires par type d'organe sont une pratique personnelle. Elles
iront dans le profil de l'usager ; leurs valeurs viendront plus tard.

**État : hors produit.** Le profil ne porte qu'un K FO par famille. Preuve :
à tester.

#### Observations non validées

- **Pas de longueur nette par pixels retirés.** Une conduite calorifugée se
  mesure à son axe : [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts)
  (« measures each insulated pipe once at its axis… »). Conversions m ↔ pièces
  ↔ m² : hors produit.

### 4. Validation

#### M653-01 — Remplir la DPGF, sortie Excel

Premier usage : remplir le devis ou la DPGF, première sortie Excel. Respecter la
trame du client.

**État : partiel.** L'import garde les lignes, leur ordre, leurs sections et la
ligne source : [`dpgf-import.e2e.ts`](../../e2e/army/critical/dpgf-import.e2e.ts),
[`engine-v3-import-optima.e2e.ts`](../../e2e/army/local/engine-v3-import-optima.e2e.ts)
(IO10). L'export Excel relit ses propres lignes
([`dpgf-export.test.ts`](../../src/lib/estimates/dpgf-export.test.ts)), mais il
écrit les colonnes de MergeOne, pas le classeur du client, et la numérotation du
client n'est pas reprise. Trame du client dans l'Excel : à tester.

#### M653-03 — Ouvrages ajoutés et repérables

Un ouvrage vu sur les plans et absent de la DPGF s'ajoute en lignes dans la
trame. Ces lignes se distinguent visuellement des lignes du client ; la couleur
n'est pas fixée.

**État : partiel.** Les postes hors DPGF partent dans une section « Compléments
du métré hors DPGF » :
[`item-send-plan.test.ts`](../../src/lib/takeoff/item-send-plan.test.ts)
(« sends the additions outside the DPGF to a complementary section… »).
Aucune ligne ajoutée n'est marquée dans la trame, et l'export écrit une ligne de
métré comme une autre
([`dpgf-export.test.ts`](../../src/lib/estimates/dpgf-export.test.ts) :
« exports a takeoff provision as an ordinary line »). Marquage : à tester.

#### M653-13 — Quantité DPGF non retrouvée sur les plans

Après la première passe, une quantité de la DPGF non retrouvée sur les plans
reste chiffrée, avec un avertissement, et reste modifiable. Une absence de
repérage n'est pas une quantité nulle. La règle est générale.

*Exemple fictif.* La DPGF prévoit 6 robinets d'arrêt ; le plan n'en montre
aucun. La ligne garde 6, avec l'avertissement « non retrouvée sur les plans ».

**État : partiel.** La quantité documentaire reste chiffrée et la ligne sans
métré garde sa référence :
[`takeoff-page-once.test.sql`](../../supabase/tests/database/takeoff-page-once.test.sql)
(« …falls to its DPGF reference, 30: nothing feeds it any more »),
[`takeoff-dpgf-accumulation.test.sql`](../../supabase/tests/database/takeoff-dpgf-accumulation.test.sql),
[`takeoff-protective-quantities.test.sql`](../../supabase/tests/database/takeoff-protective-quantities.test.sql).
Le radar des risques signale « Preuve absente » sur une ligne DPGF sans lien :
[`risk-radar.test.ts`](../../src/lib/takeoff/risk-radar.test.ts). Les écrans disent
« Sans preuve » ou « Aucun métré ne l’alimente : elle tient sa quantité du
DPGF ». Aucun test ne garde ces mentions, et la mention « non retrouvée sur les
plans » n'existe pas : avertissement à l'écran, à tester.

#### M653-18 — Estimation confirmée avant chiffrage

Une quantité absente de toutes les sources peut recevoir une estimation. Elle est
signalée, modifiable, et l'usager doit la confirmer avant qu'elle entre au
chiffrage. Confirmée, elle reste une estimation.

*Exemple fictif.* Aucune pièce ne donne la hauteur d'une colonne. Une hauteur de
12 m est proposée « Hypothèse ». Elle n'entre au devis qu'après « Confirmer
l’inclusion », et la ligne garde sa cause « estimée ».

**État : partiel.**
[`targeted-policy.e2e.ts`](../../e2e/army/takeoff/targeted-policy.e2e.ts)
(TKQ06 : exclue d'abord, incluse sur confirmation, cause `estimated` gardée),
[`quantity-rules.e2e.ts`](../../e2e/army/takeoff/quantity-rules.e2e.ts) (TKR07,
TKR08),
[`takeoff-hypothesis-preselection.test.sql`](../../supabase/tests/database/takeoff-hypothesis-preselection.test.sql).
Une inconnue n'est jamais remplacée par zéro :
[`item-answers.test.ts`](../../src/lib/takeoff/item-answers.test.ts),
[`dpgf-quantity-policy.test.ts`](../../src/lib/takeoff/dpgf-quantity-policy.test.ts).
Reste à écrire : une quantité introuvable dans une lecture par postes reste
« non trouvée », et aucune estimation n'est proposée. L'usager doit saisir une
valeur ; une estimation n'arrive que si l'analyse en demande une.

#### M653-19 — Révision qui remplace un plan

Une nouvelle version d'un plan remplace les quantités du même périmètre. Ne
jamais additionner les deux versions. Garder l'historique. Recalculer les postes
dépendants, dont le calorifuge et le supportage. Proposer une courte synthèse des
changements notables ; une ou deux captures restent une piste.

*Exemple fictif.* L'indice B d'un plan de zone remplace l'indice A. Le devis
passe de 4 à 5 robinets d'arrêt, pas à 9 ; l'indice A reste dans l'historique.

**État : partiel.** Remplacement, non-addition, historique et synthèse sont
prouvés : [`page-once.e2e.ts`](../../e2e/army/takeoff/page-once.e2e.ts) (TKD02 :
« Robinet d'arrêt : 4 → 5 (+1) »),
[`takeoff-page-once.test.sql`](../../supabase/tests/database/takeoff-page-once.test.sql),
[`page-contributions.test.ts`](../../src/lib/takeoff/page-contributions.test.ts)
avec son jumeau
[`takeoff-page-contributions-twin.test.sql`](../../supabase/tests/database/takeoff-page-contributions-twin.test.sql),
[`plan-revisions.test.ts`](../../src/lib/takeoff/rules/plan-revisions.test.ts).
Le recalcul des postes dépendants est à écrire : le produit n'a pas de quantité
dérivée de calorifuge ni de supportage.

### 5. Approvisionnement

Hors du premier devis. Les conditionnements et les quantités d'achat relèveront
d'une future sortie de matériel (M653-12).

#### M653-12 — Pas de conditionnement d'achat dans le devis

Ne pas appliquer les conditionnements d'achat au premier devis.

*Exemple validé.* Un besoin de 13 m de tube vendu en barres de 6 m reste 13 m,
jamais 18 m.

**État : à écrire.** Le code n'applique pas de conditionnement au devis : un
prix à la barre est converti en prix au mètre
([`supplier-offer-purchase-unit.test.ts`](../../src/lib/estimates/supplier-offer-purchase-unit.test.ts)),
et l'arrondi au conditionnement n'existe que dans les demandes de matériel, au
clic de l'usager
([`usual-packaging.test.ts`](../../src/lib/material-requests/usual-packaging.test.ts)).
Aucun test n'envoie au devis un article vendu en barres. Et l'objectif
« Préparer les achats » peut faire entrer un conditionnement dans une quantité
(voir M653-08). Preuve : à tester.

## Contre-lecture

Un second lecteur a cherché, à partir du seul énoncé de chaque règle et sans lire
ce document, les tests qui la prouvent. Résultat du 3 décembre 2026 :

- **M653-14 confirmée « appliqué »** : il retrouve [`measure.test.ts`](../../src/lib/takeoff/vectors/measure.test.ts).
- **Trois lignes reclassées « partiel »**, la part non prouvée passant « à
  écrire » :
  - M653-07 : rien n'impose le calorifuge séparé dans une lecture par le modèle ;
  - M653-08 : l'objectif « Préparer les achats » peut mettre des pertes dans les
    quantités ;
  - M653-18 : aucune estimation n'est proposée quand une quantité manque partout.
- **Mêmes états** pour M653-01, -02, -03, -05, -09, -11, -13, -15 et -19, avec
  les mêmes écarts : DPGF transmise au modèle en extraction libre, arrondi
  appliqué à toute longueur, numérotation du client perdue à l'export. Depuis
  cette contre-lecture, l'écart de M653-02 est levé : aucune lecture ne reçoit
  plus la DPGF (TI-775).
- **Classement différent sans effet sur la preuve** : il classe M653-06, -10,
  -16 et -17 « à écrire ». Ce document les garde « hors produit », comme le
  demande TI-654 pour les kits, le supportage et les conversions de calorifuge.
  Les deux lectures concluent « à tester ».
- **Observations du socle**, relues à part : DN et Ø confirmés « appliqué », le
  comptage « à vérifier » confirmé pour les repères texte et vecteurs. La
  déduplication et les documents identiques passent « partiel » : deux plans de
  zone qui se recouvrent et deux copies d'un plan dans une même analyse sont
  signalés, pas bloqués.

## Correspondance avec la matrice d'origine

La description d'origine de TI-654 proposait un socle de huit principes et une
matrice de douze vérifications. Chaque ligne y reçoit la règle qui la porte, son
état et sa preuve.

### Socle transversal

| Principe | Règle | État | Preuve |
| --- | --- | --- | --- |
| Trois dimensions : preuve, nature de quantité, approbation ; « estimé et approuvé » n'est pas « mesuré » | M653-02, M653-18 | Appliqué | TKQ06 dans [`targeted-policy.e2e.ts`](../../e2e/army/takeoff/targeted-policy.e2e.ts) |
| Traçabilité par occurrence physique | M653-02 (provenance) | Partiel | [`dpgf-import.e2e.ts`](../../e2e/army/critical/dpgf-import.e2e.ts) ; cellule et formule : à tester |
| Identité stable et déduplication | Observation non validée (reprise de TI-658 et TI-681) | Partiel : page relue comptée une fois ; zones superposées signalées seulement | [`takeoff-page-once.test.sql`](../../supabase/tests/database/takeoff-page-once.test.sql), TKR01 dans [`quantity-rules.e2e.ts`](../../e2e/army/takeoff/quantity-rules.e2e.ts) |
| Relations tronçon, raccord, organe, isolant, appui, article | M653-04, M653-06, M653-07, M653-10 | Hors produit, sauf le calorifuge séparé | [`items.test.ts`](../../src/lib/takeoff/vectors/items.test.ts) |
| Révisions versionnées, non additionnées | M653-19 | Partiel | TKD02 dans [`page-once.e2e.ts`](../../e2e/army/takeoff/page-once.e2e.ts) |
| Chaîne de transformation explicite | M653-08, M653-11, M653-12, M653-14 | Partiel | TKQ01, FO53410 |
| Inconnue n'est pas zéro | M653-18 | Appliqué | [`item-answers.test.ts`](../../src/lib/takeoff/item-answers.test.ts) |
| Formule mémorisée n'est pas un recalcul | Observation non validée | À écrire | À tester |
| Le texte et les vecteurs ne valident pas seuls | Observation non validée (défaut 12 de TI-702) | Appliqué aux repères texte et vecteurs ; un comptage du modèle de vision arrive présélectionné | [`count-marks.test.ts`](../../src/lib/takeoff/count-marks.test.ts), [`takeoff-count-marks.test.sql`](../../supabase/tests/database/takeoff-count-marks.test.sql) |

### Matrice de vérification

| Vérification | Règle | État | Cas test |
| --- | --- | --- | --- |
| Une occurrence vue en plan, coupe et 3D : pas de doublon | Observation non validée | Partiel : zones 2D signalées, non bloquantes ; 3D hors produit | TKR01, TKR02 |
| Deux documents identiques : pas de double preuve | Observation non validée | Partiel : un même plan n'entre qu'une fois au devis ; deux copies dans une même analyse sont seulement signalées ; « pas de double preuve » à tester | [`takeoff-single-reading-per-page.test.sql`](../../supabase/tests/database/takeoff-single-reading-per-page.test.sql), [`page-contributions.test.ts`](../../src/lib/takeoff/page-contributions.test.ts) |
| Révision avec niveau ajouté ou réseau exclu : recalcul, pas d'addition | M653-19 | Partiel | TKD02 ; recalcul des dépendances : à tester |
| Option, variante, kit, élément complémentaire : pas de double achat | M653-06 | Hors produit | À tester |
| Cellule vide, zéro, formule sans valeur mémorisée : états distincts | Observation non validée | À écrire | À tester |
| Brut → net → réserve → arrondi → conditionnement | M653-08, M653-11, M653-12 | Partiel | TKQ01, FO53410 ; conditionnement hors premier devis |
| Transfert entre lots, support mutualisé, isolant associé | M653-07, M653-10 | Hors produit, sauf l'isolant séparé | [`items.test.ts`](../../src/lib/takeoff/vectors/items.test.ts) |
| PVC : continuité plausible, longueur ou diamètre non prouvés | Observation non validée | Partiel | [`doubts.test.ts`](../../src/lib/takeoff/vectors/doubts.test.ts) |
| Calorifuge : conversions justifiées, pas de « pixels retirés » | M653-15, M653-16 | Hors produit ; mesure à l'axe appliquée | [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts) |
| Supportage : changement de périmètre, débit matière, traits de scie | M653-10 | Hors produit | À tester |
| Robinetterie : fiche technique lue à l'œil, inclusions explicites | M653-06 | Hors produit | À tester |
| Inox : DN, Ø, nuance et assemblage non confondus | Observation non validée (défaut 19 de TI-702) | Partiel : DN et Ø appliqués | [`printed-size.test.ts`](../../src/lib/takeoff/rules/printed-size.test.ts) |

## Registre des cas tests

Les cas viennent des campagnes de novembre et du 1er décembre 2026. Chacun est
écrit de façon générique. Les rapports cités sont le
[tableau des planches fictives](../testing/takeoff-fictional-plans.md), les
[mesures à la version 1](regles-metre.md#mesures-à-la-version-1) et le tableau
de [TI-747](https://linear.app/ti-max/issue/TI-747) ; les sorties brutes du
banc ne sont pas dans le dépôt.

| Cas | Énoncé générique | Attendu | Règle | État | Preuve |
| --- | --- | --- | --- | --- | --- |
| C1 | Une conduite dessinée par deux tracés : contour et intérieur | Une occurrence, une longueur, celle de l'axe | Observation (une occurrence) | Exécuté | [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts) sur `d-plan-73` : « counts once, at its axis, a pipe drawn as a closed outline over a filled polygon (TI-751) » ; rapport : 46,37 m lus pour 35,51 m avant TI-751 |
| C2 | Un siphon reçoit le diamètre de la conduite voisine | Le diamètre reste à la conduite ; l'organe n'en reçoit pas | Observation (propriété attribuée au mauvais objet) | Proposé | À tester. La cause est consignée sans doute qui la porte ([mesures à la version 1](regles-metre.md#mesures-à-la-version-1)) |
| C3 | Un réseau hors liste, l'eau mitigée, figure en légende et sur le plan | « À revoir », jamais une famille forcée | Observation (abstention sur un réseau inconnu) | Exécuté | [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts) sur `d-plan-76` : « leaves a network outside the list « à revoir »… » |
| C4 | Une barre d'échelle graduée ; une page à deux échelles | Pas de mètres sans échelle vérifiée ; chaque vue à son échelle | Observation (échelle vérifiée) | Exécuté | [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts) sur `d-plan-72` et `d-plan-75` ; [`scale-regions.test.ts`](../../src/lib/takeoff/vectors/scale-regions.test.ts) : « withholds metres when two explicit scales cannot be assigned to views… » ; [`measure.test.ts`](../../src/lib/takeoff/vectors/measure.test.ts) : « gives no length on a page whose scale is not verified… » |
| C5 | Une page numérisée | La mesure vectorielle s'abstient ; la sortie est « à confirmer » | Observation (sortie « à confirmer », pas de mesure inventée) | Exécuté pour l'abstention | [`vector-run.test.ts`](../../src/lib/takeoff/bench/vector-run.test.ts) : « gives a raster page no vector item… » ; [`run.test.ts`](../../src/lib/takeoff/bench/count-pins/run.test.ts). Sortie « à confirmer » : à tester |
| C6 | Une page lue au double de la quantité du devis | Le relevé n'est pas réécrit pour coller au devis ; l'écart est signalé | M653-02 | Proposé | À tester. Comportement voisin prouvé : [`dpgf-compare.test.ts`](../../src/lib/takeoff/dpgf-compare.test.ts) (`significant_gap`), [`prompts.test.ts`](../../src/lib/takeoff/prompts.test.ts) |
| C7 | Deux révisions d'un devis : 6 lignes sur 28 diffèrent | Pas d'addition des versions ; pas de bruit de mesure déduit de la comparaison | M653-19 | Proposé | À tester. Le banc refuse un bruit mesuré sur deux indices de plan différents : [`check.test.ts`](../../src/lib/takeoff/bench/check.test.ts) (`not_measured`) |
| C8 | Des exemplaires de légende ; des organes non dessinés | Ni comptés, ni ajoutés d'office | M654-01 (l'habitude ne fournit pas de quantité) | Exécuté pour la légende ; proposé pour les organes non dessinés | [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts) (témoin, aucune clé inventée) ; [`fiction.test.ts`](../../src/lib/takeoff/bench/count-pins/fiction.test.ts) : « keeps installed occurrences and excludes samples… ». Organes non dessinés : à tester |
| C9 | Une teinte pâle d'un réseau, sans convention connue | Hors réseau tant que la convention est inconnue | Défaut 30 de TI-702 | Exécuté | [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts) sur `d-plan-77` : « keeps the existing cold-water pipe in a lighter tint for review… (TI-754) » ; [`measure.test.ts`](../../src/lib/takeoff/vectors/measure.test.ts) : « …leaving an independent tint unclassified » |
| C10 | Un poste de deux tronçons de 2,2 m | Un seul arrondi au mètre supérieur : 5 m, pas 6 m | M653-11 | Exécuté | TKQ01 dans [`targeted-policy.e2e.ts`](../../e2e/army/takeoff/targeted-policy.e2e.ts) ; [`takeoff-dpgf-accumulation.test.sql`](../../supabase/tests/database/takeoff-dpgf-accumulation.test.sql) |
| C11 à C35 | Les 25 cas tests de la collecte du 20 octobre 2026 | — | — | Énoncé d'origine manquant | La question est posée au responsable métier (ci-dessous) |

Aucun cas n'est seulement « exécutable » : chaque planche fictive qui rejoue un
cas a déjà son test. C2, C6, C7 et les organes non dessinés de C8 attendent une
planche.

## Par lot : pratiques et contre-exemples

Ces listes viennent de la collecte d'octobre. Seules les mentions « M653 » sont
validées ; le reste est une observation.

| Lot | À faire | À éviter |
| --- | --- | --- |
| Inox | Garder la désignation écrite du plan ; DN et Ø extérieur distincts (appliqué) ; réseau aller-retour compté en deux tubes (M653-10, hors produit) | Rapprocher une ligne par sa seule position ; convertir « 20/22 » en « DN 22 » |
| Robinetterie | Kit métier : organe, brides ou unions, boulonnerie (M653-06, hors produit) | Compter les brides dans le kit et dans le ratio du tube ; prêter une propriété de la fiche technique à la mauvaise partie |
| PVC | Classer le réseau par sa fonction avant ses caractéristiques ; une évacuation simple se supporte tube par tube (M653-10) | Déduire un diamètre ou une longueur d'une continuité probable de colonne |
| Calorifuge | Poste séparé (M653-07, appliqué) ; unité selon l'isolant et le client (M653-15) ; surface au périmètre extérieur de l'isolant (M653-16) | Arrondir les m² au supérieur par principe (M653-11) ; mesurer une longueur nette en retirant des pixels |
| Supportage | Bases modifiables par groupe de tubes (M653-10, hors produit) | Déduire un nombre d'appuis d'un écart documentaire ; imposer un entraxe d'un chantier à tous ; oublier de recalculer après un changement de périmètre (M653-19) |

## Revue humaine et anti-patterns

| Anti-pattern | Risque | Garde-fou |
| --- | --- | --- |
| Lire la DPGF avant de mesurer | Le métré cherche les postes attendus et retrouve leurs quantités | M653-02 : aucune lecture ne reçoit la DPGF (extraction libre, lecture par postes, nouvelle mesure d'un poste) |
| Réécrire le relevé pour coller au devis | L'écart disparaît, l'erreur aussi | M653-02 : le lecteur ne reçoit ni quantité ni prix du devis, et l'écart se calcule après la lecture ; C6, à rejouer |
| Additionner deux révisions | Quantités doublées | M653-19, C7 |
| Remplacer une inconnue par zéro | Un poste disparaît du prix | M653-18 |
| Retenir une estimation sans confirmation | Une hypothèse passe pour une mesure | M653-18 |
| Arrondir chaque tronçon | Surplus cumulé (2,2 + 2,2 → 6 m) | M653-11, C10 |
| Arrondir tout au supérieur | Surcoût sur les postes coûteux | M653-11 |
| Appliquer le conditionnement au devis | 13 m deviennent 18 m | M653-12 |
| Compter par habitude | Un organe non dessiné entre au devis | M654-01, C8 |
| Compter une teinte inconnue | De l'existant entre au métré | C9 |

Une revue humaine reste exigée pour une estimation (M653-18), un écart de plus
de 1 % avec la référence ([quantités de référence](quantites-reference-metre.md)),
un comptage lu sur le plan et une teinte ou un symbole sans convention.

## Ressources

| Ressource | Usage |
| --- | --- |
| [Jeu de plans fictifs](../testing/takeoff-fictional-plans.md) et son générateur | À réutiliser : chaque nouveau cas y gagne une planche |
| [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts) | À réutiliser : un cas exécuté y garde sa lecture |
| Scripts, coordonnées et réserves d'un chantier réel | À exclure du dépôt ; à adapter seulement après vérification de leur origine et de leur périmètre |
| Retours bruts de la collecte d'octobre | Introuvables ; privés s'ils reviennent |

## Question restante

Pour le responsable métier, transmise par Thanh : « Où sont les cinq retours de
la collecte du 20 octobre et la liste des 25 cas tests ? Dépose-les dans le Drive
partagé, ou dis-nous qu'ils n'existent plus. »

En attendant, le registre part des cas observés. Les symboles « D » et « LM »
restent régis par les défauts de [TI-702](https://linear.app/ti-max/issue/TI-702).
