# Banc du lecteur de plan

`npm run takeoff:plan-viewer-bench` mesure le dessin d'un plan dans le détail
d'un poste sur trois planches lourdes et fictives, que
`src/lib/takeoff/bench/heavy-plans/plan.ts` construit en mémoire à chaque
lancement : aucun PDF n'entre dans le dépôt, et la graine fixe redonne les
mêmes octets. « a » : A1, 150 000 segments ; « b » : A0, 800 000 segments ;
« c » : « a » sur un fond scanné de 8 000 × 5 600 pixels. Chromium (Playwright)
dessine chaque planche avec la géométrie et la tuile de détail de l'application,
à la manière d'avant décembre 2026, puis bornes des opérations relevées au
premier zoom ou au premier affichage. Le script imprime les médianes du premier
affichage, du zoom net, des tuiles, de l'aperçu voisin, d'une ouverture suivie
d'une amenée à 4 × et, sous macOS, de la mémoire. Il compare à 4 × et 16 × la
tuile filtrée à la complète (SHA-256 RGBA), bornes relevées à 1 ou 2 pixels par
pixel CSS ou après un premier affichage interrompu. Ne comparer que des durées
mesurées sur une même machine.
