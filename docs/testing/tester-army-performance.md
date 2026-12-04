# Mesurer les performances navigateur

Comparer le même parcours, les mêmes données et le même environnement avant
et après. Identifier la révision, le build, le runtime, le navigateur, la
charge de l’hôte et l’état des caches. Pour une décision de performance,
conserver sept échantillons bruts appariés et leur médiane. Réserver les
séries plus courtes au diagnostic.
[Budgets SQL](large-estimate-statement-budget.md).

## Préparation du profil de production

Utiliser une pile locale possédée. Un backend partagé requiert un périmètre de
fixtures et d’écritures autorisé. Le hub peut écrire des projections et
événements d’audit. Pour le benchmark affaire, borner ces écritures à la
fixture dédiée et conserver son reçu pour garder la même référence.
[Données de test](../../supabase/README.md#données-de-test).

Le mode live reprend l’état du serveur existant. Pour comparer à froid,
contrôler le build et l’état initial.

## Interprétation et preuves

Un temps clic-vers-contenu inclut la cadence de lecture du runner.
Les Long Animation Frames aident à diagnostiquer une interaction lente
en laboratoire. Pour le terrain, prendre l’INP comme valeur de référence et
l’attribution comme aide au diagnostic. Garder les URL sensibles hors des
métriques publiées.

Un viewport mobile mesure le navigateur. La grille injectée mesure la saisie
avec les écritures bloquées. Après optimisation, vérifier sur le parcours
métier l’ouverture des dialogues, le focus et la persistance s’ils sont touchés.

Conserver les erreurs et les variations avec le rapport. Référencer les
archives depuis `outputs/` sans recopier les médias. Pour conclure sur les
percentiles en production, mesurer en production.
