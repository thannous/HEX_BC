# Frontières de sécurité

Une preuve issue du dépôt décrit les contrôles de la révision examinée. Pour qualifier un environnement déployé, vérifier ses politiques effectives.

## Utilisateur, tenant actif et rôles

Les routes et fonctions serveur doivent contrôler l'acteur, son tenant actif, son rôle, la ressource et l'opération, indépendamment des redirections, boutons masqués ou feature flags.

## Base de données et clients privilégiés

Lire les politiques RLS dans l'ordre des migrations pour déterminer celles qui restent actives. Un privilège administrateur transversal constitue une frontière distincte.
Comme le client service-role contourne les RLS, tout appel doit suivre une autorisation explicite de l'acteur et de la ressource, ou relever d'une capacité interne dédiée.
Une RPC privilégiée doit vérifier les identités fournies par l'appelant et les fonctions internes doivent garder leurs restrictions d'exécution et de `search_path`.

## Documents, portail et effets externes

Valider chaque chemin Storage contre la ressource qui le possède. Une URL signée constitue une capacité temporaire.
Les chemins des plans doivent respecter leur périmètre et la cascade d'un jeu de plans doit préserver l'intégrité de ses liens.
Les workers doivent vérifier leur bail et le tenant actif avant leurs effets externes et refuser les écritures tardives après un remplacement.

## Vérifier une modification

Choisir les preuves selon les vérifications de tenant, rôle, ressource, document ou concurrence que touche la modification. Garder les contrôles SQL/RLS et de concurrence que le navigateur ne peut pas remplacer.
Les anciens diagnostics de plans et la qualification des cascades actuelles ont des périmètres différents. Vérifier la profondeur des chemins, les orphelins et la cascade selon l'opération modifiée.
