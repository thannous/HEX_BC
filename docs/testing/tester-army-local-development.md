# TesterArmy sur une pile locale jetable

Pour une session de développement persistante, suivre le
[démarrage local](../../README.md#démarrer). Sur un worktree neuf, utiliser le
Node de [.nvmrc](../../.nvmrc), essayer `clone_deps.sh` du Storage Guard,
puis utiliser `npm ci` si aucune installation ne correspond. Installer
Chromium avec `npx @e2e-dev/web install chromium --with-deps`. Sous Windows,
préférer un checkout WSL avec ses propres dépendances.

Réserver les parcours avec vision aux données et comptes de test autorisés.
Une capture peut révéler une valeur affichée en clair même après sa saisie
dans un champ protégé.

## Exécuter et développer

Pour le développement interactif, lancer `npm run dev:army`. Redémarrer la
session après une modification des migrations. Pour qualifier, exécuter les
parcours affectés avec `npm run e2e:army:local` sur les sources figées.

Utiliser `E2E_ARMY_SERIAL_BUILD=1` lorsqu’une sonde SQL doit prendre un verrou
`NOWAIT` sans les lectures d’une compilation simultanée. Garder un worker
pour les parcours qui partagent comptes ou fixtures.

### Port applicatif et cause d'un échec

Pour un port occupé, choisir un autre port applicatif. Arrêter un processus
uniquement après l’avoir identifié comme reste d’une campagne précédente.
En cas de panne, lire l’erreur d’étape et son journal complet dans les preuves.

## Boucle d'itération réutilisable

Itérer avec `npm run e2e:army:dev-loop`. Arrêter la boucle avant de qualifier
le code final avec `e2e:army:local`.

## Arrêt et reprise

Commencer par `npm run e2e:army:dev-loop -- status`, puis
`npm run e2e:army:dev-loop -- stop` depuis le checkout propriétaire. Conserver
`state.json` si le nettoyage échoue. Si l’état indique `journeysStartedAt`
et `cleanup-failed`, identifier le processus à l’écoute, confirmer qu’il
appartient à cette boucle et arrêter ce seul processus avant de relancer
`stop`.

Pour un état `foreign-checkout`, agir depuis le checkout d’origine, puis
retirer seulement la copie vérifiée. Si le chemin d’origine a disparu :

1. Vérifier la commande et le répertoire du PID enregistré. Arrêter seulement
   le superviseur identifié et attendre sa fin.
2. Rapprocher les chemins réels, le `projectId` et les ports de la pile des
   entrées `~/.supabase/stacks/*/state.json`. En cas d’ambiguïté, garder l’état
   et poursuivre le diagnostic.
3. Vérifier le `project_id` du `config.toml` de la pile identifiée. Si son
   répertoire a disparu et que le registre atteste l’identité, recréer à ce
   chemin un `supabase/config.toml` minimal avec ce `project_id`,
   `[experimental]` et `stack = true`. Vérifier l’aide de la CLI installée.
   Exécuter `npx supabase stop --workdir <répertoire>` puis
   `npx supabase stack destroy --yes --workdir <répertoire>`.
4. Confirmer la disparition de l’entrée de registre et la fermeture des ports,
   puis retirer uniquement le répertoire temporaire, la socket et l’état de
   cette pile. Conserver le diagnostic si le nettoyage reste incomplet.

## Capacité locale et builds

Attendre les réservations occupées ou régler `NATIVE_STACK_WAIT_SECONDS`.
Diagnostiquer la charge et le processus après une erreur mémoire avant toute
relance. Préserver les verrous des autres processus actifs.

## Preuves et contrôles SQL ciblés

Limiter la conclusion d’un diagnostic SQL filtré aux contrôles exécutés.
Consigner la commande, le commit, le build, l’environnement, les fixtures et les empreintes des entrées, la sélection exécutée, les résultats et la première cause d’échec, le cas échéant.
Référencer les preuves sans recopier les médias et garder les secrets hors des
artefacts. Voir les [budgets SQL](large-estimate-statement-budget.md).
