# TesterArmy en CI

Pour exécuter un parcours, commencer par la [pile locale jetable](tester-army-local-development.md).

## Mettre à jour e2e

Après une mise à jour du SDK, comparer les sélections Critical et Full, lancer
le smoke des deux viewports, qualifier les parcours touchés sur la pile locale
et le pilote Core à part. Avant d’asserter une disparition, attendre l’état qui
prouve la fin de la transition.

Garder l’agrégateur MergeOne pour les suites authentifiées. La fusion native
peut reconstruire des traces malgré `trace: off`.

## Hydratation après une navigation

Avec `armyTest`, `nativeTest` ou `hydratingTest`
([hydrated-navigation.ts](../../e2e/army/critical/hydrated-navigation.ts)),
`app.open`, `goto`, `reload`, `back`, `forward` et `waitForPopup` rendent la
main une fois la page hydratée, pas un clic sur un lien. Un autre hôte ou un
document hors Next.js passe, une page non hydratée en 30 s échoue avec son URL.
Pour agir avant l’hydratation : `withoutHydrationWait(app)` ou `(browser)`.

## Asserter un comportement, jamais des pixels recopiés

Un parcours affirme ce que l’utilisateur peut faire ou voir. Il ne recopie
aucune largeur, position, taille de police, couleur ni seuil en pixels : un
changement de tokens d’espacement ou de typographie ne doit casser aucun
parcours tant que rien ne casse pour l’utilisateur.

- Lire la géométrie seulement pour agir (cliquer un point du plan, glisser) ou
  vérifier une relation : pas de défilement horizontal, élément visible et non
  recouvert, ordre de deux éléments, volet plus étroit que son conteneur.
- Lire un seuil de mise en page dans la page et placer le viewport de part et
  d’autre (seuil ± 1) : règle `@media` ou `@container` par `readWidthThreshold`
  (`e2e/army/stylesheet-threshold-support.ts`), seuil mesuré sur l’élément
  repéré par un attribut `data-*`, jeton par un élément sonde.
- Les budgets de `e2e/army/performance` sont des contrats de temps : ils ne
  relèvent pas de cette règle.

## Workflows

Avant un déploiement manuel, vérifier `quality-gate` sur son commit : `none`
atteste une sélection vide.

## Qualification en brouillon

Sur une PR interne vers `main`, les six jobs « Brouillon · … » préparent la
revue sans publier les noms obligatoires. Un nouveau push annule le travail
précédent de cette PR et laisse passer 20 s avant les suites lourdes.
`gh pr ready` déclenche les six contrôles, même si le brouillon est encore actif.

Chaque workflow consulte sa dernière exécution GitHub sur cette branche.
La [vérification](../../scripts/ci-pr-qualification.mjs) exige un succès en
première tentative datant de moins de deux heures, les étapes attendues,
la même PR, les mêmes commits de base et de tête, le même arbre fusionné,
les mêmes labels et la même configuration de runner. Les trois verdicts Army
proviennent ensemble du même run, sans quarantaine ni intermittent connu.
La synthèse de chaque contrôle repris renvoie aux preuves originales.
Une preuve absente ou refusée relance le workflow concerné sans reprendre le
registre Army de ce brouillon. Une modification de `.github` ou des scripts
`ci-pr-qualification` et `ci-main-proof`, un fork ou le label `army-full`
réservent la qualification à la revue.

Mesurer le dernier des six succès depuis l’ouverture puis depuis la mise en
revue. À froid, passer immédiatement en revue. À chaud, attendre les six
résultats du brouillon et vérifier les liens de reprise. Comparer les couples
scénario/cible et consigner les autres PR actives et le temps cumulé des runners.

## Pull requests empilées

Empiler les changements dépendants ; un changement indépendant a sa PR vers `main`.

