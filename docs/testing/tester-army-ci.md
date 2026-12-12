# Reprise d’une exécution CI

## PR en échec

Garder l’échec initial, le run et les deux SHA. Diagnostiquer manuellement.

- Corriger le diff en cause et pousser.
- Si incident ou succès ailleurs au même SHA, joindre la preuve et lancer
  `gh run rerun <run-id> --failed`.
- Si `main` échoue aussi, garder la preuve. Après correction, fusionner
  `origin/main` ou lancer `gh stack rebase` puis `gh stack push` pour une pile.

## Compilation répétée

Vérifier si `army-build` a publié à temps, puis comparer sa preuve à
`PR build refused`.
`Verified main advance` confirme le parent testé si `main` a avancé.
Sans archive vérifiée, le groupe recompile.

## Matrice RLS

`DB_CI_PARALLEL_PGTAP=1 npm run db:ci:local` répartit pgTAP sur trois
piles isolées. Plafonds, RLS et intégration suivent leur succès.
En local, une pile par défaut.

[Version historique](https://github.com/thannous/HEX_BC/blob/d9861b5a48b36a49aadf875f03c493ae233cce80/docs/testing/tester-army-ci.md)
