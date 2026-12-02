# Tester MergeOne

TesterArmy est le runner des parcours navigateur. Les contrôles SQL/RLS,
calculs, parseurs, courses et reprises restent dans leurs suites spécialisées.
Les commandes et versions de référence sont dans [package.json](../package.json),
[.nvmrc](../.nvmrc) et [e2e.config.ts](../e2e.config.ts).

## Choisir le contrôle

| Modification | Commande / preuve attendue |
| --- | --- |
| Documentation seule | Cohérence du contenu, liens et `git diff --check` |
| Boucle rapide (niveau 1) | `npm run verify:fast` (`--base <ref>`, `--verbose`) : gardes statiques hors ligne, `next typegen` conditionnel + `typecheck` TS7, ESLint sur fichiers modifiés et `vitest --changed` (`vitest related` sur déclencheurs globaux) |
| Parité locale / PR transverse (niveau 2) | `npm run verify:pr` (ajouter `-- --with-build` en cas de changement de routes, configuration ou bundling Next.js) |
| Parcours utilisateur | `npm run e2e:army:local -- --grep '<motif>'` |
| SQL, RLS ou migration | `npm run db:ci:local`, puis parcours affectés ; voir [Supabase](../supabase/README.md) |
| Publication préparée | `npm run check:release` (`check-quality.mjs --strict-audit` puis `verify:production`) ; cela ne déploie rien |
| Régression de performance | [Mesures navigateur](../docs/testing/tester-army-performance.md) et [budgets SQL](../docs/testing/large-estimate-statement-budget.md) |

