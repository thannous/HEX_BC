# Normalisation des références produit

À utiliser pour diagnostiquer des collisions de catalogue ou préparer un rattrapage explicitement autorisé.

## Diagnostic

1. Vérifier la cible, son historique et l'état de ses colonnes et index.
2. Exécuter uniquement les sections en lecture seule (0, 1 et 1 bis) de [product-reference-case-collisions.sql](product-reference-case-collisions.sql) pour établir le volume, la taille, les verrous, les collisions et les commandes dépendantes.
3. Examiner les clés étrangères et les dépendances du schéma courant avant toute fusion.
4. Mesurer la durée du verrouillage sur une copie possédée et représentative avant de choisir la fenêtre distante.

## Intervention autorisée

- Faire valider le produit à conserver par le responsable du catalogue. Adapter la section 2 du script à cette fusion, sauvegarder et relire les effets avant chaque commit. La fusion n'est pas automatiquement réversible.
- Si la [migration](../migrations/20260819205115_case_insensitive_product_reference.sql) manque, suivre le [runbook Supabase](../README.md#appliquer-sur-une-base-partagée) pour l'appliquer à l'identique. Si elle est déjà appliquée ou si le verrou est trop coûteux, préparer et tester une intervention corrective compatible.
- Après application, vérifier les valeurs normalisées, la validité des index et le retrait de l'ancien index.
- Sur des fixtures autorisées, qualifier le refus d'un doublon de casse et le rapprochement des imports DPGF en préservant les références et désignations affichées.

## Échec et retour arrière

Relire le catalogue et l'erreur avant de retenter. Après un commit, préserver les colonnes utilisées par l'application et préparer une correction additive ou une restauration autorisée compatible avec les moteurs présents. La sauvegarde PostgreSQL ne couvre pas les fichiers Storage.

Si la collision, ses dépendances ou l'indisponibilité empêchent de poursuivre, transmettre le diagnostic sans données privées au responsable du catalogue et à l'opérateur de la base.
