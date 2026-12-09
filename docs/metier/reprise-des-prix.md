# Reprise des prix d'un devis de référence

Pour un même client ou une même opération, viser les mêmes prix unitaires
pour les mêmes articles à prestation et conditions comparables. Justifier
chaque différence de PU. Pour un marché passé, retenir la version contractuelle.

## Même client, même prix

Un PU imposé de la référence est repris tel quel. Avec « Reprendre les PU vendus à l'identique », actif par défaut, le PU vendu de la référence est imposé quand les saisies reprises donnent un autre PU dans le nouveau devis.

## Rapprochement

Des cotes seules ne suffisent pas à reconnaître une prestation. Le chiffreur
vérifie à quelle extrémité correspond chaque filetage si la désignation est
ambiguë, ainsi que la position des sorties d'un raccord si la formulation change.

## Arbitrage par l'IA

Le chiffreur peut toujours choisir à la main. Évaluer les choix d'un arbitre
réel sur une affaire réelle, avec le rapprochement établi par un chiffreur
comme référence.

## Contrôles à couvrir

- Refuser une référence modifiée entre sa relecture et l'écriture du lot, sans appliquer de prix au devis.
- Vérifier que le prix repris perd la provenance de transport de l'ancienne offre et qu'une offre retenue ensuite capture ses propres conditions.

## Proposer les prix d'un brouillon

« Proposer les prix » cherche un prix pour les lignes sans prix d'un brouillon au moteur 3, dans le catalogue et
dans les devis envoyés ou acceptés de l'entreprise. Un prix n'est proposé que dans l'unité de la ligne, ou par la
conversion d'une offre. Une cote contraire exclut un article. Une pose seule ne prend que le prix d'une pose seule.
Une source dans une autre devise que le brouillon est écartée. Un devis émis illisible rend la recherche partielle,
et l'écran le dit.

Une fourniture seule ne compte aucune pose : sauf sur une ligne elle-même en fourniture seule, elle n'est jamais
cochée d'office ni par « Tout accepter », et se retient ligne par ligne.

Un prix repris d'un autre devis n'impose pas son PU vendu : le PU vient des coefficients de ce devis. Le PU affiché
est celui que l'enregistrement écrirait, simulé sans écrire. L'impact sur le total HT est montré avant remise et
arrondi. L'application refuse tout le lot si un prix a changé, si une ligne a pris un prix ou si le brouillon a changé.

Les lignes restées sans prix sont regroupées par article (désignation, DN, matériau, unité) pour une consultation
fournisseur, en CSV ou en texte à coller.
