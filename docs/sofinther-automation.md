# Prix Sofinther

Utiliser un compte fournisseur autorisé. La compatibilité du [script de prix](../scripts/sofinther-prices.ts) dépend du portail.

## Configuration et exécution

Après installation des dépendances, installer le navigateur de la version Playwright du script avec `npx playwright install chromium`. Celui de TesterArmy peut appartenir à une autre version.
Fournir `SOFINTHER_EMAIL` et `SOFINTHER_PASSWORD` dans l'environnement. Garder les identifiants et les tarifs négociés privés.

```bash
npm run prices:sofinther -- --refs "REF001,REF002" --output outputs/sofinther/prices.csv
```

## Sortie

Le CSV doit rester importable depuis une liste plate de références et distinguer prix trouvés, références absentes et erreurs.
Avant import, relire les statuts, références, unités et prix et vérifier leur correspondance avec le dossier.
