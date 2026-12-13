# Reprise d’une exécution CI

## PR en échec

Conserver le run initial et les deux SHA. Diagnostiquer avant de relancer.

- Corriger le diff et pousser.
- Incident ou succès ailleurs au même SHA, joindre la preuve puis lancer
  `gh run rerun <run-id> --failed`.
- Échec aussi sur `main`, garder la preuve puis intégrer `origin/main` corrigé
  ou lancer `gh stack rebase` puis `gh stack push` pour une pile.

## Compilation répétée

Comparer la publication de `army-build` à `PR build refused`.
`Verified main advance` confirme le parent testé si `main` a avancé.
Sans archive vérifiée, le groupe recompile.

Pour une PR interne, relever les durées de la pile vide et des cinq commandes
dans `TesterArmy build`. La pile démarre pendant la restauration de Turbopack.
OpenAPI et Next tournent ensemble, puis performance, PDF et Word.
Ne pas additionner ces durées. Seule la qualification indépendante permet de
reprendre les verdicts d’un brouillon.

`parallelCases` indique si deux navigateurs peuvent se partager un fichier
après vérification des empreintes.

## Preuves partagées

Conserver **toute la phase**. Pour un lot réussi de `critical` ou `full`,
`archiveCopies` compte les fichiers partagés. Vérifier chaque SHA-256 dans
`runs/<date>/` puis, si le fichier manque, à la racine de la phase.
Les lots en échec et les archives sources restent complets.

## Matrice RLS

`DB_CI_PARALLEL_PGTAP=1 npm run db:ci:local` répartit pgTAP sur trois piles
isolées, une par défaut. Plafonds, RLS et intégration suivent leur succès.

[Version historique](https://github.com/thannous/HEX_BC/blob/d9861b5a48b36a49aadf875f03c493ae233cce80/docs/testing/tester-army-ci.md)
