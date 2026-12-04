# Moteur v3 — décisions et origine des oracles

La conception complète validée le 16 octobre 2026 reste consultable dans Git :

```sh
git show 3df9bc1a797a3a902a20ca47ddc328b263f1226a:docs/audit-independant-2026-10-14/lot2/conception-lot2-moteur-v3.md
```

Les anciennes références `D1` à `D18`, `P-01` à `P-20` et les numéros de sections
absents de cette fiche désignent cette version historique. Une référence dans
une migration appliquée est une trace de conception, pas une consigne de déploiement.

## Décisions durables et implémentation

- Préserver les montants existants et l'offre émise. Les heures par unité permettent à la main-d'œuvre de suivre la quantité sans réinterpréter les heures historiques.
- Conserver l'intention d'origine d'une remise, qu'elle soit exprimée en montant ou en taux.
- Garder le prix unitaire affiché comme base du brut et réconcilier les lignes nettes avec le pied. L'écart d'arrondi avec le classeur d'origine a été accepté pour cette raison.
- Qualifier une offre à zéro avant de l'interpréter comme un prix gratuit et établir le conditionnement d'achat sans l'inférer du libellé.

## 5. Oracle, scénarios et tolérances

Les valeurs de conception se lisent à la révision citée ci-dessus. Leur provenance est conservée dans [D4-extraits.json](../reproductions/d4/D4-extraits.json).

## 10.3 Corpus figé et empreintes

Un attendu ne se régénère pas pour rendre un échec vert. Une évolution voulue
exige l'explication de l'écart et une preuve de préservation des versions émises.
