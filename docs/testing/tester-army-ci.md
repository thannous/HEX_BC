# Reprise d’une exécution CI

## PR en échec

Conserver le premier échec, le run et les SHA de tête et de fusion testés.
Diagnostiquer par un lancement manuel.

- Le diff cause l’échec. Corriger et pousser.
- Incident d’infrastructure ou succès ailleurs au même commit. Joindre la
  preuve à la PR et lancer `gh run rerun <run-id> --failed` sur son run.
- Échec aussi sur `main`. Noter la preuve, attendre la correction puis
  fusionner `origin/main` ou lancer `gh stack rebase` puis `gh stack push`
  pour une pile. Une relance rejoue l’ancienne fusion.

## Compilation répétée

Sur une PR interne, chercher `PR build refused` dans le groupe concerné.
Sans archive vérifiée de la fusion, le runner recompile. Comparer sa preuve
avec celle du job `army-build`.

Les références de conception renvoient à la [version historique](https://github.com/thannous/HEX_BC/blob/d9861b5a48b36a49aadf875f03c493ae233cce80/docs/testing/tester-army-ci.md).
