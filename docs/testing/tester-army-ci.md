# Reprise d’une exécution CI

## PR en échec

Conserver le run et les SHA. Diagnostiquer avant relance.

- Corriger le diff et pousser.
- Incident ou succès ailleurs au même SHA, joindre la preuve puis lancer
  `gh run rerun <run-id> --failed`.
- Échec aussi sur `main`, garder la preuve puis intégrer `origin/main` corrigé
  ou lancer `gh stack rebase` puis `gh stack push` pour une pile.

## Compilation répétée

Chercher `PR build refused`.
`Verified main advance` confirme le parent testé si `main` a avancé.
Tar avec ou sans zstd. Sans preuve, le groupe recompile.

Node vérifié (SHA-256, `.nvmrc`) ou `setup-node`. En PR, Qualité et Army
chargent modules et Turbopack en parallèle. Army y joint les sources et
les services hors Studio et Analytics. Repli complet.
OpenAPI et Next avant performance, PDF et Word.

Calc attend le plan et la qualification. `parallelCases` indique deux
navigateurs. Première vague Critical + Takeoff 8+6, le reste après la sélection
(plafonds 14 et 10 dans `army-shards.json`).

Les fichiers `chatgpt-local` tournent sur un second build de production, le
runtime local MergeOne (`local-runtime-build.mjs`), fait une fois par
`army-build` et partagé. Absent, le groupe concerné le construit.

`army-shards.json` : remettre `seconds` à jour quand un groupe dépasse les
autres. Des poids périmés avaient doublé le groupe Calc le plus long.
Preuves et vérificateur arrivent ensemble, sinon reprise séparée.

## Preuves partagées

Garder **toute la phase**. Si `critical` ou `full` réussit, `archiveCopies`
compte les fichiers partagés. Vérifier chaque SHA-256 dans `runs/<date>/`
ou, si absent, à la racine de la phase.
Conserver les échecs et les archives sources en entier.

## Matrice RLS

En PR déléguée, `rls-matrix` gère pgTAP et son classeur.

`DB_CI_PARALLEL_PGTAP=1 npm run db:ci:local` répartit pgTAP sur trois piles
isolées, une par défaut. Plafonds, RLS et intégration suivent leur succès.

[Version historique](https://github.com/thannous/HEX_BC/blob/d9861b5a48b36a49aadf875f03c493ae233cce80/docs/testing/tester-army-ci.md)
