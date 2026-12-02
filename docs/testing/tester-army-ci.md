# TesterArmy en CI

Les workflows et les fichiers de sélection sont la source des protections
actuelles. Ce guide décrit leur rôle ; il n'atteste aucun résultat distant.
Pour exécuter un parcours, commencer par [le guide des tests](../../e2e/README.md).

## Mettre à jour e2e

Épingler ensemble le runner `e2e`, le Core qu'il résout et le moteur Web selon
leurs versions compatibles. Le contrôle des dépendances confirme que le runner
et le moteur partagent le Core racine. Après `npm ci`, comparer les listes
Critical et Full, lancer le smoke des deux viewports et qualifier les parcours
touchés sur la pile locale. Le pilote Core se vérifie séparément.

Depuis e2e 0.26, un matcher `.not` réussit dès que sa condition est satisfaite.
Pour une transition asynchrone, attendre l'état positif qui prouve son
achèvement avant de vérifier ce qui doit disparaître.
[Notes de la version 0.26.0](https://github.com/e2e-inc/e2e/releases/tag/e2e@0.26.0).

Le smoke exécute deux partitions natives dans le même job et publie le rapport
fusionné sous `.e2e/army/report.json`. En cas d'échec, l'artefact conserve aussi
les dossiers d'origine des partitions. Le même job ouvre une session MCP sur
la connexion réelle de MergeOne, vérifie un locator par `run_code`, le retrouve
dans `test_lines` et ferme la session. Ces contrôles utilisent Chromium local,+des données anonymes et aucun appel au modèle.

```sh
E2E_ARMY_BASE_URL=http://localhost:3194 node scripts/run-tester-army.mjs smoke-sharded
E2E_ARMY_BASE_URL=http://localhost:3194 node scripts/tester-army/anonymous-mcp-smoke.mjs
```

Les suites authentifiées gardent l'agrégateur MergeOne qui vérifie leurs plans,
manifestes, empreintes et intermittences. La fusion native peut reconstruire
des traces même quand ses entrées utilisaient `trace: off`.
[Référence de `merge-reports`](https://e2e.com/docs/reference/cli#e2e-merge-reports).

## Workflows

| Workflow | Déclenchement et portée |
| --- | --- |
| [Quality Gate](../../.github/workflows/quality-gate.yml) | PR vers `main`, `merge_group`, push `main`, manuel ; contrôles statiques, tests retenus et build de production, puis agrégation `quality-gate` |
| [Smoke anonyme](../../.github/workflows/e2e-army-smoke.yml) | PR, `merge_group`, push `main`, manuel ; configuration publique synthétique, aucun backend partagé ni modèle |
| [Critical](../../.github/workflows/e2e-army-critical.yml) | PR vers `main`, `merge_group`, manuel ; sélection métier et métré, piles natives indépendantes, checks `army-critical` et `army-takeoff` |
| [E2E RLS Matrix](../../.github/workflows/e2e-rls-matrix.yml) | Chaque PR vers `main`, `merge_group`, chaque push `main` qui ne touche pas que la documentation, quotidien à 05:15 UTC et manuel ; sur une PR et sur un push `main` il porte seul pgTAP et la matrice RLS, que les jobs Army lui délèguent (avec réutilisation cryptographique de preuve `main` avant `npm ci` sur PR si aucune entrée SQL/RLS n'a changé) |
| [Full](../../.github/workflows/e2e-army-full.yml) | Manuel, quotidien à 03:15 UTC et [après un push `main`](#campagnes-de-main-après-un-push) ; parcours de production et phase développement |
| [Calc-v3](../../.github/workflows/e2e-army-calc-v3.yml) | Manuel, quotidien à 04:45 UTC, PR vers `main` et `merge_group` (phases atteintes) et [après un push `main`](#campagnes-de-main-après-un-push) ; phases du [guide calc-v3](tester-army-calc-v3.md), réparties en [groupes](#jobs-parallèles), check `army-calc-v3` |
| [CI night alert](../../.github/workflows/ci-night-alert.yml) | Après chaque campagne Full ou Calc-v3 et chaque run E2E RLS Matrix de `main` (planifié ou après un push), et manuel ; [ticket d'alerte](#alerte-des-campagnes-de-main) ouvert, commenté ou fermé |
| [Dependency audit alert](../../.github/workflows/dependency-audit-alert.yml) | Quotidien à 05:45 UTC et manuel ; [audit npm de `main`](#audit-des-dépendances), ticket ouvert, commenté ou fermé |

Le job **Build** exécute `npm run verify:production` sur les PR, `merge_group`,
`main` et sur demande. Il compile avec **Turbopack** (`npm run build:compile` →
`node scripts/next-build.mjs --turbopack`), puis lance en parallèle ses contrôles
post-compilation en lecture seule (`validate-openapi`, `check:performance`,
`check:pdf-runtime`, `check:xlsx-runtime`, `check:word-runtime` et le typage
TypeScript 7, types de routes générés compris, quand `E2E_ARMY !== "1"`) avant
les vérifications HTTP. Les builds TesterArmy compilent aussi avec Turbopack, dans leur dossier isolé. Le job **Build** utilise le cache
`.next/cache/turbopack` (`production-next-turbopack-` sur `main`) : une PR interne
restaure d'abord son propre préfixe `production-next-turbopack-pr-<n>-` puis se
replie sur `main`, et n'enregistre que sous son préfixe de PR (les PR issues d'un
fork n'écrivent aucun cache et aucune PR n'écrit sur le préfixe de `main`).

Le contrôle requis `quality-gate` attend **Build**, **Static** (où ESLint à froid
utilise `--concurrency 4`), **Typecheck**, le job **Tests jsdom** et les partitions **Tests Node** sélectionnées avant la réservation des runners. Sur
une `pull_request` sans label `army-full` (et sans changement de `package.json`,
`package-lock.json`, `vitest*.config.ts`, `tsconfig.json` ni
`src/test/vitest.setup.ts`, ni `.github/workflows/**`, `scripts/**`,
`docs/test-fixtures/**`, `.githooks/**`, `config/**` ou `tools/**` pour **Tests Node**),
**Tests jsdom** exécute les tests affectés (`--changed HEAD^1 --passWithNoTests`)
plus toujours `test:critical-coverage`, et **Tests Node** réserve un seul runner et exécute
`--changed HEAD^1 --passWithNoTests` plus toujours `src/test/ci-guardrails.test.ts` ;
`merge_group`, `push: main`, `workflow_dispatch`, le label `army-full` et les PR
de configuration/lockfile (ainsi que `.github/workflows/**`, `scripts/**`,
`docs/test-fixtures/**`, `.githooks/**`, `config/**` et `tools/**` pour **Tests Node**)
exécutent toujours les suites complètes.

La CI et `verify:pr` confient les quatre fichiers d’authentification et d’environnement
à la commande de couverture critique qui vérifie leurs seuils. Une exécution Node
autonome les conserve. Le lanceur SQL et son empreinte utilisent le même inventaire
dans `config/database-integration-tests.json`.

Pour une PR, Critical et Calc exécutent leurs jobs en parallèle dans le même run.
Lorsque la phase Calc `journeys` est prévue, elle peut fournir à Critical les deux
parcours d’arrondi et les trois parcours d’import DPGF. Le reçu identifie les scénarios,
le commit d’intégration, le profil Chromium, les sources du build et les fixtures.
Critical vérifie sa propre découverte des déclarations et le reçu du producteur.
Une preuve absente, incompatible ou obtenue après un second essai fait échouer le contrôle.

Sur une PR, **Typecheck** reprend le résultat de `main` seulement si un push
réussi sur `main` au premier parent du commit de fusion testé a publié la même
empreinte des entrées du compilateur ; sinon, il vérifie tout le projet.
[`scripts/ci-main-proof.mjs`](../../scripts/ci-main-proof.mjs) généralise ce
contrat avant `npm ci` (en Node pur, fail-closed sur liens symboliques ou imports
dynamiques/non résolus, vérifiant dépôt, workflow, image runner `ImageOS`/
`ImageVersion` et fermeture SHA-256 des entrées) à cinq jobs : `rls-matrix`
(`RLS verified inputs`), `quality-gate/build` (`Build verified inputs`),
`e2e-army-smoke` (`Smoke verified inputs`), `quality-gate/tests` (`Tests jsdom
verified inputs`) et `quality-gate/node-tests` (`Tests Node verified inputs`). Il
interroge d'abord le run de push exact du commit de base sur `main` (un run de
base en échec ne se replie jamais sur un run plus ancien) et ne consulte le
dernier run terminé non annulé de `main` que si le commit de base n'a eu aucun
run (par exemple un commit documentaire ignoré par `paths-ignore`).

Les caches d'outillage partagés entre workflows PR ne sont enregistrés que sur
`push: main` (jamais depuis une PR) :
- `node_modules` à clé exacte sans `restore-keys` (`node-modules-<os>-<arch>-<hash(.nvmrc, package-lock.json, tools/**)>`), sauvé par `quality-gate/static` après succès des audits et de `check:installed-dependencies`, restauré par les cinq workflows PR ;
- `NODE_COMPILE_CACHE` (`.next/cache/verify-pr-jsdom-compile` et `.next/cache/verify-pr-node-compile`), indexé sur `.nvmrc`, sauvé par `quality-gate` sur `push: main` ;
- binaires natifs Supabase (`~/.supabase/cache/stack`, clé exacte sur `node_modules/supabase/package.json` et `src/test/supabase-cli.ts`), sauvé par `e2e-rls-matrix` sur `push: main`, restauré par `e2e-rls-matrix`, `e2e-army-critical` et `e2e-army-calc-v3` ;
- Chromium Playwright (`~/.cache/ms-playwright`, clé exacte sur `browsers.json` et `@e2e-dev/web`), sauvé par `e2e-army-smoke` sur `push: main` après succès des deux shards natifs et du contrôle MCP, restauré par `e2e-army-smoke` et `e2e-army-calc-v3` (`npx @e2e-dev/web install chromium` reste exécuté pour vérifier/réparer).

Les jobs lourds (`tests`, `node-tests`, `build`, `rls-matrix`, jobs de build/shard/groupe Army) utilisent `runs-on: ${{ vars.CI_LARGE_RUNNER || 'ubuntu-24.04' }}` pour basculer sans rupture si des runners plus grands sont provisionnés. La commande de Vercel exécute `npm run build:compile` avec
`MERGEONE_SKIP_BUILD_TYPECHECK=1` pour assembler le déploiement. GitHub Actions
garde la vérification des types Next.js. Avant un déploiement
manuel, vérifier le succès de `quality-gate` sur le commit déployé.

Les commandes locales ne modifient ni les règles de protection de `main` ni
les vérifications obligatoires. Un check agrégé réussi avec sélection `none`
indique qu'aucun parcours n'était requis ; ce n'est pas une exécution E2E.

## Pull requests empilées

Empiler les changements dépendants à écrire et à relire en parallèle. Donner
aux changements indépendants leur propre PR vers `main`. Dans une pile GitHub
liée, la première branche cible `main` et chaque branche suivante cible celle
du dessous.

1. Partir de `origin/main` à jour. Avec `gh stack init --base main <première>`,
   créer ou adopter la première branche. Commiter le premier étage, puis faire
   `gh stack add <suivante>` et commiter cet étage. Avec plusieurs auteurs,
   désigner la personne qui publie et lui transmettre les commits par branche.
2. Faire `gh stack rebase`, puis `gh stack submit`. Utiliser le modèle de PR
   pour chaque étage et les ouvrir prêts pour la revue. En mode non interactif,
   `gh stack submit --auto --open` génère les titres et ouvre les PR. Renseigner
   ensuite leurs descriptions. Vérifier le chaînage avec `gh stack view`.
3. Corriger sur la branche qui porte le diff (`gh stack checkout <branche>`).
   Après une correction ou une avancée de `main`, faire `gh stack rebase`
   puis `gh stack push`. Le rebase réapplique les commits des étages supérieurs
   sur leurs bases mises à jour. Le push atomique avec bail de l'extension est
   l'exception autorisée sur ces branches après coordination avec les auteurs.
   En cas de conflit, résoudre et indexer les fichiers puis utiliser
   `gh stack rebase --continue`, ou `gh stack rebase --abort` pour revenir en arrière.
4. Pour retirer un étage avec l'accord des auteurs, conserver ses commits,
   puis utiliser `gh stack modify` et `gh stack submit`. Vérifier la nouvelle
   base et la PR de chaque étage supérieur, fermer la PR retirée si elle est
   encore ouverte, puis refaire les vérifications et la revue des diffs
   modifiés. Si le bas a déjà fusionné, GitHub rebase les étages qui restent et
   `gh stack sync --prune` synchronise les branches locales.
5. Relire chaque diff contre sa base immédiate et résoudre tous les fils de
   revue. Une fois tous les étages relus et les six checks verts sur chacun,
   lancer `gh stack merge --yes --squash` depuis la pile active. GitHub fusionne
   tous les étages en une opération, avec un commit squash par PR.

Pour conserver la fusion automatique pendant l'attente de la CI, demander
l'auto-merge sur la PR du sommet avec le mode pile (`includeStack: true`,
`mergeMethod: SQUASH`), après la revue de chaque étage et la résolution de ses
fils. Le ruleset exige la résolution des fils et les checks, et la revue de
chaque étage relève aussi de notre procédure. Désactiver la demande de fusion
avant toute nouvelle modification de la pile, puis refaire la revue nécessaire.
`gh stack merge` lance la fusion immédiatement sur ce dépôt. La commande
`gh pr merge --auto --squash` reste celle des PR autonomes.
[API GitHub pour l'auto-merge](https://docs.github.com/en/graphql/reference/pulls#enablepullrequestautomergeinput).

```sh
# top contient le numéro de la PR du sommet.
read -r pr_id head_oid <<EOF
$(gh pr view "$top" --json id,headRefOid --jq '[.id, .headRefOid] | @tsv')
EOF
gh api graphql -f id="$pr_id" -f head="$head_oid" -f query='
  mutation($id: ID!, $head: GitObjectID!) {
    enablePullRequestAutoMerge(input: {
      pullRequestId: $id, expectedHeadOid: $head, includeStack: true, mergeMethod: SQUASH
    }) { pullRequest { number } }
  }'
```

Mettre chaque migration et ses tests SQL dans un étage propre, sous le code qui
l'utilise. Après un mouvement de la base, vérifier l'ordre de tous les
horodatages et restamper uniquement les migrations non appliquées selon le
[runbook Supabase](../../supabase/README.md). Deux remplacements de la même
fonction SQL se livrent successivement à partir de `main`.

GitHub applique le filtre `pull_request.branches: [main]` et les exigences du
ruleset de `main` à toute la pile liée. Après la création de la pile, vérifier
que les workflows ont démarré sur chaque étage. Si un étage reste sans les
workflows requis, un push après le chaînage déclenche la CI. S'il n'y a aucun
correctif à pousser, créer un commit vide sur le premier étage concerné
(`git commit --allow-empty -m "ci: trigger linked stack checks"`), puis faire
`gh stack rebase` et `gh stack push`. [Incident GitHub à l'ouverture](https://github.com/github/gh-stack/issues/425).

Sur chaque PR, Critical et calc-v3 comparent le commit de fusion à son
premier parent. GitHub peut y placer le commit de fusion de l'étage du dessous,
qui inclut la base sur laquelle cet étage a été testé. Le filtre par modèle réutilise cette base
via `--changed-since`. La garde des migrations et l'audit des dépendances
reçoivent la SHA de la base immédiate de l'événement. La concurrence est
isolée par PR via `github.ref`. Retrouver la base SHA et les chemins dans
l'artefact `army-critical-selection`, et les chemins des phases dans
`army-calc-v3-selection`.
[CI des piles sur GitHub](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/optimizing-ci-for-stacked-pull-requests).

Pour les aperçus locaux d'un étage, passer `origin/<branche-du-dessous>`
aux exemples `--base` et `--changed-since` ci-dessous. Le Full, les alertes de
nuit et Release Please gardent leur déclenchement habituel sur `main`.

## Sélection par impact des parcours critical

[`select-journeys.ts`](../../scripts/tester-army/select-journeys.ts) lit
[`army-impact-map.json`](../../scripts/tester-army/army-impact-map.json), le diff
Git et le graphe des imports/appels de routes. Les parcours de la suite et du
métré viennent des sélections de
[`journey-selections.mjs`](../../scripts/tester-army/journey-selections.mjs),
celles que lance `e2e.config.ts`, appliquées à l'arbre de travail : la carte
n'en garde aucune liste. Un parcours qu'aucune règle de la carte n'atteint
élargit la sélection à la suite entière. Sur une PR, il retient les
parcours atteints. Un changement partagé, inconnu ou une erreur de sélection
élargit à la suite entière. Une modification limitée aux chemins documentaires
reconnus n'exécute aucun parcours. Les sept parcours à serveur de développement
froid `chatgpt-local-*.e2e.ts` sont découplés des groupes UI larges (`@wizard`,
`@editor`, `@affaires-list`, `@affaire-hub`, `@plans`) : sur une PR, ils ne sont
sélectionnés que par leurs règles de domaine ciblées (`chatgpt-local`,
`chatgpt-local-assistant`, `chatgpt-local-intake`, `takeoff-preparation`,
`price-reuse`, `material-request-photo-analysis`, `takeoff-lab-vectors`,
`plan-fixture`), un chemin partagé `full` ou le label `army-full`, et restent
tous exécutés dans les campagnes Full et nocturnes de `main`.

Un push `main` ne lance pas la suite critical : la campagne Full
[qui suit le push](#campagnes-de-main-après-un-push) en rejoue tous les parcours.
Le déclenchement manuel ou le label `army-full` force la sélection complète.
Les parcours `fullOnly` de métré sont sélectionnés sur PR, et restent couverts
par la campagne Full qui suit le push et par la campagne nocturne.

```sh
node scripts/tester-army/select-journeys.ts --event pull_request --base origin/main --head HEAD
npm run e2e:army:local -- --files 'e2e/army/critical/estimate-integrity.e2e.ts'
```

Les phases calc-v3 d'une PR sont choisies par
[`select-calc-v3.ts`](../../scripts/tester-army/select-calc-v3.ts) sur le même
graphe. Un fichier modifié lance les phases dont un parcours le charge et celles
de sa règle de domaine. Chaque point d'entrée qu'il atteint doit être expliqué :
une page ou une route qu'aucune phase ni règle ne couvre lance toutes les phases,
même si le parcours d'une phase atteint aussi le fichier. Aucune phase ne tourne
pour un changement qu'aucune phase ne charge : tests unitaires, parcours des
autres suites, outillage et workflows que la carte classe `nonRuntime`. Sous
`src/`, seuls les tests unitaires (`*.test.ts`, `*.test.tsx`) sont dans ce cas :
le build de chaque phase vérifie les types du reste, et la préparation de la pile
en lance ou en lit une partie par chemin. Lancent toujours toutes les phases : le
workflow et le profil calc-v3, la matrice RLS et `vitest.config.ts`,
`openapi.json`, du code applicatif qui n'atteint aucune phase, et un fichier
supprimé.

Le premier appel compare les commits (`base...head`), pas le travail non
commité. `--files` et `--grep` s'excluent. Avant de créer une pile,
`journey-preflight.mjs` refuse une sélection sans parcours métier, une
alternative de filtre sans correspondance et un fichier local qu'aucune
sélection (`journey-selections.mjs`, phases calc-v3) ni le registre
d'exclusions ne retient. Chaque fichier demandé doit ensuite
être réellement exécuté et réussi.

## Filtre par modèle de décision

Sur une PR, un modèle de décision réduit la sélection par impact : il lit le
diff et estime, pour chaque parcours retenu, la probabilité que le changement
le touche. Les fichiers de parcours dont il écarte tous les tests ne lancent
aucun job. C'est le filtre natif du runner e2e
([Test filters](https://e2e.com/docs/filters), paquet `@e2e-dev/decision`),
derrière le nôtre. Il ne fait que retirer des parcours ; il n'en ajoute jamais.

Le job `army-select` (`fetch-depth: 2`, `cache: npm`) enchaîne trois étapes, la première sans installation :

1. `select-journeys.ts` sélectionne par impact, comme ci-dessus. Une sélection
   vide ou déjà petite s'arrête là.
2. [`decision-listing.ts`](../../scripts/tester-army/decision-listing.ts) fait
   lister en parallèle (`Promise.all`) les suites `critical` et `takeoff` par le
   runner avec `--changed-since <base>` :
   les filtres de `e2e.config.ts`
   ([`impact-filter.ts`](../../scripts/tester-army/impact-filter.ts)) jugent le
   changement, le modèle en dernier.
3. `select-journeys.ts --decision` replanifie les jobs sans les fichiers écartés.

Le résumé du job liste chaque parcours écarté avec l'avis du modèle, et
`selection.json` les conserve sous `decision`.

| Garde | Effet |
| --- | --- |
| Événement autre qu'une PR, label `army-full` (pris en compte au push suivant), sélection forcée ou de repli | Le modèle n'est pas interrogé |
| Sélection déjà petite (`mode !== "full"`, au plus 1 shard `critical` et 1 shard `takeoff` avec durées mesurées totalisant au plus 250 s-worker, `DECISION_SKIP_MAX_SECONDS`) | Le modèle n'est pas interrogé (`decision=skip`) : `decision_install`, le listage et le filtrage sont sautés |
| Chemin qui fait tourner toute la suite par impact : le cœur partagé de la carte (globs `full` : dépendances, `e2e.config.ts`, fixtures partagées, runner, layout, auth, moteur de calcul, migrations), ce que le runner ou le cœur partagé charge, ou un chemin que la carte ne connaît pas | Le modèle n'est pas interrogé : les dépendances ne sont pas installées, et la sélection par impact (toute la suite) est conservée |
| Carte d'impact modifiée au-delà de ses règles (globs `full`, `docs`, `nonRuntime`, suites, groupes) | Le modèle ne juge rien. Quand seules les règles changent, celles de la base comptent aussi dans le plancher |
| Parcours qu'une règle de la carte lie directement à un fichier modifié | Toujours exécuté |
| Avis de 8 % ou plus, ou avis illisible | Parcours exécuté (le filtre d'origine écarte sous 20 %) |
| Diff de plus de 60 kB, fichier de parcours trop gros pour être joint au diff | Le modèle ne juge pas : les parcours concernés tournent |
| Clé absente (fork, Dependabot), panne du modèle, erreur d'une des trois étapes | La sélection par impact est conservée telle quelle |

Le modèle ne voit que ce qui peut changer le comportement de l'application : la
documentation, les tests unitaires, les types générés et les autres chemins
`nonRuntime` de la carte sont retirés du changement qu'il lit, ce qui garde
davantage de PR sous la limite de 60 kB.

Ce filtre est probabiliste : une régression peut passer une PR parce que le
parcours qui l'aurait montrée a été écarté. Le filet est la suite complète
lancée [après chaque push `main`](#campagnes-de-main-après-un-push). Sur une PR
à risque, poser le label `army-full` fait tourner tous les parcours. Un check
vert sur une PR prouve donc les parcours listés dans le résumé de sélection,
pas la suite entière.

La clé du modèle (`ARMY_DECISION_FILTER_API_KEY`, modèle `gpt-6-luna`) est le
seul secret des workflows Army. Elle n'est donnée qu'à l'étape 2, dans un job
qui ne lance ni pile ni parcours, et seulement quand la sélection interroge le
modèle. Le code de la PR s'y exécute toutefois : `e2e.config.ts`, fichiers de
parcours, scripts de sélection, et l'arbre de dépendances qu'elle installe. Une
PR qui change les dépendances ou l'infrastructure n'interroge jamais le modèle
et ne reçoit donc pas la clé. Une PR d'une branche du dépôt qui change le code
de l'application peut, elle, la lire. Les parcours eux-mêmes restent sans modèle.

Coût : une PR interrogée lance deux listages (critical et takeoff), chacun par
lots d'environ 80 kB de diff, avec plusieurs appels au modèle. Chaque push en
relance autant. Le filtre s'arrête après trois appels en échec ; il n'a pas
d'autre plafond de dépense.

Aperçu local, sans le modèle puis avec lui (commiter d'abord : le modèle ne lit
que les commits) :

```sh
E2E_ARMY_SUITE=critical NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
  npx e2e list --tag critical --exclude-tag agent --changed-since origin/main
E2E_ARMY_DECISION_FILTER=1 ARMY_DECISION_FILTER_API_KEY=… E2E_ARMY_SUITE=critical \
  NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 \
  npx e2e list --tag critical --exclude-tag agent --changed-since origin/main
```

Mesure du 12/11/2026, rejeu sur 16 PR fusionnées dont le diff utile tient sous
60 kB : 47 285 s de parcours critical retenus par impact, 33 667 s après le
filtre (−29 %). Les PR plus grosses (14 des 45 dernières) et celles qui touchent
l'infrastructure ne gagnent rien. Les phases calc-v3 ne sont pas filtrées.

## Check rouge sur une pull request

Après un push, suivre le run automatique `pull_request` et conserver son identifiant,
le SHA de tête et le SHA du commit de fusion testé. Un `workflow_dispatch` sert
à un diagnostic distinct. Pour reprendre un échec au même commit, utiliser
`gh run rerun <run-id> --failed` sur le run de PR.

Les runners sont partagés par toutes les pull requests et par `main`. Un
nouveau push relance tous les checks de la pull request ; une relance ne
reprend que les jobs en échec. Chercher la cause avant de réagir :

| Cause du rouge | Indice | Réaction |
| --- | --- | --- |
| Le changement de la pull request | Le parcours échoue avec le diff et passe sans lui | Corriger, puis pousser une fois |
| Panne d'infrastructure ou parcours instable | Échec d'installation, de téléversement d'artefact ou de démarrage ; parcours vert sur le même commit ailleurs | Le noter dans la pull request avec la preuve, puis `gh run rerun <run-id> --failed`, sans nouveau commit |
| Rouge hérité de `main` | Le même parcours est rouge sur `main` ([ticket d'alerte](#alerte-des-campagnes-de-main) ou dernière campagne Full de `main`) | Le noter dans la pull request et attendre le correctif. Sur une PR autonome, fusionner `origin/main` une fois. Pour une pile, faire `gh stack rebase` puis `gh stack push` |

Une relance rejoue le commit de fusion calculé au moment du push : elle ne
voit pas un correctif arrivé ensuite sur `main`. C'est le seul cas où une
fusion de `origin/main` répond à un rouge sur une PR autonome.

Pour une PR autonome, `main` n'exige pas une branche à jour pour fusionner.
Pour une pile, un rebase en cascade rétablit l'historique linéaire exigé par
GitHub après un changement de la base.

## Campagnes de main après un push

Les workflows Full et Calc-v3 suivent chaque push `main` qui ne touche pas que
la documentation, en entier mais bornés : le compte exécute 20 jobs à la fois
et une journée chargée compte plus de vingt push.

Le workflow Critical ne suit plus les push depuis le 29/11/2026 : la campagne
Full du même commit rejoue tous ses parcours (398 sur 398 au run 46258570870),
si bien qu'un second passage ne faisait que prendre sept jobs aux pull requests,
pour 70 minutes de jobs par fusion. Il reste lancé par chaque pull request et à
la demande. Le cache de build Next que tous les workflows Army restaurent est
désormais enregistré par le job de build de Full, sur push de `main`.

- Une campagne à la fois par workflow : tous les push partagent un groupe de
  concurrence qui n'annule rien. Une campagne tourne, la plus récente attend et
  remplace une plus ancienne en attente, dont elle contient les commits. Le run
  remplacé apparaît « cancelled » ; ce n'est pas un échec.
- Full lance ses sept shards ensemble, plus son job développement ; Calc-v3 en
  lance deux à la fois (`max-parallel`) : au plus onze des 20 jobs avec les
  builds, quel que soit le nombre de push, contre douze quand Critical suivait
  aussi les push.
- Un push de documentation seule (`docs/**`, `**/*.md`, les chemins `docs` de la
  carte d'impact) ne démarre aucune campagne et n'en remplace aucune.
- pgTAP et la matrice RLS d'un push tournent une seule fois, dans le run
  `rls-matrix` de ce push, comme sur une pull request : les jobs Full et
  Calc-v3 du push les lui délèguent
  ([détail](#pile-confidentialité-et-diagnostic)). `rls-matrix` suit les mêmes
  push (même `paths-ignore`) ; chaque run de push a son propre groupe de
  concurrence, si bien qu'aucun push plus récent ne l'annule ni ne le remplace.

Le résultat d'un commit se lit donc sur la première campagne terminée qui le
contient : environ 25 minutes après le push pour Full (un build puis sept shards
d'une vingtaine de minutes, lancés ensemble ; 76 minutes en médiane quand ils
passaient deux par deux), davantage derrière une campagne déjà en cours. Les
phases calc-v3 tournent en six groupes au plus, deux à la fois sur un push.
Une campagne rouge, ou un run `rls-matrix` rouge, ouvre le
[ticket d'alerte](#alerte-des-campagnes-de-main).

## Avant un push direct sur main

Depuis le 11/11/2026, `main` est protégée : un push direct est refusé et tout
changement passe par une PR dont les checks requis sont verts. Cette section
s'applique donc avant d'ouvrir la PR, pour ce que ses checks n'exécutent pas :
la phase development et les parcours extended. Les parcours du métré et les
phases calc-v3 atteints tournent dans la PR.

Les campagnes qui suivent un push rendent leur verdict après coup, sur `main`.
Un changement poussé directement prouve donc sur le poste, avant le push, les
parcours hors Critical qu'il atteint.

```sh
npm run e2e:army:reach
```

[`reach.ts`](../../scripts/tester-army/reach.ts) compare l'arbre de travail
(commits, modifications et fichiers non suivis) à `origin/main` avec la sélection
d'une PR, puis affiche la commande locale de chaque suite :

- « mapped to the change » : une règle relie le changement à ces parcours ou
  phases ; ils sont à lancer ;
- « every journey » ou « every phase » : repli de la sélection sur un chemin
  partagé ou inconnu de la carte. Une PR lancerait tout, en jobs parallèles ;
  sur le poste, lancer ce que le changement peut modifier ; la campagne qui
  suit le push couvre le reste ;
- phase développement : elle pilote le même hub d'affaire que les parcours du
  métré et les suit ; aucune règle ne la relie à un fichier source ;
- parcours `extended` : seuls les fichiers de parcours modifiés sont listés ; un
  changement applicatif qui les casse n'est vu que par la campagne Full et son
  [alerte](#alerte-des-campagnes-de-main).

## Alerte des campagnes de main

Une campagne rouge sur `main` n'apparaît sur aucune PR.
[`ci-night-alert.yml`](../../.github/workflows/ci-night-alert.yml) s'exécute
après chaque campagne « TesterArmy Full » et « TesterArmy calc-v3 » de `main`,
et après chaque run « E2E RLS Matrix » de `main`, planifié ou lancé après un
push, et tient un ticket GitHub par workflow, titré
« CI rouge sur main : <workflow> ». Ce dernier porte pgTAP et la matrice RLS que
les jobs Army d'un push lui délèguent, et son run planifié est le seul qui
mesure les plafonds de requêtes sur `main` : un pgTAP rouge sur `main` arrive
donc au ticket « CI rouge sur main : E2E RLS Matrix ».

- campagne rouge : le ticket est ouvert, ou reçoit un commentaire s'il l'est
  déjà. Il cite le run, ses jobs en échec et les parcours non passés que nomme
  `notPassed` dans le manifeste agrégé (rapports des shards et des phases
  calc-v3 de chaque groupe) ; un échec antérieur aux parcours n'en nomme aucun.
  E2E RLS Matrix ne lance aucun parcours : son ticket cite le run et le job en
  échec, dont le journal donne l'étape (pgTAP, plafonds ou matrice RLS) ;
- première campagne verte : le ticket est commenté puis fermé ;
- campagne annulée ou sans conclusion : rien n'est écrit. Exception : un run
  E2E RLS Matrix de push annulé compte comme rouge, car les jobs Army de ce
  push lui ont délégué pgTAP et la matrice RLS, qui n'ont donc pas tourné pour
  cette révision ; le ticket dit que ces contrôles ont été annulés ;
- résultat dépassé : une campagne planifiée et une campagne lancée après un push
  se chevauchent. Quand une autre campagne du même workflow a déjà rendu son
  verdict sur une révision plus récente de `main`, le résultat qui arrive après
  elle n'écrit rien : il ne ferme pas le ticket d'un rouge plus récent et ne
  rouvre pas celui qu'un vert plus récent a fermé.

Les alertes d'une campagne Army passent une à une, dans l'ordre où ses
campagnes se terminent (un groupe de concurrence par workflow). E2E RLS Matrix
se termine une fois par push, en parallèle ; or un groupe ne garde qu'un run en
attente, et une alerte plus récente y annulerait la précédente, rouge
comprise. Chacune de ses alertes a donc son propre groupe : celle d'un run
dépassé n'écrit rien, et le résultat dépassé est vérifié une seconde fois juste
avant d'écrire, pour qu'un vert plus ancien ne ferme pas le ticket qu'un rouge
plus récent vient de commenter. Deux rouges simultanés peuvent ouvrir deux
tickets : le suivant commente le plus ancien, et le premier vert les ferme tous.

Seuls les tickets ouverts par le workflow lui-même sont reconnus : le dépôt est
public et n'importe qui peut ouvrir un ticket du même titre. La variable de dépôt
facultative `CI_ALERT_ASSIGNEES` (identifiants séparés par des virgules) assigne
les nouveaux tickets ; sans elle, seuls les abonnés aux tickets du dépôt sont
notifiés. Une alerte qui échoue elle-même laisse un run « CI night alert » rouge.

Le déclenchement manuel rejoue l'alerte d'un run donné. Il n'écrit que si
l'option d'écriture est cochée et que ce run est une campagne de `main`
(planifiée ou après un push) ; sinon la décision est seulement affichée dans le
résumé du job.

## Audit des dépendances

L'étape « Audit dependencies » du job Statique de Quality Gate
(`npm run audit:dependencies`) refuse tout avis `moderate`, `high` ou
`critical` qu'aucune exception active de
[`config/dependency-audit-policy.json`](../../config/dependency-audit-policy.json)
ne couvre, ainsi qu'une exception expirée ou inutilisée. Elle ne bloque que
lorsque le diff touche aux dépendances :

- une PR, quand elle modifie `package.json`, `package-lock.json`, `.npmrc`, le
  fichier des exceptions ou le code de l'audit (`src/test/dependency-audit.ts`,
  `src/test/dependency-audit-scope.ts`, `scripts/check-dependency-audit.ts`) ;
  en CI, le diff va de sa base au commit de fusion que GitHub construit, donc
  ce que `main` a changé entre-temps ne compte pas ;
- un push sur `main`, quand sa plage `before..after` modifie l'un d'eux ; un
  premier push ou un push forcé compte comme une modification ;
- un déclenchement manuel en CI, `DEPENDENCY_AUDIT_STRICT=1` (activé par
  `npm run check:release` et `check-quality.mjs --strict-audit`), ou un run local
  dont les fichiers déclencheurs ont changé par rapport au merge-base d'`origin/main`
  (commits, index, arbre de travail ou fichiers non suivis) ou dont `origin/main`
  ne peut pas être résolu.

Sinon, en CI l'audit tourne quand même et ses erreurs deviennent un avertissement
du job et une ligne de son résumé, sans le faire échouer ; hors CI (`CI` et
`DEPENDENCY_AUDIT_EVENT` absents, `DEPENDENCY_AUDIT_STRICT !== "1"`), le script
saute l'appel réseau quand aucun fichier déclencheur n'a changé (poser
`DEPENDENCY_AUDIT_ONLINE=1` pour exécuter `npm audit` en direct en avertissement
non bloquant). L'étape « Verify dependency signatures » (`npm run audit:signatures`)
bloque toujours ; en CI (`CI` ou `GITHUB_ACTIONS` défini) elle tourne toujours à
froid, tandis qu'en local un succès est mis en cache 24 h dans
`.next/cache/audit/signatures-verified.json` (indexé sur `package-lock.json`,
`node_modules/.package-lock.json`, `.npmrc`, versions Node/npm et empreintes des
4 scripts d'audit ; forcer à neuf avec `-- --fresh` ou
`MERGEONE_AUDIT_SIGNATURES_FRESH=1`, utilisé par `check:release`). Du 16 au 23 novembre 2026, des avis
publiés contre des dépendances que la PR ne touchait pas ont mis 10 PR au
rouge, chacune pour une relance d'environ 110 minutes de runner.

[`dependency-audit-alert.yml`](../../.github/workflows/dependency-audit-alert.yml)
audite `main` chaque jour à 05:45 UTC (06:45 à Paris l'hiver) et tient le ticket
« Audit des dépendances rouge sur main », sur le modèle de
[l'alerte des campagnes](#alerte-des-campagnes-de-main) : audit rouge, le ticket
est ouvert ou commenté et liste les avis et les exceptions à revoir ; premier
audit propre, il est commenté puis fermé. Un audit qui ne peut pas s'exécuter
laisse le run rouge et n'écrit rien. Le déclenchement manuel n'écrit que si
l'option d'écriture est cochée et que la branche est `main`. La correction
(mise à jour, `overrides` ou exception datée) passe par une PR, que l'audit
bloque donc. Le job détient un jeton qui écrit des tickets : il n'installe aucun
paquet (`npm audit` lit `package-lock.json` seul) et lance le script avec `node`
sans chargeur, pour qu'aucun code tiers ne s'exécute à côté de ce jeton.

## Mise à jour du CLI Supabase

Dependabot n'ouvre pas de PR pour le paquet `supabase` (`ignore` dans
[`.github/dependabot.yml`](../../.github/dependabot.yml)) : la sienne ne modifiait
que `package.json`, et chaque job base de données ou Army la refusait
(« Supabase CLI must be exactly … », 4 runs rouges du 16 au 23 novembre 2026).
Cet `ignore` coupe aussi ses mises à jour de sécurité : un avis contre le CLI
arrive par le ticket « Audit des dépendances rouge sur main » de
[l'audit quotidien](#audit-des-dépendances).
La mise à jour se fait à la main, comme pour 3.0.0
([PR #176](https://github.com/maxlemeur/HEX_BC/pull/176)), en une PR qui change
ensemble :

1. la version exacte de `supabase` dans `package.json` et `package-lock.json` ;
2. `PINNED_SUPABASE_CLI_VERSION` et `PINNED_SUPABASE_POSTGRES_BUNDLE` dans
   [`src/test/supabase-cli.ts`](../../src/test/supabase-cli.ts) ;
3. les types générés (`npm run supabase:types`), qui notent la version du CLI ;
   puis `npm run db:ci:local` et les parcours Army qui lisent la base.

## Jobs parallèles

[`army-shards.json`](../../scripts/tester-army/army-shards.json) fixe le nombre
de shards, leurs workers et les durées utilisées pour répartir les fichiers.
Chaque shard possède sa base et son compte. Sur une PR, les shards Critical
construisent chacun leur application après la sélection. Les autres shards
servent le [build partagé du run](#pile-confidentialité-et-diagnostic) quand il
correspond à leur pile. Un fichier n'est pas coupé entre plusieurs jobs. Les
shards Critical utilisent 2 workers, ceux de Full et du métré en utilisent 1.
Une sélection trop petite ou impossible à répartir conserve un seul job. Les
durées ne choisissent pas la couverture.

Le sélecteur divise les secondes cumulées par `secondsPerShard` et arrondit
au supérieur. Il réserve assez de shards pour les groupes `neverTogether`,
dans la limite des jobs autorisés et du nombre de parcours authentifiés. À
plusieurs workers, chaque fichier de `aloneInShard` prend d'abord un shard
pour lui seul, et les autres fichiers se partagent les shards restants.
Il place les fichiers authentifiés puis les anonymes, par durée décroissante,
sur le shard admissible le moins chargé en secondes cumulées. En cas d'égalité,
il choisit le premier shard. Une fois les fichiers répartis, le plan et le résumé
indiquent le coût de chaque shard en secondes, `max(durée du plus long fichier,
somme des durées / workers)`. Cette borne basse du temps de test exclut le
login, le démarrage et la compilation.

La liste `coldServers` recense les fichiers qui lancent leur propre serveur
Next de développement. Si un shard en réunit plusieurs, la sélection et le
résumé nomment chaque fichier concerné. Dans le
[run Critical 45612899126](https://github.com/thannous/HEX_BC/actions/runs/45612899126/attempts/1),
`takeoff-lab` compilait pendant INTFRESH02 sur le shard 2. La mémoire
disponible est descendue à 947 Mio, le swap utilisé a atteint 512 Mio et la
confirmation a reçu un HTTP 500. Un placement expérimental qui répartissait
les serveurs en priorité a aussi donné un coût maximal de 445,5 s.
RELANCE01 y a été intermittent et IO01 a échoué deux fois. Le placement
par charge cumulée reste celui des campagnes vertes de main.
[Campagne expérimentale](https://github.com/thannous/HEX_BC/actions/runs/45619096033) ·
[Campagne de main](https://github.com/thannous/HEX_BC/actions/runs/45617465771).

Dans un shard à 2 workers, un checkout neuf n'a pas l'historique
`timings.json` dont l'outil se sert pour démarrer les plus longs fichiers en
premier. Les workers prenaient donc les fichiers dans l'ordre des chemins : le
fichier ChatGPT d'un shard, exécuté en série derrière son serveur, lançait son
premier test 142 à 287 s après le début et terminait seul le shard
([campagne 46326023829](https://github.com/thannous/HEX_BC/actions/runs/46326023829)).
Le lanceur écrit maintenant cet historique depuis `army-shards.json` avant
les parcours. Le plus long fichier à serveur du shard démarre d'abord et
compile avant qu'un parcours tourne, puis les fichiers suivent par durée
décroissante. Un second fichier à serveur garde sa place par durée : les deux
workers ne lancent pas deux compilations ensemble. Un historique laissé par
une exécution précédente du même checkout est conservé.

Cet ordre met côte à côte des parcours qui se suivaient. Les fichiers
`chatgpt-local-intake-confirmation` et `chatgpt-local-intake-recovery`
activent, le temps d'un parcours, des réglages globaux de la base du shard
(démarrage automatique du métré, répartition des plans). À côté d'eux, HUB09
a lu le démarrage automatique allumé pendant AUTO02 et AUTO03 et a échoué
deux fois
([campagne 46378624739](https://github.com/thannous/HEX_BC/actions/runs/46378624739)).
Le serveur de `takeoff-lab`, qui répond comme le même Mac, a pris la demande
d'AUTO01 et lu son plan à sa place
([campagne 46388931176](https://github.com/thannous/HEX_BC/actions/runs/46388931176)).
`aloneInShard` liste ces fichiers. Là où un shard tourne à plusieurs workers,
chacun a son shard, avec le seul login ; Full et le métré, à 1 worker, les
placent comme les autres. Un test vérifie que la liste contient chaque
fichier de la suite Critical qui atteint une instruction d'activation. Avec
plus d'un worker, le lanceur refuse avant de créer la pile une exécution
filtrée (`--files`, `--grep`) qui mêle l'un d'eux à un autre fichier.

Changer les durées redistribue aussi les fichiers entre les shards, donc
entre les bases. Le relevé du 30/11/2026 a placé
`chatgpt-local-intake-documents` derrière `analysis-progress` et
`dossier-polling-saves` dans un shard de Full. Ces deux fichiers laissent des
dépôts fictifs « processing » ; le worker de reprise traite deux dépôts par
appel et les trouvait avant celui d'INTFRESH01 et INTFRESH02, qui ont échoué
deux fois
([campagne 46383535794](https://github.com/thannous/HEX_BC/actions/runs/46383535794)).
Ces dépôts fictifs portent depuis le bail de leur worker, et
`analysis-progress` vérifie qu'aucun de ses dépôts n'est à reprendre : les
durées de ce relevé sont revenues. Un dépôt « processing » sans bail, ou
laissé « queued », reste à reprendre pour tous les parcours de la base du
shard. Avant de fusionner un nouveau relevé, y compris la PR hebdomadaire,
lancer Full à la demande sur sa branche.

Au-delà de **400 s** par fichier, la sélection signale la mesure enregistrée,
même pour un changement documentaire. L'agrégation signale aussi les mesures
du run qui franchissent ce seuil. Le test de la configuration bloque au-delà
de **600 s** (dix minutes de tests exécutés en série). Les 200 s de marge
entre l'alerte et le plafond laissent le temps de découper un fichier qui
s'allonge. La liste d'exceptions dans
[file-durations.ts](../../scripts/tester-army/file-durations.ts) est vide.

Chaque lundi à 08:35 UTC, [le workflow de mise à jour](../../.github/workflows/army-duration-refresh.yml)
cherche pour Critical et Full leur dernière campagne verte de main (push ou
planification) avec agrégat encore disponible ; Critical ne suivant plus les
push, la mesure vient de Full. Le script vérifie le SHA du
run et des rapports, somme les tests sélectionnés réussis en une tentative
et arrondit chaque fichier à la seconde supérieure. Il ignore le login répété,
les fichiers incomplets, ceux dont un test est en quarantaine et ceux modifiés
depuis la mesure. Critical a priorité
pour les fichiers communs. Un fichier nouveau, un passage de seuil dans un
sens ou dans l'autre, ou un écart d'au moins **10 s et 20 %** met à jour la
durée et son entrée `measured`. La branche `automation/army-duration-refresh`
porte une seule PR pour ces écarts. Le résumé et l'artefact
`army-duration-proposal` restent disponibles sept jours si la création de PR
échoue. Le job de mesure utilise un jeton de lecture. Le job de publication
démarre uniquement si une durée change. Il vérifie le schéma de l'artefact,
les chemins et l'historique, puis refuse tout écart en dehors de `seconds`
et `measured`. La campagne est réservée à la branche main de ce dépôt.

Pour que les checks de la PR démarrent automatiquement, créer une GitHub App
dans **Settings → Developer settings → GitHub Apps**, désactiver le webhook,
accorder les permissions de dépôt **Contents** et **Pull requests** en
lecture/écriture, puis installer l'App sur ce seul dépôt. Dans les réglages
de l'App, copier le **Client ID** et générer une clé privée. Dans **Settings →
Secrets and variables → Actions** du dépôt, enregistrer le Client ID dans la
variable `ARMY_REFRESH_APP_CLIENT_ID` et le PEM entier dans le secret
`ARMY_REFRESH_APP_PRIVATE_KEY`. Le job demande alors un jeton d'installation
limité à ce dépôt et à ces deux permissions.

Si un des deux réglages manque, le jeton intégré demande `contents: write` et `pull-requests: write` ;
activer **Allow GitHub Actions to create and approve pull requests** dans
Settings → Actions → General si le dépôt refuse cette création. À chaque ouverture ou mise à jour, un mainteneur sélectionne
**Approve workflows to run** sur la PR. Si aucun run n'apparaît, fermer puis
rouvrir la PR avec un compte ayant les droits d'écriture. Le résumé du job et
le corps de la PR indiquent la procédure correspondant au jeton utilisé.
[Déclenchement des workflows par GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs).

`neverTogether` liste les fichiers qui ne partagent jamais un shard, quelles que
soient leurs durées : les sept fichiers des
[parcours ChatGPT local](chatgpt-local.md#vérification) démarrent chacun un
serveur de développement. Deux de ces serveurs compileraient à froid en même
temps sur un seul runner. Le plan réserve un shard à chacun des fichiers
sélectionnés de ce groupe. Le lanceur applique la même
règle à une exécution filtrée (`--files`, `--grep`) : avec plus d'un worker, il
la refuse avant de créer la pile. Sans durées utilisables, le plan n'a qu'un
shard et la règle ne s'applique pas ; l'exécution de la suite entière dans un
seul job, repli d'une sélection impossible, ne les sépare pas non plus.

Les phases calc-v3 sélectionnées tournent en groupes : autant de jobs que leurs
secondes de parcours mesurées en remplissent à `calcV3.secondsPerGroup`
(320 s), jamais plus que de phases ni que `calcV3.maxGroups` (six). Trois
phases courtes partagent ainsi un job. Chaque job `army-calc-v3 group N/T` prépare une seule pile et sert
un seul build, puis exécute ses phases l'une après l'autre
(`run-tester-army-ci.ts calc-v3 --phase A,B`), chacune avec ses fixtures et son
invocation TesterArmy ; une phase rouge n'arrête pas les suivantes du groupe.
[`select-calc-v3.ts`](../../scripts/tester-army/select-calc-v3.ts) répartit les
phases de la plus longue à la plus courte sur le groupe le moins chargé,
d'après les secondes de parcours mesurées par phase (`calcV3.seconds`, hors
préparation de la pile) ; une phase n'est pas coupée et aucun groupe n'est
vide. Depuis le 29/11/2026, les 22 phases totalisent 1 511 s de parcours au
barème et remplissent cinq groupes : les deux phases d'offres fournisseur
enregistrent leurs lignes par Ctrl+S au lieu d'attendre la sauvegarde
automatique de 60 s, que LEP03 et `estimate-integrity` prouvent. Avant, 1 892 s
remplissaient six groupes. Sur les PR mesurées alors, le groupe le plus lent est passé de 9 min 33 s
à 7 min 07 s. Du démarrage du plan à la fin du dernier groupe, le délai est passé
de 14 min 51 s à 11 min 08 s, pour 4 min de temps runner cumulé supplémentaire.
[Quatre groupes](https://github.com/thannous/HEX_BC/actions/runs/45606531705) ·
[Six groupes](https://github.com/thannous/HEX_BC/actions/runs/45616799613)

Le déclenchement manuel `all`
garde la campagne complète dans un seul job, et une phase explicite le sien.

[`aggregate-shards.ts`](../../scripts/tester-army/aggregate-shards.ts) vérifie
les manifestes, sources, sélections, workers, résultats et empreintes de chaque
unité. L'union doit correspondre exactement au plan, hors setups explicitement
partagés. Une unité manquante, échouée, interrompue, avec tests sautés, avec un
parcours réussi seulement à sa [seconde tentative](#tentative-unique-et-quarantaine)
ou une preuve incohérente empêche le succès agrégé. Pour calc-v3, les unités sont les
groupes : le manifeste et la campagne de chaque groupe doivent lister ses phases
prévues, toutes réussies, et les groupes ensemble exécuter chaque phase
sélectionnée une seule fois ; une phase manquante, en double ou hors plan est
nommée. Les agrégats conservent les preuves des unités et leur portée `full`,
`filtered-critical`, `filtered-full` ou `calc-v3`.

## Tentative unique et quarantaine

Deux mécanismes aident à lire un check rouge. Aucun ne rend vert un parcours
qui échoue.

### Une seconde tentative, en CI seulement

Dans les campagnes Critical, Full (shards du métré et phase développement
compris) et Calc-v3 lancées par un workflow, un parcours en échec est rejoué
une fois. `run-tester-army-ci.ts` le décide d'après son propre environnement
(`CI` défini, autre que `false` ou `0`) : il passe toujours `CI=1` au runner
e2e, même sur le poste. Un lancement local, la boucle de développement,
l'exploration, le smoke et les recettes locales gardent zéro retry, et aucune
valeur supérieure à un n'est acceptée.

| Tentatives d'un parcours | Check | Libellé dans l'erreur du job et le résumé |
| --- | --- | --- |
| Réussite à la première | vert | aucun |
| Échec, puis réussite | rouge | `intermittent: <fichier> > <titre> (failed on attempt 1, passed on attempt 2)` |
| Deux échecs | rouge | `failed: <fichier> > <titre> (failed on both attempts: <erreur>)` |

Le runner e2e sort en code 0 et note le run `passed` quand un parcours n'a
réussi qu'à sa seconde tentative (son statut `flaky`). Plusieurs contrôles
le gardent rouge, chacun de son côté : pour les suites critique et complète,
`run-tester-army.mjs`, la validation de `run-tester-army-ci.ts` et
l'agrégation ; pour calc-v3, qui appelle le runner sans `run-tester-army.mjs`,
la validation de chaque phase et l'agrégation. Un parcours ne déclare pas ses
propres `retries` (seul `0` est admis, pour un parcours à ne jamais rejouer). La
ligne `TesterArmy CI error` du job, l'annotation et la section « Parcours non
passés » du check agrégé nomment chaque parcours avec son libellé
([`journey-outcomes.ts`](../../scripts/tester-army/journey-outcomes.ts)) ; le
ticket d'[alerte](#alerte-des-campagnes-de-main) les reprend.

« Intermittent » classe l'échec ; il ne disculpe pas le changement testé. La
seconde tentative repart de l'état que la première a laissé (affaire créée,
bail déjà pris, cache chaud) : un échec déterministe sur un état neuf peut y
réussir, et un parcours intermittent peut y échouer deux fois sur une fixture
consommée. Avant de relancer le job, la preuve attendue reste celle de
`AGENTS.md` : le même parcours rouge ou intermittent sur `main`, ou en échec
sans le diff. Relancer jusqu'au vert, ajouter des retries et allonger un
timeout restent interdits.

La seconde tentative ne tourne qu'après un échec : une campagne verte n'en a
exécuté aucune, et ses comptes, ses preuves et sa durée sont ceux d'avant. Une
campagne où tout échoue double au plus le temps de ses parcours, sous le même
plafond `maxDuration` (30 minutes pour critical et la phase développement, 60
pour full, 15 à 60 par phase calc-v3), au-delà duquel le run est interrompu,
donc rouge. Chaque tentative garde ses preuves sous `results/<test>/attempt-<n>/`.

### `test.fail`, une quarantaine déclarée

`test.fail` (e2e 0.23) marque un parcours attendu en échec : son échec est
compté `passed`, sa réussite fait échouer le run (`UNEXPECTED_PASS`). Il n'est
admis que pour un parcours rouge sur `main`, le temps de sa réparation, avec
une raison littérale qui cite un ticket ouvert : identifiant Linear (`TI-681`)
ou ticket GitHub (`#123`).

```ts
test("EI13 exporte le PDF", { tags: ["critical"], fail: "TI-681 : export PDF cassé sur main" }, async ({ app }) => {
  // parcours inchangé
});
```

- Formes admises : l'option `fail: "<ticket> : raison"` ou, dans le corps,
  `test.fail("<ticket> : raison")` et `test.fail(condition, "<ticket> : raison")`.
  `test.fail(titre, fn)` et `fail: true` n'ont pas de raison : ils sont refusés.
- [`check-journey-declarations.ts`](../../scripts/tester-army/check-journey-declarations.ts)
  (`check:army-recipes`) refuse dans `verify:pr` tout `test.fail` de `e2e/` sans
  ticket dans une raison littérale, et tout `retries` autre que `0` sur un
  parcours. Une campagne qui exécute un parcours attendu en échec sans ticket
  est rouge elle aussi, agrégation comprise.
- Chaque campagne liste les parcours en quarantaine qu'elle a exécutés, avec
  leur ticket : ligne `TesterArmy CI quarantine` du job, avertissement
  « TesterArmy quarantine » et section « Parcours en quarantaine » du résumé du
  check agrégé, clé `quarantined` des manifestes. Une PR ne liste que ceux que
  sa sélection atteint ; les campagnes de `main` les listent tous.
- Un parcours en quarantaine ne prouve rien : n'importe quel échec de test le
  satisfait, pas seulement celui du ticket. La marque se retire avec la
  correction ; le jour où le parcours passe, le check devient rouge jusqu'à son
  retrait. Rien ne vérifie que le ticket cité est encore ouvert.
- La marque ne couvre ni une erreur d'infrastructure, ni une interruption, ni
  un setup de connexion : ils restent des échecs. Un parcours en quarantaine
  qui réussit à une tentative et échoue à l'autre est rouge, avec le libellé
  `intermittent: … (passed on attempt 1 although quarantined, failed as
  expected on attempt 2)`.

## Pile, confidentialité et diagnostic

[`run-tester-army-ci.ts`](../../scripts/run-tester-army-ci.ts) refuse les `.env`
et cibles DB/Supabase héritées, crée une pile native loopback et applique les
migrations du checkout. Les contrôles pgTAP/RLS précèdent les parcours ; le
build de production peut démarrer en parallèle des contrôles DB, sur la même
identité de backend. Le plafond SQL de copie n'est alors pas mesuré dans ce
job ; la matrice RLS l'exécute seule, sur chaque PR, chaque push `main` et
chaque nuit. Voir les [budgets SQL](large-estimate-statement-budget.md).

Chaque pile migre par `db reset`. Jusqu'au 24/11/2026, les shards Critical et
takeoff restauraient une base pré-migrée (pg_dump puis pg_restore, mise en
cache par `main`) au lieu de `db reset`, pour gagner 6 à 8 s par job (environ
3 s de restauration contre 8 à 13 s de reset). Une base restaurée ne se
comportait pas comme une base issue de `db reset` : du 21/11 au 23/11, 22 runs
Critical de `main` sont tombés sur pgTAP seul, sur une base restaurée
(`takeoff-plan-locations` 20 fois, nettoyage bloqué par la clé étrangère
`audit_logs_tenant_id_fkey`, corrigé par #502 ; puis
`copied-takeoff-draft-delete.sql` 2 fois, `ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED`),
alors que les mêmes tests passaient sur les mêmes révisions après `db reset`
(Full, calc-v3 et `rls-matrix` des PR). Cause probable : pg_restore renumérote
les OID, donc les noms `RI_ConstraintTrigger_a_<oid>`, et avec eux l'ordre
dans lequel les cascades se déclenchent. Le gain ne valait pas une base qui
diffère de celle que vérifient les autres checks : l'instantané a été retiré,
sans interrupteur.

Dans chaque workflow Army, un job de build (`army-build` en Critical,
`army-calc-v3-build`, `army-full-build`) construit l'application de production
une seule fois, en parallèle du job de sélection ou de plan, avec
[`army-build.ts`](../../scripts/tester-army/army-build.ts). Le build fige
l'origine du backend et la clé anon (`NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY`). Avec la CLI épinglée et
`supabase/config.toml`, la clé anon d'une pile native ne change pas d'une pile
à l'autre (deux piles de ports différents le 24 novembre 2026), mais son port
API est tiré au hasard. Le job démarre donc une pile nue, sans migration, donnée
ni compte, pour lire son origine et sa clé, et la garde pendant le build comme
un shard. Il publie la sortie (`.build/tester-army/next` sans `cache`, `dev`,
`diagnostics`, `types`, `trace` ni `trace-build`), le manifeste et le journal
du build et `prebuilt.json` dans l'artefact `army-prebuilt-build`, gardé un
jour ; une sortie qui contiendrait la clé de service ou le secret de reprise
n'est pas publiée. En CI (`CI=1` ou `true`),
[`build-local.mjs`](../../scripts/tester-army/build-local.mjs) pose
automatiquement `MERGEONE_SKIP_BUILD_TYPECHECK=1` (sauf opt-out explicite, par
exemple `0`) car `quality-gate` vérifie déjà TypeScript 7 et les types de routes
sur le même commit. Le build enregistre les alias Turbopack des paquets npm dans
son empreinte. Le shard les recrée à partir de ses dépendances verrouillées
après avoir installé les fichiers de l’artefact. Dans
`e2e-army-critical.yml`, les jobs utilisent uniquement `actions/cache/restore@`
(aucune écriture de cache). Ce job restaure le cache Next ; le job de build de
Full le sauvegarde sur un push de `main`. Sur une PR, `army-build` construit pour le
métré quand la sélection par impact atteint ses parcours. Les shards Critical
démarrent dès que `army-select` termine. Chacun restaure le cache Next et
compile pour sa propre pile dès que son URL et ses clés sont disponibles,
pendant le `db reset` et la vérification du schéma. Calc-v3 construit seulement
si une phase sélectionnée tourne sous `next start`. Dans Full, seuls les shards
de production utilisent le build partagé.

Chaque shard ou groupe qui utilise le build partagé télécharge l'artefact, sans
échouer s'il manque, et demande pour sa pile le port API du build quand il est libre. Si le téléchargement échoue ou n’a pas lieu, il restaure le cache Turbopack.
Si le téléchargement aboutit puis que la validation échoue, il recompile à froid.
Les serveurs de développement propres aux parcours ChatGPT, profil et laboratoire utilisent aussi
Turbopack. Chacun peut décharger ses modules compilés sur disque quand la mémoire se remplit.
Son dossier est supprimé à la fin du fichier de parcours. Le runner applique la règle de [`prebuilt-build.ts`](../../scripts/tester-army/prebuilt-build.ts) :
- mêmes révision, empreinte du diff et entrées que le checkout (`buildSourceEvidence`) ;
- build réussi avec les commandes enregistrées, sources stables pendant le build ;
- mêmes origine et clé anon que la pile du shard (la clé par son empreinte) ;
- mêmes Node, plateforme et architecture ;
- une fois posés les seuls fichiers que liste le manifeste, empreinte de sortie (`buildOutputEvidence`) égale à la sienne.

Au premier écart, il retire les fichiers posés et construit localement comme
avant, en disant pourquoi dans le journal (`TesterArmy CI: building here, …`)
et dans le manifeste. Le manifeste du shard indique `build.source` : `prebuilt`,
avec l'artefact, le run, le manifeste du build et son empreinte (conservés sous
`builds/`), ou `local`, avec la raison `prebuiltRefused`. Un build téléchargé
puis refusé ajoute aussi l'annotation `Army build not reused` au run, avec la
raison : si tous les shards refusent (une montée de la CLI Supabase qui change
la clé anon ou les ports, par exemple), le run coûte plus qu'avant sans devenir
rouge, et seule cette annotation le signale. Un artefact absent reste une ligne
du journal. Un job de build en échec ou absent ne fait jamais échouer un shard :
celui-ci construit lui-même. Le job de build est en `continue-on-error` : son
échec laisse le run vert (`ci-night-alert` lit la conclusion du run) et sa
dernière étape l'annonce par l'annotation `Army build failed`. Son étape de
build a sa propre limite de 15 minutes, sous les 25 du job, pour qu'un build
bloqué échoue avant le job et que l'annotation sorte.
La vérification d'un build lancé tôt (même origine et même clé que la pile du
shard) reste inchangée.

pgTAP et la matrice RLS prouvent la base migrée, pas les parcours : le même
résultat dans chacune des piles d'une PR ou d'un push `main`. Sur une pull
request et sur un push `main`, ils tournent donc une seule fois, dans
`rls-matrix`, seuls sur leur pile et plafonds compris : environ 2,7 min de
moins par job Army, soit, sur un push `main`, pour chacun des shards
Critical et Full, du job développement et des groupes calc-v3. Ce check, requis sur
les PR, tourne sur toute PR, de documentation aussi : le label
`army-full` ou un diff vide lancent des jobs Army sur une telle PR. Quand aucune
entrée SQL, migration, RLS, pgTAP ou outil Supabase n'a changé par rapport à une
exécution vérifiée sur `main`, [`ci-main-proof.mjs`](../../scripts/ci-main-proof.mjs)
réutilise cette preuve cryptographique avant `npm ci` ; la délégation
`ARMY_DATABASE_CHECKS_DELEGATED_TO` reste valide puisque la base testée est
identique à l'octet près à celle prouvée sur `main`. Sur `main`,
il suit chaque push pour lequel les workflows Army tournent (même
`paths-ignore`) et aucun run de push n'est annulé. Les jobs Army de la même PR
ou du même push les lui délèguent (`ARMY_DATABASE_CHECKS_DELEGATED_TO`, lu par
[`database-checks.ts`](../../scripts/tester-army/database-checks.ts)) : leur
pile vérifie encore ses migrations et ses types générés, puis lance les
parcours. Le manifeste l'indique (`database.checks` : `delegated`, absent
quand le job exécute ses propres contrôles) et `army-critical` ou `army-full`
vert ne dit donc plus que le SQL est vérifié : c'est `rls-matrix` qui le dit,
et un `rls-matrix` rouge sur `main` ouvre son
[ticket d'alerte](#alerte-des-campagnes-de-main). Ailleurs (campagne
planifiée ou manuelle, push sur une autre branche, run local), rien n'est
délégué : la délégation y est refusée, faute de check qui réponde pour la
révision, et chaque job exécute ses propres contrôles.

Le compte/tenant ARMY et les secrets sont temporaires. Les sorties partageables
sont expurgées ; les journaux SQL privés et l'environnement natif ne sont pas
à publier. Avant tout envoi, le lanceur refuse une preuve qui contient un
secret de la pile, un JWT ou un jeton `Bearer`. Le mot de passe de la base
locale, `postgres` (valeur par défaut de la CLI Supabase), en fait partie ; or
les manifestes du run et du build listent chaque chemin source du build. Aucun
chemin sous `src/`, `scripts/` ou les autres racines du build ne doit donc
contenir `postgres`, ce que vérifie `army-evidence-source-paths.test.ts`. Le
24/11/2026, `src/test/native-postgres-tools.ts` a fait échouer ce contrôle sur
tous les jobs calc-v3 et Critical de la PR #530, après des parcours verts. Le runner détruit sa pile en sortie, y compris après échec normal.
La [reprise locale](tester-army-local-development.md#arrêt-et-reprise) traite
les interruptions brutales et ressources orphelines.

Pour diagnostiquer un échec, lire d'abord le manifeste de campagne, la phase
échouée, son rapport exact et son journal ; l'erreur finale du lanceur en cite
déjà la cause ([port applicatif et cause d'un
échec](tester-army-local-development.md#port-applicatif-et-cause-dun-échec)).
Une installation/build interrompu n'est pas un résultat métier. Conserver le premier échec avant correction ; ne
pas le masquer par un retry ou un timeout augmenté : la seconde tentative de la CI
[classe un échec, elle ne le rend jamais vert](#tentative-unique-et-quarantaine). Les workflows fixent les
artefacts, délais et durées de rétention actuels.

Un shard Critical bloqué jusqu'à la limite de son job (45 minutes) ne laissait
rien à lire : ni journal, ni preuve
([#715](https://github.com/thannous/HEX_BC/issues/715)). L'étape des parcours a
donc sa propre limite de **38 minutes**. Elle dure 9 à 18 minutes sur les PR et
sur `main`, et le plafond de 30 minutes des parcours (`maxDuration`) l'arrête
d'abord. Une étape arrêtée à sa limite échoue sans annuler le job : le shard
reste rouge, `army-critical` aussi, et les étapes suivantes s'exécutent. Le
runner écrit le journal de chaque étape (`journeys-critical.log`, par exemple)
au fil de l'eau, ligne par ligne et déjà expurgé. Dans un dossier que rien ne
téléverse (`$RUNNER_TEMP/army-hang-watch`), il tient aussi la liste exacte des
secrets du run (fichier en mode 0600) et y relève les processus à 36 minutes,
deux minutes avant que la limite de l'étape n'arrête leur arbre.

Quand l'étape des parcours échoue sans publier de preuve, une étape suivante,
lancée dans un processus neuf, écrit `hang-diagnostic.txt` dans l'artefact
`army-critical-shard-<n>-hang-diagnostic`, gardé sept jours. On y trouve :
- les processus relevés à 36 minutes et ceux encore en cours, sans les threads
  du noyau, les plus récents d'abord (durée écoulée, CPU, mémoire, ligne de
  commande) ;
- les ports en écoute, la mémoire, le disque et les lignes du noyau sur les
  manques de mémoire ;
- les fichiers et les dernières lignes des journaux du runner, et la
  progression de TesterArmy ;
- pour les journaux des piles natives (`~/.supabase/stacks/<pile>/logs/<service>/`),
  par service, les noms, tailles et dates des fichiers et le nombre de lignes
  d'erreur (`FATAL`, `PANIC`, `ERROR`, délai, interblocage, manque de mémoire).
  Leur texte n'est jamais copié : ceux d'auth et de la base contiennent des
  adresses, des mots de passe et des réglages secrets.

Le diagnostic ne lit pas l'environnement. Dans chaque ligne, avant de la
couper, il remplace les secrets exacts du run, en clair ou encodés pour une
URL (`postgres`, le mot de passe de la base locale, en fait partie), puis ce
qui ressemble à un secret : JWT, URL avec identifiants, `Bearer`, clés `sb_`,
`sk-` ou `ghp_`, `NOM=valeur` d'un mot de passe, d'une clé ou d'un code,
réglage SQL secret, adresse e-mail, UUID, longue valeur opaque. Il borne chaque
section et le fichier (256 Kio). Il ne publie que la raison du refus si l'un
des secrets exacts reste dans le texte, ou si leur liste manque. Il ne fait
pas partie des preuves que vérifie `army-critical`. Si le job atteint encore sa limite sans cet artefact, c'est le
runner lui-même qui ne répondait plus : les quatre cas de #715 se sont terminés
à 55 minutes, sans journal ni étape finale.

Les rôles de l'API annulent une requête après 8 s (`57014`), ce que
l'application répond par un 400 : le parcours échoue alors sur un code HTTP,
sans dire quelle requête a attendu. Pendant les parcours,
[`blocked-statements.ts`](../../scripts/tester-army/blocked-statements.ts)
relève deux fois par seconde les requêtes actives depuis plus d'une seconde et
les sessions qui les bloquent. `blocked-statements.jsonl`, à la racine des
preuves, garde une ligne par requête : sa durée la plus longue, l'attente
(`wait`, `waitingFor`) et, dans `blockedBy`, chaque session bloquante avec son
état et l'âge de sa transaction. `client` distingue l'API (`api`), le SQL direct
des fixtures (`sql`) et les services Supabase (`service`). Une requête n'y figure que par son premier
mot-clé et les objets qualifiés qu'elle nomme (`with
public.atomic_create_estimate_item`) : aucun texte SQL ni valeur n'est publié.
Le fichier est absent quand rien n'a dépassé une seconde. Le manifeste indique
`blockedStatements.rounds`, le nombre de relevés revenus, et `status` :
`watched` en exige au moins un, `stopped-early` signale un `psql` parti avant
la fin, `unavailable` un relevé qui n'a rien pu lire. Un fichier absent avec
`unavailable` ne prouve donc pas qu'aucune requête n'a attendu. Ce relevé ne
fait jamais échouer un run.

[L'index des applications partagées](shared-supabase-applications.json)
est lu par le garde de restamp ; il protège les noms des migrations déjà
appliquées. Les autres documents de recettes encore présents sont référencés
par des scripts ou le registre de parcours hors sélection. Ce ne sont pas des
manuels de configuration actuels ni des preuves fraîches.
