# Reprise d’une exécution CI

## PR en échec

Conserver le run initial et les deux SHA. Diagnostiquer avant de relancer.

- Corriger le diff et pousser.
- Incident ou succès ailleurs au même SHA, joindre la preuve puis lancer
  `gh run rerun <run-id> --failed`.
- Échec aussi sur `main`, garder la preuve puis intégrer `origin/main` corrigé
  ou lancer `gh stack rebase` puis `gh stack push` pour une pile.

## Compilation répétée

Chercher `PR build refused`.
`Verified main advance` confirme le parent testé si `main` a avancé.
Sans archive vérifiée, le groupe recompile.

Node exige SHA-256 et `.nvmrc`, sinon repli sur `setup-node`.
En PR, dépendances, services sans Studio ni Analytics et Turbopack se
restaurent en parallèle avec repli. OpenAPI et Next précèdent performance,
PDF et Word.

Calc attend la qualification et le plan de `Army PR scope`.
`parallelCases` indique deux navigateurs. Preuves et vérificateur arrivent
ensemble, sinon réinstallation de Node et collecte séparée.

## Preuves partagées

Garder **toute la phase**. Pour `critical` ou `full` réussis,
`archiveCopies` compte les fichiers partagés. Vérifier chaque SHA-256 dans
`runs/<date>/` puis, si le fichier manque, à la racine de la phase.
Les lots en échec et les archives sources restent complets.

## Matrice RLS

Les piles de PR déléguées laissent pgTAP et son classeur à `rls-matrix`.

`DB_CI_PARALLEL_PGTAP=1 npm run db:ci:local` répartit pgTAP sur trois piles
isolées, une par défaut. Plafonds, RLS et intégration suivent leur succès.

[Version historique](https://github.com/thannous/HEX_BC/blob/d9861b5a48b36a49aadf875f03c493ae233cce80/docs/testing/tester-army-ci.md)
