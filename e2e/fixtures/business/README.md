# Corpus métier fictif public

Les fixtures publiques doivent exclure les noms, valeurs commerciales et
métadonnées d’origine. Elles gardent les formats et volumes utiles à la
recette.

Les oracles financiers sont calculés séparément en rationnels entiers pour
contrôler les arrondis ; le générateur et le moteur contrôlé ne doivent jamais
les réécrire.

Après régénération, vérifier les octets et actualiser les empreintes des
fixtures livrées. Un changement de corpus invalide les preuves de performance
de l’ancien corpus.

## Génération et vérification

Utiliser le runtime documentaire de Codex pour l’export XLSX et vérifier avec
les parseurs de l’application. Depuis la racine du dépôt :

```sh
ARTIFACT_TOOL_NODE_MODULES=/path/to/runtime/node_modules /path/to/runtime/node e2e/fixtures/business/generate.mjs
node --import tsx e2e/fixtures/business/verify.ts
```

## Corpus privé explicite

Pour une recette autorisée sur les [originaux](../../../docs/prd_file/README.md),
partir d’une copie QA locale possédée sans fichier `.env`. Sélectionner
explicitement le corpus et sa racine :

```sh
E2E_BUSINESS_CORPUS=private E2E_BUSINESS_PRIVATE_ROOT=/absolute/private/originals npm run e2e:army:local -- --grep 'IO01|IO03|V3E20|LEGCAT02'
```

Rejouer les oracles privés d’origine avant de réutiliser leurs résultats.
Garder les rapports de cette recette hors des artefacts publics.