1. Partir de `origin/main` à jour. Créer ou adopter le premier étage avec
   `gh stack init --base main <première>`, puis ajouter chaque branche qui en
   dépend avec `gh stack add <suivante>`. Désigner la personne qui publie et
   lui transmettre les commits par branche.
2. Exécuter `gh stack rebase` puis `gh stack submit --auto` pour ouvrir les
   nouveaux étages en brouillon. Renseigner les descriptions et vérifier les
   bases avec `gh stack view`.
3. Corriger sur la branche qui porte le diff. Coordonner la réécriture avec
   les auteurs avant `gh stack rebase` puis `gh stack push`. Sur conflit,
   résoudre, indexer, puis `gh stack rebase --continue` (ou `--abort`).
4. Pour retirer un étage avec l’accord des auteurs, garder ses commits, lancer
   `gh stack modify` puis `gh stack submit`, vérifier les bases au-dessus,
   fermer la PR retirée et revérifier les diffs modifiés. Si le bas a déjà
   fusionné : `gh stack sync --prune`.
5. Après les corrections, passer chaque étage en revue avec `gh pr ready <numéro>`.
   Relire chaque étage contre sa base immédiate et résoudre ses fils de revue.
   Une fois les checks requis verts sur chaque étage, lancer
   `gh stack merge --yes --squash`.

