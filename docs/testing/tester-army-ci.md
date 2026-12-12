# Reprise d’une exécution CI

## PR en échec

Garder le premier échec, le run et les SHA de tête et de fusion.
Diagnostiquer par un lancement manuel.

- Diff en cause. Corriger et pousser.
- Incident ou succès ailleurs au même commit. Joindre la preuve à la PR
  et lancer `gh run rerun <run-id> --failed` sur son run.
- Échec aussi sur `main`. Noter la preuve, attendre le correctif puis
  fusionner `origin/main` ou lancer `gh stack rebase` puis `gh stack push`
  pour une pile. Une relance rejoue l’ancienne fusion.

## Compilation répétée

Comparer `PR build refused` du groupe à la preuve de `army-build`.
Si `main` a avancé, `Verified main advance` confirme le premier parent
réellement testé. Sans archive vérifiée, le groupe recompile.
Deux relevés `queued` à 5 s d’intervalle écourtent l’attente.

[Version historique](https://github.com/thannous/HEX_BC/blob/d9861b5a48b36a49aadf875f03c493ae233cce80/docs/testing/tester-army-ci.md)
