# TesterArmy en CI

Pour exécuter un parcours, commencer par la [pile locale jetable](tester-army-local-development.md).

## Mettre à jour e2e

Après une mise à jour du SDK, comparer les sélections Critical et Full, lancer
le smoke des deux viewports et qualifier les parcours touchés sur la pile
locale. Qualifier le pilote Core séparément. Pour une transition asynchrone,
attendre l’état qui prouve son achèvement avant d’asserter une disparition.

Garder l’agrégateur MergeOne pour les suites authentifiées. La fusion native
peut reconstruire des traces malgré `trace: off`.

## Asserter un comportement, jamais des pixels recopiés

Un parcours affirme ce que l’utilisateur peut faire ou voir. Il ne recopie
aucune largeur, position, taille de police, couleur ni seuil en pixels : un
changement de tokens d’espacement ou de typographie ne doit casser aucun
parcours tant que rien ne casse pour l’utilisateur.

- Lire la géométrie seulement pour agir (cliquer un point du plan, glisser) ou
  pour une vérification relative : pas de défilement horizontal
  (`scrollWidth <= clientWidth`), élément dans le viewport, non recouvert,
  ordre de deux éléments, volet plus étroit que son conteneur.
- Pour un seuil de mise en page, lire sa source de vérité dans la page (règle
  `@media` ou `@container` de la feuille de style, propriété personnalisée,
  élément que le composant mesure lui-même) et placer le viewport juste de part
  et d’autre (seuil − 1, seuil + 1). Exemples : `affaire-workbench.e2e.ts`,
  `atelier-revue-affaire.e2e.ts` (ATELIER01).
- Les budgets de `e2e/army/performance` sont des contrats de temps : ils ne
  relèvent pas de cette règle.

## Workflows

Avant un déploiement manuel, vérifier `quality-gate` sur le commit à déployer.
Un résultat `none` atteste une sélection vide.

## Pull requests empilées

Empiler les changements dépendants. Donner aux changements indépendants leur
propre PR vers `main`.

1. Partir de `origin/main` à jour. Créer ou adopter le premier étage avec
   `gh stack init --base main <première>`, puis ajouter chaque branche qui en
   dépend avec `gh stack add <suivante>`. Désigner la personne qui publie et
   lui transmettre les commits par branche.
2. Exécuter `gh stack rebase` puis `gh stack submit`. Renseigner les
   descriptions des PR et vérifier leurs bases avec `gh stack view`.
3. Corriger sur la branche qui porte le diff. Coordonner la réécriture avec
   les auteurs avant `gh stack rebase` puis `gh stack push`. En cas de conflit,
   résoudre et indexer les fichiers, puis reprendre avec
   `gh stack rebase --continue`. Pour revenir en arrière, utiliser
   `gh stack rebase --abort`.
4. Pour retirer un étage avec l’accord des auteurs, conserver ses commits,
   puis utiliser `gh stack modify` et `gh stack submit`. Vérifier les bases
   des étages supérieurs, fermer la PR retirée et refaire les vérifications
   et la revue des diffs modifiés. Si le bas a déjà fusionné, utiliser
   `gh stack sync --prune`.
5. Relire chaque étage contre sa base immédiate et résoudre ses fils de revue.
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

