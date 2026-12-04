# Retrait ponctuel d’un devis accepté vide

Avant d’intervenir sur une base partagée, obtenir l’autorisation pour le cas
précis et une revue indépendante. Établir le périmètre autorisé : tenant,
affaire, version, jeu de plans, fichier, événements de version et entrées
d’audit associées. Vérifier les sauvegardes et les références dans le JSON
ou les systèmes externes, hors du contrôle des clés étrangères.

Passer les identifiants en arguments, sans inscrire d’identité de production
dans la [migration](../../supabase/migrations/20261029090854_retire_empty_accepted_legacy_estimate.sql).

Mesurer localement puis réserver une courte fenêtre de maintenance : pendant
l’appel, les verrous bloquent des écritures pour tous les tenants. Appeler
la fonction dans une transaction courte, sans interaction entre instructions :

```sql
BEGIN;
SET LOCAL statement_timeout = '10s';
SELECT private.retire_empty_accepted_legacy_estimate(...);
COMMIT;
```

En cas d’erreur, annuler la transaction et vérifier l’état avant toute reprise.
En cas de verrou occupé, attendre la fin du traitement, par exemple un
autovacuum ou un `ANALYZE`. Après une réponse incertaine, vérifier l’état avant
de décider d’une reprise.

Après succès, vérifier indépendamment l’absence de la version, la conservation
de l’affaire, du jeu, du fichier, des objets Storage et des journaux, ainsi
que la définition et les droits du garde. Vérifier aussi la présence et le
contenu des octets du fichier hors transaction.

Créer ensuite une nouvelle migration pour retirer la capacité :

```sql
revoke all on function private.retire_empty_accepted_legacy_estimate(uuid, uuid, uuid, uuid, uuid, uuid[], uuid[]) from public, anon, authenticated, service_role;
drop function private.retire_empty_accepted_legacy_estimate(uuid, uuid, uuid, uuid, uuid[], uuid[]);
```

La génération des types et le manifeste doivent correspondre à chaque état livré.
