# Base de données et exploitation

## Pile de développement

Suivre le [démarrage local](../README.md#démarrer) pour utiliser les comptes de test.
La pile persistante est partagée entre les checkouts du même utilisateur. `npm run supabase:local -- destroy --yes` efface la pile et ses données sous `~/.supabase/`. Vérifier l'identité de la pile avant toute intervention.

Métrés sans quota de volume, budgets conservés.

## Ajouter une migration et régénérer les types

Enregistrer la migration avec `npm run supabase:manifest:add`, puis lancer `npm run supabase:types`. Cette commande migre une base locale complète : elle seule donne les types d'un nouveau schéma et le texte de ses fonctions.

`current/functions/<schéma>/<fonction>.sql` contient le texte actuel de chaque fonction SQL, avec ses droits et son commentaire. Partir de ce fichier pour modifier une fonction : une ancienne migration peut avoir été corrigée depuis. Exception signalée en tête de neuf fichiers : Postgres a reconstruit un corps `BEGIN ATOMIC` ou `RETURN` sans ses commentaires et avec `select *` développé ; partir alors de la dernière migration qui crée la fonction. Après `supabase:types`, relire le diff : une ligne perdue y apparaît supprimée. Rien n'exécute ces fichiers, et le contrôle refuse une modification à la main ou un autre fichier dans ce dossier.

Deux branches qui ajoutent chacune une migration entrent toujours en conflit sur `migrations.manifest.json` et `database.generated.ts`. Après `git merge origin/main`, lancer `npm run supabase:migrations:sync` : la commande réunit ces deux fichiers et ceux des fonctions sans base et les indexe. Valider la fusion. Si `main` a dépassé la migration de la branche, la commande le dit : la redater avec `npm run supabase:migrations:restamp`.

`sync` refuse si les deux côtés changent les mêmes types ou la même fonction, si une migration n'a pas encore les siens ou si un côté a modifié ou supprimé une migration que les deux avaient, même rétablie depuis. Suivre alors les commandes affichées, dans l'ordre : `supabase:types` vient après `restamp`, car redater change l'ordre des migrations, donc le texte d'une fonction que les deux côtés remplacent. Relire ensuite le diff des fonctions avec `main`.

## Appliquer sur une base partagée

Après revue et fusion dans `main`, vérifier le projet cible sans afficher ses secrets. Pour une [opération soumise à accord](../AGENTS.md), vérifier que l'accord la couvre.
Comparer l'historique de la cible à `main`. Pour le projet partagé, consulter `sharedMigrationDecisions` dans [l'index des applications partagées](../docs/testing/shared-supabase-applications.json). Appliquer dans l'ordre le SQL exact des migrations manquantes retenues pour la cible.
Vérifier ensuite l'historique, les objets ciblés et les advisors de sécurité. Dans ce même index, renseigner la date, le titre, les migrations appliquées par nom exact et les contrôles réellement exécutés dans `checks`.

Les versions historiques courtes peuvent manquer même si leurs effets existent. Examiner le catalogue et l'historique effectifs avant d'appliquer explicitement les migrations nouvelles. Éviter de rejouer ou renommer les anciennes migrations et de forcer le rattrapage partagé avec `db push --include-all`.
Sur une base entièrement neuve et autorisée, vérifier la cible liée et le plan avant `supabase db push`.
Avant une publication autorisée, appliquer les migrations requises. Avec des données du moteur 3, choisir une version de repli qui les prend en charge.

## Données de test

La base partagée sert la production. Pour un test partagé autorisé, enregistrer le fichier du Drive privé MergeOne du propriétaire dans `.private/shared-qa-credentials.json` (mode `0600`, ignoré par Git). Utiliser le compte et le tenant **ARMY TesterArmy QA**.
Gérer les tenants de test et les affaires à conserver via une migration relue ou un SQL du propriétaire.
Activer `TEST_DATA_PURGE_ENABLED` après application de la migration, déploiement de la route et revue d'un déclenchement à blanc du [workflow de purge](../.github/workflows/purge-test-data.yml).
Pour une affaire en échec, consulter l'avertissement Postgres `purge_test_tenant_drafts failed` et résoudre la cause ou classer l'affaire parmi celles à garder.
Vérifier ensemble la rétention des affaires, la reprise après interruption du lot et le nettoyage différé des objets associés.

## Sauvegarde et restauration

Les binaires Storage sont hors du périmètre de la sauvegarde PostgreSQL.
Renseigner `SUPABASE_DB_URL` pour le [workflow de sauvegarde](../.github/workflows/supabase-backup.yml) avec une connexion directe ou un pooler en mode session et un rôle capable de lire les données à sauvegarder sous RLS. Réserver ces identifiants à l'exploitation.
Garder la clé privée hors GitHub et chaque paire certificat/clé tant que des sauvegardes chiffrées avec elle existent. Vérifier le résultat du workflow, indépendamment de sa planification.

Déchiffrer et inspecter **hors du dépôt, dans un répertoire privé** :

```bash
umask 077
timestamp=AAAAMMJJThhmmssZ
cert_path=/chemin/vers/le-certificat-correspondant.pem
key_path=/chemin/hors-github/la-cle-privee-correspondante.pem
openssl cms -decrypt -binary -inform DER -in "supabase-backup-${timestamp}.tar.gz.cms" \
  -recip "$cert_path" -inkey "$key_path" -out "supabase-backup-${timestamp}.tar.gz"
tar -xzf "supabase-backup-${timestamp}.tar.gz"
pg_restore --list "$timestamp/database.dump"
```

Relire `roles.sql` comme inventaire. Choisir une cible compatible avec les rôles, extensions et objets Supabase, ainsi qu'un compte d'administration distinct. Utiliser `pg_restore --exit-on-error`. Les options `--no-owner` et `--no-privileges` laissent subsister les dépendances des policies et fonctions.
Obtenir une autorisation spécifique pour une restauration distante et nettoyer les dumps en clair après usage.
Qualifier le TLS de production, la rétention, l'absence de secrets dans les logs et la restauration hébergée avec les contrôles de l'environnement concerné. Le contrôle local ne couvre ni ces conditions de production ni les fichiers Storage.

## Reprise des tâches et emails

Appliquer la migration des demandes de matériel avant de déployer le worker qui traite les deux buckets. Pour un métré du forfait ChatGPT local, suivre les [conditions de prise en charge](../docs/testing/chatgpt-local.md#analyse-en-attente-du-mac-autorisé) avant de conclure à un résultat inconnu.
En incident, examiner les compteurs et la file avec un accès autorisé. Vérifier le tenant actif, l'auteur, le bail et le résultat fournisseur avant toute reprise manuelle. Réconcilier un envoi ambigu pour éviter un doublon.
Qualifier toute reprise partielle d'après la file concernée au-delà du statut HTTP et des compteurs.
Garder le secret de déclenchement, les corps bruts et les erreurs fournisseur contenant des données métier hors des logs.