Pour demander la fusion automatique après la revue de chaque étage et la
résolution de ses fils, partir du sommet de la pile. Désactiver la demande
avant toute nouvelle modification, puis refaire la revue nécessaire.
[API GitHub pour l’auto-merge](https://docs.github.com/en/graphql/reference/pulls#enablepullrequestautomergeinput).

```sh
# top contient le numéro de la PR du sommet.
read -r pr_id head_oid <<EOF_PR
$(gh pr view "$top" --json id,headRefOid --jq '[.id, .headRefOid] | @tsv')
EOF_PR
gh api graphql -f id="$pr_id" -f head="$head_oid" -f query='
  mutation($id: ID!, $head: GitObjectID!) {
    enablePullRequestAutoMerge(input: {
      pullRequestId: $id, expectedHeadOid: $head, includeStack: true, mergeMethod: SQUASH
    }) { pullRequest { number } }
  }'
```

Placer chaque migration et ses tests SQL sous l’étage du code qui l’utilise.
Après un déplacement de base, vérifier l’ordre des migrations et restamper
uniquement celles qui n’ont pas été appliquées selon le [runbook Supabase](../../supabase/README.md).
Livrer successivement depuis `main` deux remplacements de la même fonction SQL.

Vérifier le démarrage des workflows sur chaque étage. Un étage resté sans
checks reçoit sa prochaine correction, à défaut un commit vide sur le premier
étage concerné, puis `gh stack rebase` et `gh stack push`.
[Incident GitHub à l’ouverture](https://github.com/github/gh-stack/issues/425).

Aperçu local d’un étage : `--base` et `--changed-since` sur
`origin/<branche-du-dessous>`.

## Sélection par impact des parcours critical

Lire la base SHA et les chemins dans `army-critical-selection`, phases et
`notes` dans `army-calc-v3-selection`. Commiter avant de comparer deux commits.

Pour observer une requête précise, passer à `browser.route` ou à
`browser.waitForResponse` le chemin de l’API depuis la racine, avec l’identifiant
de la fixture. Le parcours de l’éditeur au repos observe ainsi `dpgf-source` pour
l’affaire qu’il vient de créer. Un joker dans le chemin ou une concaténation garde
les routes de la famille identifiée. Une collection complétée par des segments
dans un tableau couvre aussi ses routes enfants. Une écoute de famille seule
laisse une route inconnue soumise à la suite complète.
Pour le repérage des verticales, Calc retient les phases dont un parcours ou un
helper atteint les pages ou les routes du repérage, y compris via une URL
d’affaire calculée ou une commande de l’écran. Un point d’entrée applicatif
inconnu déclenche les 22 phases.

Sur une PR prête, le job `army-calc-v3` vérifie le plan et les preuves des
groupes sur le commit testé. Ce même job publie le contrôle et transmet à
Critical le reçu des parcours partagés après réussite.

Comparer le plan initial et le plan après filtrage dans le job `army-critical selection`.

Sur une PR, un script ajouté à `package.json` ou `nonRuntime` qu’aucun job CI
ne lance ne déclenche rien. Calc-v3 écarte pages et scripts hors phases ; clic,
URL calculée et arrivée muette sur `/login` y échappent, `main` les couvre.
`/login` lance la phase la moins chère par setup, cible et mode.

## Filtre par modèle de décision

Le filtre probabiliste peut écarter le parcours qui aurait révélé une
régression : poser le label `army-full` sur une PR à risque. Lire le verdict
avec le résumé de sélection et les exclusions du modèle.

L’exécution du listage peut exposer la clé du filtre au code applicatif d’une
PR interne. Chaque push peut répéter les appels au modèle.

## Report des parcours prouvés

Sur une PR, `army-critical` et `army-takeoff` publient un ledger des parcours
passés du premier coup dans un shard intègre, quand chaque shard a réussi à
cette tentative du run. Au push suivant, `army-select` liste sous « Parcours
reportés », sans le relancer, un parcours prouvé que le diff entre l’arbre
testé par sa preuve et l’arbre courant n’atteint pas.

Une fusion de `main` qui touche un chemin partagé, comme la coquille, annule
les preuves : fusionner `main` avant une série de corrections. Le label
`army-full` ignore les ledgers, et Full rejoue tout sur `main`.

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

## Campagnes de main après un push

Full rejoue les parcours Critical sur `main`. Lire le résultat d’un commit dans
la première campagne terminée qui le contient : GitHub peut remplacer une
campagne en attente par celle d’un push plus récent.

## Avant d’ouvrir une pull request

Pour les parcours development et extended touchés, utiliser
`npm run e2e:army:reach`. Quand le sélecteur annonce un repli sur toute la suite,
lancer localement les parcours que le changement peut modifier.

## Alerte des campagnes de main

Consulter les tickets du workflow pour les échecs de `main`. Pour
`E2E RLS Matrix`, lire le journal du job pour distinguer pgTAP, plafonds et
matrice RLS.

Un groupe de concurrence partagé peut remplacer une alerte en attente, même
rouge : les alertes RLS ont le leur. Deux rouges simultanés peuvent ouvrir deux
tickets.

Pour rejouer une alerte, lancer
[CI night alert](../../.github/workflows/ci-night-alert.yml) avec le run de
`main` concerné. N’écrire que pour ce run.

## Audit des dépendances

Traiter l’alerte par une mise à jour, un `override` ou une exception datée en PR.
L’audit quotidien signale les avis visant des dépendances qu’aucune PR ne touche.

## Mise à jour du CLI Supabase

Suivre ses avis de sécurité dans l’alerte d’audit. Mettre à jour ensemble le
paquet, le CLI épinglé, son bundle PostgreSQL et les types générés. Après `npm run supabase:types`, qualifier la mise à jour avec
`npm run db:ci:local` et les parcours Army qui lisent la base.

## Jobs parallèles

Les compilations à froid simultanées se disputent la mémoire du runner.
Laisser de la marge pour découper un fichier qui approche du plafond.

Pendant la sélection, Critical prépare jusqu’à cinq bases privées et Takeoff six.
Une pile native neuve sans seed garde les migrations du démarrage si inventaire
et types concordent. Sinon, le runner réinitialise et vérifie la base. Les parcours
attendent leur plan définitif.
Sur une PR interne, les trois suites partagent une compilation du commit de
fusion. À la mise en revue, une archive déjà disponible évite l’attente.
Sinon, après le lancement de sa pile, le runner attend au plus 65 s le job
producteur. Il vérifie toujours son succès, la tentative, l’arbre et les empreintes.
En cas de doute ou d’absence, il compile localement.

Calc `source-coverage-*` utilise 4, 4 et 3 workers Chromium dès 4 cœurs et
12 Gio disponibles, sinon deux par phase. Le parcours nominal saisit les huit
exigences dans l’éditeur. Sur pile isolée, les variantes préparent ces mêmes
exigences par l’API utilisateur dans des devis distincts avant leurs assertions.

Le smoke lance deux groupes natifs et MCP sur un serveur anonyme Turbopack neuf. Les trois
clients et la fusion des rapports doivent réussir.

En sélection partielle, viser 90 s par shard (8 Critical, 6 Takeoff maximum).
OPTIMA, éditeur, hub de métré et worker-lifecycle se répartissent par scénario
si leur fichier chronométré est intact. Le plan final attribue en priorité les
groupes les plus longs aux runners préparés. Les runners en surplus s’arrêtent.
L’agrégateur vérifie chaque couple scénario/cible une fois sur la liste native
complète. Critical attend Calc s’il lui a délégué des parcours.

Changer les durées change aussi les voisins qui se partagent la base. Vérifier
les réglages globaux, le worker susceptible de prendre une demande de métré et
les dépôts encore admissibles à la reprise. Avant de fusionner un nouveau
relevé, lancer Full à la demande sur sa branche.

Pour que les checks de la PR de durées démarrent automatiquement, créer une
GitHub App sans webhook avec **Contents** et **Pull requests** en
lecture/écriture et l’installer sur ce seul dépôt. Enregistrer le **Client ID**
dans la variable `ARMY_REFRESH_APP_CLIENT_ID` et le PEM entier dans le secret
`ARMY_REFRESH_APP_PRIVATE_KEY`.

Avec le jeton intégré, si GitHub refuse la PR, activer **Allow GitHub Actions
to create and approve pull requests** ; un mainteneur choisit **Approve
workflows to run** à chaque mise à jour. Sans run, fermer et rouvrir la PR.
[Déclenchement des workflows par GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs).

## Tentative unique et quarantaine

Une seconde tentative repart de l’état laissé par la première : un cache chaud
masque un échec déterministe, une fixture consommée fait échouer les deux.
Conserver la première cause. Ni relance jusqu’au vert, ni retry ou délai ajouté.

Réserver `test.fail` à un parcours rouge sur `main` lié à un ticket encore
ouvert. Retirer la marque avec la correction. N’importe quel échec du parcours
peut satisfaire la quarantaine.

Sur une PR, un parcours de `KNOWN_INTERMITTENT`
([journey-outcomes.ts](../../scripts/tester-army/journey-outcomes.ts)) échoué
puis réussi est un avertissement qui ne prouve rien. Deux échecs, ou `main`,
restent rouges. Le déclarer avec raison et date, le retirer avec sa correction.

## Pile, confidentialité et diagnostic

Préférer `db reset` à la restauration d’un instantané prémigré. Le
renumérotage des OID par `pg_restore` peut changer l’ordre des déclencheurs de
cascade et faire diverger le résultat de celui des autres contrôles.

Une durée en hausse, même verte, s’explique par les annotations
`Army build not reused` et `Army build failed`, puis le journal de build. Lire la preuve SQL déléguée dans `rls-matrix` et le résultat métier
dans le rapport des parcours.

Garder les journaux SQL privés et l’environnement natif hors des preuves
publiées. En cas d’échec, lire le manifeste, la phase en défaut, le rapport et
le journal, et préserver la première cause.
La [reprise locale](tester-army-local-development.md#arrêt-et-reprise) traite
les interruptions brutales et ressources orphelines.

Un job à sa limite sans diagnostic : examiner la disponibilité du runner. L’absence de `blocked-statements.jsonl` avec le statut `unavailable`
laisse les attentes SQL indéterminées.
