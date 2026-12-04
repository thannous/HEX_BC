# Tester MergeOne

## Choisir le contrôle

| Modification | Preuve attendue |
| --- | --- |
| Documentation seule | Cohérence du contenu, liens et `git diff --check` |
| Boucle rapide | `npm run verify:fast` |
| Changement transverse ou diagnostic CI | `npm run verify:pr`, avec `-- --with-build` pour les routes, la configuration ou le bundling Next.js |
| Parcours utilisateur | Parcours affectés avec `npm run e2e:army:local` |
| SQL, RLS ou migration | `npm run db:ci:local`, puis parcours affectés. Voir [Supabase](../supabase/README.md). |
| Publication préparée | `npm run check:release` |
| Performance | [Mesures navigateur](../docs/testing/tester-army-performance.md) et [budgets SQL](../docs/testing/large-estimate-statement-budget.md) |

Pour interpréter les checks de pull request et de `main`, voir
[TesterArmy en CI](../docs/testing/tester-army-ci.md).

## Démarrer un parcours local

Utiliser la [pile locale jetable](../docs/testing/tester-army-local-development.md)
pour les parcours, et le [démarrage local de MergeOne](../README.md#démarrer)
pour une session de développement persistante. Si le checkout utilise un backend
partagé, préparer un worktree de vérification isolé et laisser les secrets dans
leur checkout d’origine.

Pour un essai partagé autorisé, utiliser les fixtures et écritures permises
avec le compte et le tenant « ARMY TesterArmy QA ». Fournir
`E2E_ARMY_SHARED_WRITE_HOST=<hôte>` dans le shell de cette seule invocation.
Récupérer le fichier d’accès dans le dossier privé **MergeOne** du Drive du
propriétaire et le placer dans `.private/shared-qa-credentials.json` avec des
permissions réservées à l’utilisateur. Garder les identifiants hors du dépôt
et des preuves.

## Vérifier l’accès au chiffrage en production

Lancer **Run workflow** sur `main` depuis [TesterArmy production QA](https://github.com/thannous/HEX_BC/actions/workflows/e2e-production-qa.yml),
ou utiliser `gh workflow run e2e-production-qa.yml --repo thannous/HEX_BC --ref main`.
Lire le code de résultat du run et garder les données de session privées.

## Organisation et écriture des parcours

Faire entrer tout nouveau parcours dans une sélection ou une phase qui
l’exécute avec ses prérequis, et vérifier sa portée dans la carte d’impact pour
Critical et le métré. Vérifier les montants, la persistance, les droits et les
téléchargements par assertions exactes. Utiliser une preuve SQL/RLS pour les
droits en base. Voir la [campagne de calcul et d’émission](../docs/testing/tester-army-calc-v3.md).

Utiliser `route.fallback()` dans les observateurs et mocks pour garder les
gardes précédents. Réserver la vision à un objectif borné sur des données
fictives. Vérifier ensuite exactement l’identité du poste, la mesure et la page
du plan.

### Diagnostiquer la navigation avec e2e Core

Utiliser le diagnostic sur le `localhost` d’une application de test déjà
lancée. Le lancer avec `npm run --silent e2e:army:core -- --url http://localhost:3118`.
Pour un essai avec l’agent, utiliser le login e2e distinct
`npx e2e login openai` et ajouter `--agent`.
Pour qualifier, utiliser les campagnes des parcours affectés.

## Lire une preuve

Conserver la commande, la révision, les empreintes des entrées, le build,
l’environnement, les fixtures, la sélection, les résultats et la première
cause d’échec. Référencer les sorties natives depuis `outputs/` sans recopier
les médias. Garder les identifiants, cookies, sessions, jetons de portail et
données privées hors des preuves publiées.

Limiter chaque verdict aux parcours exécutés sur les sources vérifiées.
Indiquer séparément la collecte, un setup en échec, les preuves réutilisées
et les parcours exécutés.
