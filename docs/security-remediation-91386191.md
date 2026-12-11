# Remédiation sécurité — scan 91386191-6320-4d8c-83c2-a51fbfba12b1

La version archivée dans Git contient les dispositions et les preuves de qualification datées.

```sh
git show d709f32f453cf8d20519012261ecda008f9c1f94:docs/security-remediation-91386191.md
```

La protection effective de la branche et de l'environnement staging dépend de la configuration GitHub distante. Avant un déploiement sur un environnement qui n'aurait enregistré qu'une moitié d'un ancien doublon de migration, contrôler son schéma.

## Compatibilité des dépendances

Les adaptateurs maintiennent les anciennes API avec les versions corrigées. Les comparaisons portent sur les entrées testées. Un déplacement d'un consommateur dans l'arbre npm ou un changement de version demande une revue, car les chemins `file:` dépendent de sa profondeur.

- Retirer `minimatch-v3-api` quand les trois plugins ESLint acceptent une version corrigée de minimatch.
- Retirer l'override d'archiver-utils quand son archiver accepte glob 14.

Veiller à ce que les motifs passés à `file.expand` et aux autres appels directs de glob soient fiables. Le code embarqué par Next échappe à l'audit npm.
