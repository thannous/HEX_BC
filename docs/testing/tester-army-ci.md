# Reprise d’une exécution CI

## Check rouge sur une pull request

Retenir le premier échec, le run, le SHA de tête et celui du commit de fusion
testé. Diagnostiquer à part par un lancement manuel.

- Si le parcours échoue avec le diff et passe sans lui, corriger puis pousser.
- Si l’infrastructure est en cause ou si le parcours passe ailleurs au même
  commit, joindre la preuve à la PR et exécuter
  `gh run rerun <run-id> --failed` sur le run de PR.
- Si le même parcours est rouge sur `main`, noter la preuve et attendre le
  correctif. Ensuite, fusionner `origin/main` dans une PR autonome ou exécuter
  `gh stack rebase` puis `gh stack push` pour une pile. Une relance rejoue
  l’ancien commit de fusion.

Les références de conception des workflows et des scripts renvoient à la [version historique](https://github.com/thannous/HEX_BC/blob/d9861b5a48b36a49aadf875f03c493ae233cce80/docs/testing/tester-army-ci.md).
