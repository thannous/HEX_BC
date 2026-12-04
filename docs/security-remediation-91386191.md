# Remédiation sécurité — scan 91386191-6320-4d8c-83c2-a51fbfba12b1

La version archivée dans Git contient les dispositions et les preuves de qualification datées.

```sh
git show d709f32f453cf8d20519012261ecda008f9c1f94:docs/security-remediation-91386191.md
```

## Qualification

Avant de classer un constat `fixed`, revalider son applicabilité, sa fermeture et un cas légitime positif, avec des tests ciblés et une revue de contournement.

La protection effective de la branche et de l'environnement staging dépend de la configuration GitHub distante. Avant un déploiement sur un environnement qui n'aurait enregistré qu'une moitié d'un ancien doublon de migration, contrôler son schéma.

## Contrôles à compléter

- L'auto-inscription doit dériver les droits côté serveur et limiter l'adhésion initiale au tenant personnel.
- Le statut et le sceau du devis doivent suivre les transitions autorisées, y compris à la frontière SQL.
- La décision d'approbation doit contrôler la révision examinée et journaliser la transition dans la même transaction.
- La suspension d'un tenant doit fermer les accès attachés à ses memberships, y compris la visibilité des profils.
- Le portail doit conserver le lien entre le jeton, la version et le document PDF lors de la lecture, de la décision et du téléchargement.
- Le plafond de génération IA par tenant doit s'appliquer à l'ensemble des versions.
- La revue et l'import multipart d'un PDF DPGF doivent appliquer le même budget d'extraction.
- Des ajouts concurrents de fichiers doivent respecter le budget cumulé du jeu de plans.
- La [régression de mise à niveau](../supabase/tests/database/devis-storage-isolation.test.sql) doit rejouer le SQL exact de la [migration](../supabase/migrations/20261113195311_drop_broad_devis_storage_policies.sql).

## Compatibilité des dépendances

Les adaptateurs maintiennent les anciennes API avec les versions corrigées. Les comparaisons portent sur les entrées testées. Un déplacement d'un consommateur dans l'arbre npm ou un changement de version demande une revue, car les chemins `file:` dépendent de sa profondeur.

- Retirer `minimatch-v3-api` quand les trois plugins ESLint acceptent une version corrigée de minimatch.
- Retirer `glob-v7-api` quand ExcelJS ne passe plus par rimraf 2 et fstream.
- Retirer l'override d'archiver-utils quand son archiver accepte glob 14.

Veiller à ce que les motifs passés à `file.expand` et aux autres appels directs de glob soient fiables. Le code embarqué par Next échappe à l'audit npm.

Si un recalcul du lock fait résoudre minimatch directement aux plugins ESLint, déplacer dans [package-lock.json](../package-lock.json) chaque entrée qui les capte vers le `node_modules` propre à chacun de ses autres consommateurs. Réinstaller les dépendances et vérifier la résolution.

```sh
npm install
npm run test:ci:node -- src/test/minimatch-compat.test.ts
```
