# Base de données et exploitation

## Pile de développement

Suivre le [démarrage local](../README.md#démarrer) pour utiliser les comptes de test.
La pile persistante est partagée entre les checkouts du même utilisateur. `npm run supabase:local -- destroy --yes` efface la pile et ses données sous `~/.supabase/`. Vérifier l'identité de la pile avant toute intervention.

## Ajouter une migration et régénérer les types

Lire les migrations et les contrôles serveur et RLS du domaine avant d'écrire le SQL et sa régression. Préserver les données existantes et les empreintes des migrations appliquées.

```bash
npx supabase migration new nom_de_la_modification
npm run supabase:manifest:add
npm run supabase:types
```

Relire le diff du schéma et des types. Réutiliser la preuve SQL/RLS produite lors de la génération des types si ses entrées sont toujours les mêmes.
Pour résoudre un conflit de manifeste, conserver les empreintes appliquées et compléter les entrées nouvelles avec `supabase:manifest:add`.

Si une migration plus récente est entrée dans `main`, réconcilier la branche et réhorodater uniquement une migration non appliquée. Relire le diff réécrit avant le commit.

```bash
npm run supabase:migrations:restamp -- supabase/migrations/<fichier>.sql --dry-run
npm run supabase:migrations:restamp -- supabase/migrations/<fichier>.sql
```

## Appliquer sur une base partagée

Après revue et fusion dans `main`, vérifier le projet cible sans afficher ses secrets. Pour une [opération soumise à accord](../AGENTS.md#actions-requiring-the-owners-go), vérifier que l'accord la couvre.
Comparer l'historique de la cible à `main`. Pour le projet partagé, consulter `sharedMigrationDecisions` dans [l'index des applications partagées](../docs/testing/shared-supabase-applications.json). Appliquer dans l'ordre le SQL exact des migrations manquantes retenues pour la cible.
Vérifier ensuite l'historique, les objets ciblés et les advisors de sécurité. Dans ce même index, renseigner la date, le titre, les migrations appliquées par nom exact et les contrôles réellement exécutés dans `checks`.

Les versions historiques courtes peuvent manquer même si leurs effets existent. Examiner le catalogue et l'historique effectifs avant d'appliquer explicitement les migrations nouvelles. Éviter de rejouer ou renommer les anciennes migrations et de forcer le rattrapage partagé avec `db push --include-all`.
Sur une base entièrement neuve et autorisée, vérifier la cible liée et le plan avant `supabase db push`.
Avant une publication autorisée, appliquer les migrations requises. Avec des données du moteur 3, choisir une version de repli qui les prend en charge.

## Données de test

La base partagée sert aussi la production. Gérer les tenants de test et les affaires à conserver via une migration relue ou un SQL du propriétaire.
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
