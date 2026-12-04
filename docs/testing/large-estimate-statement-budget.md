# Budgets SQL des grands devis

Les budgets portent sur les statements exécutés sur le même hôte natif
macOS ou Linux, avec charge et échantillons bruts conservés.
Ils n'incluent pas HTTP, PostgREST, sérialisation, affichage ni tous les coûts
de commit. Un dépassement demande de diagnostiquer et corriger l'écriture,
sans augmenter le timeout ni masquer l'échec par une relance.

Le facteur 4 entre le budget local et la cible de copie en CI et en
production est une hypothèse de planification. Une médiane locale ne prédit
pas la durée d’une requête distante.

Depuis un checkout isolé sans fichier `.env` ni cible DB héritée, lancer
`DB_CI_STATEMENT_BUDGET=enforce npm run db:ci:local` sans build concurrent.

Le reçu doit consigner l’hôte, sa charge, la version et l’identité de la
fixture ainsi que les mesures brutes et le premier résultat.