Vérifier le démarrage des workflows sur chaque étage. Si un étage reste sans
checks après le chaînage, pousser sa prochaine correction. En l’absence de
correction, créer un commit vide sur le premier étage concerné, puis lancer
`gh stack rebase` et `gh stack push`.
[Incident GitHub à l’ouverture](https://github.com/github/gh-stack/issues/425).

Pour un aperçu local d’un étage, donner `origin/<branche-du-dessous>` aux
options `--base` et `--changed-since`.

## Sélection par impact des parcours critical

Lire la base SHA et les chemins dans `army-critical-selection`, et les chemins
des phases dans `army-calc-v3-selection`. Commiter les changements avant de
comparer deux commits avec le sélecteur.

## Filtre par modèle de décision

Le filtre probabiliste peut écarter le parcours qui aurait révélé une
régression. Sur une PR à risque, poser le label `army-full`. Lire le verdict
avec le résumé de sélection et les exclusions du modèle.

L’exécution du listage peut exposer la clé du filtre au code applicatif d’une
PR interne. Chaque push peut répéter les appels au modèle.

## Report des parcours prouvés

Sur une PR, `army-critical` et `army-takeoff` publient un ledger, même rouges.
Un parcours y figure s’il est passé du premier coup, hors quarantaine, dans un
shard dont la preuve, la source et le build sont restés intègres.

Au push suivant, `army-select` relit le ledger du dernier run de la PR et
compare l’arbre testé par chaque preuve à l’arbre courant. Un parcours que ce
diff n’atteint pas ne tourne pas. Le résumé de sélection le liste sous
« Parcours reportés » avec son run de preuve. Rien n’est reporté dans ces cas :

- un chemin partagé, un chemin inconnu, un changement du sélecteur ou du workflow ;
- un arbre testé qui ne se reconstruit pas à l’identique ;
- un run relancé depuis sa preuve, ou un autre runner (`CI_LARGE_RUNNER`) ;
- une erreur de lecture ou un délai dépassé.

Une fusion de `main` qui touche un chemin partagé, comme la coquille, annule
aussi les preuves : fusionner `main` avant une série de corrections. Le label
`army-full` ignore les ledgers, et Full rejoue tout sur `main`. Les phases
calc-v3 ne sont pas reportées.

## Check rouge sur une pull request

Retenir le premier échec, le run de PR, le SHA de tête et celui du commit de
fusion testé. Employer un lancement manuel pour un diagnostic distinct.

- Si le parcours échoue avec le diff et passe sans lui, corriger puis pousser.
- Si l’infrastructure est en cause ou si le parcours passe ailleurs au même
  commit, joindre la preuve à la PR et exécuter
  `gh run rerun <run-id> --failed` sur le run de PR.
- Si le même parcours est rouge sur `main`, noter la preuve et attendre le
  correctif. Ensuite, fusionner `origin/main` dans une PR autonome ou exécuter
  `gh stack rebase` puis `gh stack push` pour une pile. Une relance rejoue
  l’ancien commit de fusion.

## Campagnes de main après un push

Full rejoue les parcours Critical sur `main` pour éviter de réserver deux fois
des runners à la même couverture. Lire le résultat d’un commit dans la première
campagne terminée qui le contient. GitHub peut remplacer une campagne en attente
par celle d’un push plus récent.

## Avant d’ouvrir une pull request

Pour les parcours development et extended touchés, utiliser
`npm run e2e:army:reach`. Quand le sélecteur annonce un repli sur toute la suite,
lancer localement les parcours que le changement peut modifier.

## Alerte des campagnes de main

Consulter les tickets du workflow pour les échecs de `main`. Pour
`E2E RLS Matrix`, lire le journal du job pour distinguer pgTAP, plafonds et
matrice RLS.

Un groupe de concurrence partagé peut remplacer une alerte en attente,
y compris une alerte rouge. Les alertes RLS se traitent séparément pour garder
ce verdict. Deux rouges simultanés peuvent ouvrir deux tickets.

Pour rejouer une alerte, déclencher
[CI night alert](../../.github/workflows/ci-night-alert.yml) avec le run de
`main` concerné. N’autoriser l’écriture que pour ce run.

## Audit des dépendances

Traiter l’alerte par une mise à jour, un `override` ou une exception datée en PR.
L’audit quotidien permet de signaler les avis publiés contre des dépendances
qu’une PR laisse intactes.

## Mise à jour du CLI Supabase

Suivre les avis de sécurité du CLI dans l’alerte d’audit des dépendances.
Mettre à jour ensemble le paquet, le CLI épinglé, son bundle PostgreSQL et les
types générés. Après `npm run supabase:types`, qualifier la mise à jour avec
`npm run db:ci:local` et les parcours Army qui lisent la base.

## Jobs parallèles

Les compilations à froid simultanées se disputent la mémoire du runner.
Laisser de la marge pour découper un fichier qui approche du plafond.

Changer les durées change aussi les voisins qui se partagent la base. Vérifier
les réglages globaux, le worker susceptible de prendre une demande de métré et
les dépôts encore admissibles à la reprise. Avant de fusionner un nouveau
relevé, lancer Full à la demande sur sa branche.

Pour que les checks de la PR de durées démarrent automatiquement, créer une
GitHub App sans webhook avec **Contents** et **Pull requests** en
lecture/écriture et l’installer sur ce seul dépôt. Enregistrer le **Client ID**
dans la variable `ARMY_REFRESH_APP_CLIENT_ID` et le PEM entier dans le secret
`ARMY_REFRESH_APP_PRIVATE_KEY`.

Avec le jeton intégré, si GitHub refuse la création de la PR, activer
**Allow GitHub Actions to create and approve pull requests**. Un mainteneur
choisit **Approve workflows to run** après chaque création ou mise à jour.
Si aucun run n’apparaît, fermer puis rouvrir la PR avec un compte habilité.
[Déclenchement des workflows par GITHUB_TOKEN](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs).

## Tentative unique et quarantaine

Une seconde tentative repart de l’état laissé par la première. Un cache chaud
peut masquer un échec déterministe, tandis qu’une fixture consommée peut faire
échouer les deux tentatives. Conserver la première cause. Écarter une relance
jusqu’au vert, un retry ajouté ou un délai augmenté comme réponse au rouge.

Réserver `test.fail` à un parcours rouge sur `main` lié à un ticket encore
ouvert. Retirer la marque avec la correction. N’importe quel échec du parcours
peut satisfaire la quarantaine.

## Pile, confidentialité et diagnostic

Préférer `db reset` à la restauration d’un instantané prémigré. Le
renumérotage des OID par `pg_restore` peut changer l’ordre des déclencheurs de
cascade et faire diverger le résultat de celui des autres contrôles.

Pour expliquer une augmentation de durée même sur un run vert, consulter les
annotations `Army build not reused` et `Army build failed`, puis le journal
de build. Lire la preuve SQL déléguée dans `rls-matrix` et le résultat métier
dans le rapport des parcours.

Garder les journaux SQL privés et l’environnement natif hors des preuves
publiées. En cas d’échec, lire d’abord le manifeste, la phase en défaut, le
rapport exact et le journal. Préserver la première cause avant correction.
La [reprise locale](tester-army-local-development.md#arrêt-et-reprise) traite
les interruptions brutales et ressources orphelines.

Si un job atteint sa limite sans diagnostic, examiner la disponibilité du
runner. L’absence de `blocked-statements.jsonl` avec le statut `unavailable`
laisse les attentes SQL indéterminées.
