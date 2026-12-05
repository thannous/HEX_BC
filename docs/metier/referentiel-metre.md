# Référentiel du métré

Les décisions M653 viennent de [TI-653](https://linear.app/ti-max/issue/TI-653).
La méthode de comptage M654-01 vient de
[TI-654](https://linear.app/ti-max/issue/TI-654). Les observations ci-dessous
restent à valider par le métier. Pour qualifier un cas, utiliser des
[plans fictifs](../testing/takeoff-fictional-plans.md). Les plans, classeurs et
retours bruts de chantier restent hors du dépôt.

## Preuve

La première passe doit rester indépendante de la DPGF (M653-02). Lire la
référence avant de mesurer pousse à retrouver les postes et quantités attendus.
Réécrire le relevé pour le faire coïncider avec la référence masque l'écart et
l'erreur qu'il peut signaler.

Du CCTP, la première passe ne reçoit que la prescription technique : matériau,
diamètre, règle de pose (décision du 4 décembre 2026). Un passage qui porte une
quantité prévue, un prix ou un forfait reste dans le dossier pour la
comparaison. Dans le doute il reste aussi : le lecteur peut perdre du contexte,
jamais recevoir une quantité attendue. « PVC DN 40 » part, « prévoir 120 m »
reste. Voir [ce qu'une lecture de plan reçoit](regles-metre.md).

C6 est rejoué par
[`poste-comparaison-dpgf.e2e.ts`](../../e2e/army/takeoff/poste-comparaison-dpgf.e2e.ts) :
rien de ce que reçoit le lecteur ne porte la quantité DPGF, le relevé reste à côté
de la quantité prévue et de son écart, et un nouveau mapping du même import fait
à l'écran déplace l'écart sans toucher au relevé. La préparation signale sous une
réserve qu'elle n'est pas transmise au lecteur, depuis la règle de
[`plan-reading-inputs.ts`](../../src/lib/takeoff/plan-reading-inputs.ts).

### Contrôles à couvrir

- Garder le premier relevé indépendant des quantités, prix et forfaits contenus dans le libellé de poste ou le périmètre venu du brief.
- Dire au chiffreur, après une confirmation ou une commande de plans par un membre, qu'un CCTP n'a pas été transmis faute de texte et combien de ses passages sont restés au dossier.
- Garder l'origine d'un périmètre proposé pendant le cadrage et accepté par le membre.

## Décompte

Pour les panoplies et les éléments denses, partir du plan puis croiser
synoptiques, carnets de détails et schémas de principe (M654-01). L'habitude
aide à formuler une question sur un organe important qui semble manquer.

Mesurer la tuyauterie courante à l'axe. L'encombrement des coudes et des tés
est compris dans le ratio au mètre (M653-14). Réserver les arbitrages ligne
par ligne aux pièces coûteuses et aux écarts importants (M653-05).

### Contrôles à couvrir

- Croiser le plan et ses détails pour le comptage, sans ajouter les organes que la pratique seule laisse supposer (M654-01, C8).
- Laisser le comptage proposé au chiffreur sans remplacer d'office le ratio de raccords (M653-05).
- Chiffrer la robinetterie avec ses accessoires de montage en kit, en excluant du ratio du tube les accessoires déjà compris dans le kit (M653-06).
- Dans une lecture par le modèle, garder le calorifuge sur un poste distinct du tube (M653-07).

## Transformations

L'unité du calorifuge dépend de l'isolant, du chiffreur et du client
(M653-15). Le manchon souple se chiffre par exemple au mètre linéaire et
la laine de roche au mètre carré. Les surfaces forfaitaires par organe
relèvent d'une pratique personnelle, et leurs valeurs restent à définir
(M653-17). Les ratios de raccords et de supportage restent à fixer (M653-04).

### Contrôles à couvrir

- Inclure les raccords courants et le supportage dans le prix au mètre de la tuyauterie courante (M653-04).
- Écarter du devis toute majoration de quantité due aux pertes d'achat, y compris si elle vient de l'objectif « Préparer les achats » (M653-08).
- Réserver les pertes aux tubes et distinguer la provision de transport de la provision de pertes (M653-08, M653-09).
- Calculer le supportage sur deux tubes pour un aller-retour, sur un tube pour une évacuation PVC simple et selon un regroupement modifiable pour un support commun (M653-10).
- Garder les décimales d'un poste coûteux ou en très petite quantité en limitant l'arrondi au mètre supérieur à la tuyauterie courante (M653-11).
- Laisser choisir l'unité de mesure du calorifuge (M653-15).
- Calculer la surface de calorifuge au périmètre extérieur de l'isolant, épaisseur comprise (M653-16).
- Prévoir les surfaces forfaitaires de calorifuge par organe dans le profil du chiffreur (M653-17).

## Validation

Une absence de repérage sur le plan ne prouve pas une quantité nulle
(M653-13). La validation d'une estimation en autorise le chiffrage et
la quantité garde sa nature d'hypothèse (M653-18). Pour la comparaison des
quantités, voir [Quantités de référence et métré](quantites-reference-metre.md).

### Contrôles à couvrir

- Respecter la trame du client à l'export Excel de la DPGF (M653-01).
- Ajouter les ouvrages relevés hors DPGF dans la trame en les distinguant visuellement des lignes client (M653-03).
- Avertir le chiffreur lorsqu'une quantité retenue de la DPGF n'a pas été retrouvée sur les plans (M653-13).
- Permettre une estimation explicite, modifiable et soumise à confirmation lorsqu'une lecture par postes ne trouve la quantité dans aucune source (M653-18).
- Recalculer les postes dépendants, dont le calorifuge et le supportage, après remplacement du plan de leur périmètre (M653-19).

## Approvisionnement

Le premier devis chiffre le besoin. La sortie de matériel porte les quantités
à commander (M653-12).

### Contrôle à couvrir

- Vérifier à l'écriture du devis qu'un besoin de 13 m vendu en barres de 6 m reste chiffré sur 13 m, même après préparation des achats (M653-12).

## Observations à valider

L'œil du métreur valide les repères du texte et du dessin. Une teinte ou un
symbole sans convention demande une relecture. Une continuité plausible de
colonne PVC ou le diamètre d'un voisin ne prouvent ni le diamètre ni la
longueur. En inox, garder la désignation écrite du plan. En PVC, classer
d'abord par fonction. En supportage, l'entraxe d'un chantier ne vaut pas pour
tous les chantiers. Les symboles « D » et « LM » restent régis par
[TI-702](https://linear.app/ti-max/issue/TI-702).

### Contrôles à couvrir

- Garder la source, la révision, la page et les coordonnées de l'occurrence, ou l'onglet, la cellule, la formule et la valeur mémorisée pour un classeur.
- Dans un classeur, distinguer la cellule vide, le zéro et la formule sans valeur mémorisée.
- Éviter la double preuve issue de copies du même document ou de vues qui se recouvrent.
- Attribuer une cote à son organe plutôt qu'à l'organe voisin (C2).
- Laisser à confirmer la sortie d'une lecture vectorielle qui s'abstient sur une page numérisée (C5).
- Vérifier que la comparaison de deux révisions n'attribue pas leurs différences à du bruit de mesure (C7).

## Cas de la collecte

La qualification des 25 cas de la collecte d'octobre attend leurs énoncés
d'origine. Demander au responsable métier de déposer les retours et la liste
des cas dans le Drive partagé, ou de confirmer qu'ils sont indisponibles.