En niveau 2 ou pour diagnostiquer un échec de CI, `npm run verify:pr` exécute
`supabase:migrations:git-guard`, les audits de dépendances et de signatures,
l'hygiène du dépôt, les types de base, l'architecture, OpenAPI, le typage
(avec `next typegen` préalable si `src/app/**` ou `next.config.*` a changé sans
`.next/types`), le lint, les gardes Army, Vitest node/jsdom et la couverture
critique. Hors CI, `audit:signatures` réutilise pendant 24 h son reçu
`.next/cache/audit/signatures-verified.json` (`-- --fresh` ou
`MERGEONE_AUDIT_SIGNATURES_FRESH=1` pour re-vérifier) et `audit:dependencies`
aligne sa portée sur la CI PR (bloquant seulement si un fichier déclencheur de
dépendances a changé par rapport à `origin/main` ; `DEPENDENCY_AUDIT_STRICT=1`
ou `-- --strict-audit` force le blocage, `DEPENDENCY_AUDIT_ONLINE=1` exécute
l'audit en avertissement non bloquant). Activer le hook local une fois par clone
(`git config core.hooksPath .githooks`) pour que `scripts/pre-push.mjs` contrôle
sur un instantané propre `git diff --check`, ESLint sur fichiers modifiés,
`check:repository-hygiene`, `supabase:migrations:git-guard` et `typecheck`
conditionnels. Les protections GitHub et leur sélection sont décrites dans le
[guide CI](../docs/testing/tester-army-ci.md).

## Démarrer un parcours local

Pour une session de développement avec quatre comptes persistants, suivre
le [démarrage local de MergeOne](../README.md#démarrer).

Utiliser le Node de `.nvmrc`, un checkout sans `.env` ni variables Supabase/DB
héritées, avec ses dépendances installées dans sa racine. Sur un nouveau worktree,
essayer `clone_deps.sh` du Storage Guard, puis utiliser `npm ci` si aucune
installation ne correspond, et amorcer
`.next/cache/{eslint,typecheck,verify-pr-node-compile,audit}` depuis un checkout
à jour quand c'est possible (`eslint`, `verify-pr-node-compile` et `audit` sont
portables entre worktrees ; `typecheck` est lié au chemin courant) afin d'éviter
un démarrage à froid. Si le checkout de travail utilise un backend partagé,
préparer un worktree de vérification isolé sous `~/Projects/.workspaces/mergeone/`
et laisser les secrets dans le checkout d'origine.

```sh
npx @e2e-dev/web install chromium --with-deps
npm run e2e:army:local -- --grep 'creation persists final French' --app-port 3118
```

Le runner possède sa pile native temporaire, applique les migrations et les
contrôles SQL/RLS, crée le compte et le tenant ARMY, construit l'application,
exécute la sélection et détruit la pile. Docker et un compte distant ne sont
pas nécessaires. Les données de cette pile disparaissent à la fin.
[Développement interactif et reprise](../docs/testing/tester-army-local-development.md).

```sh
# Inventaire uniquement : aucun navigateur ni résultat métier
npm run e2e:army:critical:list
npm run e2e:army:full:list

# Campagnes autonomes, sur leur propre pile locale
npm run e2e:army:ci -- full --app-port 3118
npm run e2e:army:calc-v3
```

Les commandes directes `e2e:army:critical` et `e2e:army:full` n'amorcent pas la
pile. Elles demandent un environnement explicitement préparé, un compte E2E et
`E2E_ALLOWED_SUPABASE_HOST`. Préférer les commandes autonomes ci-dessus pour
une vérification locale. Un environnement partagé requiert son propre périmètre
autorisé de fixtures et d'écritures : sur un hôte distant, les modes qui créent
des affaires (critical, full, development, polish, coverage, performance-affaire)
sont refusés sans `E2E_ARMY_SHARED_WRITE_HOST=<hôte>` posé dans le shell pour ce
lancement, et n'utilisent que le compte E2E désigné (voir `AGENTS.md`). La valeur
lue dans un `.env` est ignorée ; ne pas l'exporter dans un profil de shell ni la
passer par `node --env-file`, qui la rendraient permanente.

Pour un essai partagé autorisé, le compte « ARMY TesterArmy QA » dispose d'un
fichier d'accès dans le dossier privé **MergeOne** du Drive du propriétaire.
Sur chaque poste, le récupérer dans `.private/shared-qa-credentials.json` avec
des permissions réservées à l'utilisateur ; ce chemin est ignoré par Git. Les
secrets GitHub `E2E_LOGIN_EMAIL` et `E2E_LOGIN_PASSWORD` servent aux automatisations
et ne sont pas lisibles pour restaurer un poste. Ne jamais recopier le mot de
passe dans le dépôt ou les preuves. Les campagnes ordinaires continuent à utiliser
leur compte local éphémère.

## Vérifier l’accès au chiffrage en production

Dans GitHub Actions, ouvrir [TesterArmy production QA](https://github.com/thannous/HEX_BC/actions/workflows/e2e-production-qa.yml), puis choisir **Run workflow** sur `main`. La commande équivalente est `gh workflow run e2e-production-qa.yml --repo thannous/HEX_BC --ref main`. Ouvrir l’exécution depuis cette page pour lire son résultat.

`QA_OK` confirme que le compte dédié s’est connecté au site déployé, que son organisation active porte [l’identifiant public du tenant QA](../e2e-production-qa.config.ts), que son rôle courant est `admin` et que le formulaire « Nouveau chiffrage » s’affiche avec ses contrôles actifs. Le formulaire reste vide. Le navigateur ouvre uniquement des lectures sur le site et autorise une seule requête de connexion vers son service d’authentification.

- `QA_SECRETS` indique que la session Actions ne dispose pas des deux secrets. `QA_LOGIN_REJECTED` indique que le formulaire a refusé les identifiants.
- `QA_ORIGIN` ou `QA_LOGIN` indique un écart sur la page ou le flux de connexion. `QA_TENANT`, `QA_ROLE` ou `QA_MEMBERSHIP` indique un écart sur l’organisation, le rôle ou la réponse de vérification.
- `QA_ESTIMATE` indique que le formulaire attendu est indisponible. `QA_RUNNER` signale un échec du lanceur.

Cette vérification ne conserve aucune capture, vidéo, trace, liste de membres ni session. Le statut public est limité au code du résultat.

## Organisation et écriture des parcours

- `army/critical/` : parcours métier et accès ; `army/extended/` : compléments
  métier et composants montés en navigateur.
- `army/takeoff/` : plans, imports et métré ; `army/local/` : recettes dédiées,
  [calcul v3](../docs/testing/tester-army-calc-v3.md), émission et reprises.
- `army/performance/` : mesures ; `fixtures/business/` et
  `fixtures/source-coverage/` : corpus publics fictifs et oracles.

Les assertions exactes portent sur les montants, la persistance, les droits et
les téléchargements. Les mocks de composants n'établissent pas une preuve
SQL/RLS. Un nouveau parcours doit rejoindre une sélection de
`scripts/tester-army/journey-selections.mjs` (les listes que `e2e.config.ts`,
la sélection par impact et le contrôle préalable lisent toutes), une phase de
`scripts/tester-army/calc-v3-phases.ts` ou le registre explicite de
`scripts/tester-army/journey-preflight.mjs`, et une règle de
`scripts/tester-army/army-impact-map.json` s'il fait partie de la suite critical
ou du métré ; son simple ajout au dossier ne garantit pas son exécution.

Les API installées sont documentées dans
`node_modules/e2e/skills/e2e/references/` et `node_modules/e2e/docs/reference/`.
Pour les interceptions, un observateur ou mock appelle `route.fallback()` afin
de conserver les gardes précédents ; `route.continue()` est réservé à la
décision finale des gardes autorisés par `src/test/ci-guardrails.test.ts`.

`npm run e2e` lance seulement le smoke anonyme desktop/mobile, sans compte ni
modèle. Depuis un checkout sans `.env`, fournir explicitement les valeurs
synthétiques utilisées par [la CI smoke](../.github/workflows/e2e-army-smoke.yml) :

```sh
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
NEXT_PUBLIC_SUPABASE_ANON_KEY=army-anonymous-smoke-no-auth npm run e2e
```

Ces valeurs permettent le rendu anonyme ; elles ne donnent aucun accès backend.
Le mobile est un viewport de navigateur. `npm run e2e:army:agent` est optionnel, utilise
le login distinct `npx e2e login openai` et des objectifs bornés suivis
d’assertions exactes. Le pilote et les personas d’exploration utilisent GPT-6.1
Terra (`gpt-6.1-terra`) par défaut pour `agent.act`. `E2E_ARMY_MODEL`
permet de changer ce modèle. L’exploration métier (`npm run e2e:army:explore`)
utilise GPT-6.2 Sol pour `agent.assert`. Le reviewer retrouve une affaire
fictive, ouvre un poste sur son plan et évalue la clarté de la preuve affichée.
Les assertions `expect` vérifient exactement l’identité du poste, la mesure
et la page du plan sans appel au modèle.

### Diagnostiquer la navigation avec e2e Core

Sur le `localhost` d'une application de test déjà lancée, le diagnostic ouvre
la connexion, suit le lien d'inscription, puis revient à la connexion. Il rend
un verdict JSON et ferme son navigateur. Il utilise un navigateur Chromium
local, sans compte MergeOne. Il bloque les service workers et refuse les
requêtes HTTP interceptées qui écrivent ou visent une autre origine.

```sh
npm run --silent e2e:army:core -- --url http://localhost:3118
npm run --silent e2e:army:core -- --url http://localhost:3118 --agent
```

Le premier appel utilise des locators. `--agent` réutilise le login ChatGPT
d'e2e et enregistre ses actions confirmées dans `.e2e/cache/army-core`. Le JSON
indique le mode de replay et le nombre d'appels modèle par navigation.
`--no-cache` force un passage live. `--extract` lit les libellés publics du
formulaire avec le modèle même si la navigation est rejouée. Les verdicts
de qualification viennent des campagnes ci-dessus. [API Core](https://e2e.com/docs/core).

## Lire une preuve

Conserver la commande, la révision et les empreintes des entrées, le build,
l'environnement, les fixtures, la sélection, les résultats et la première
cause d'échec. Les sorties natives restent sous `.e2e/army/` : `manifest.json`,
`report.json`, `results/`, artefacts métier et archive `runs/<date>/`. Les
campagnes autonomes ajoutent leur manifeste dans `.e2e/army/ci/<campagne>/`.
Référencer ces sorties depuis `outputs/` sans recopier les médias.

Les traces actuelles sont des pages `trace.md`, pas des ZIP Playwright. Les
traces authentifiées sont désactivées ; le rapport contient encore des logs
navigateur et URL, que le wrapper expurge avant archivage. Ne jamais publier
les credentials, cookies, sessions, jetons de portail ou payloads privés.

Une collecte, une étape ignorée, un setup en échec ou une source modifiée
pendant la campagne ne prouvent pas le parcours. La boucle de développement
marque ses résultats `qualification: false`. Les anciens rapports retirés de
la documentation courante restent dans l'historique Git ; leurs résultats ne
sont pas des exécutions de la version actuelle.
