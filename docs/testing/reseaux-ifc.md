# Vérifier le relevé des réseaux IFC

Ouvrir la maquette du dossier, puis **Vue 3D et quantités**. Dans **Réseaux à garder**, chercher un nom ou une abréviation. Le choix couvre tous les niveaux et toutes les classes. Les deux filtres sous le choix affinent la vue et le relevé du moment.

Un élément rattaché à plusieurs réseaux figure une seule fois dans **Plusieurs réseaux**. Écarter un réseau décoche aussi cette ligne. La vérifier avant de la recocher. **Sans réseau** regroupe les éléments sans affectation lisible.

Sur la maquette fictive de cinq tubes, choisir **Tout écarter**, cocher **Eau froide du jardin** et enregistrer. Rouvrir la pièce et vérifier que le dessin, les quantités et le CSV gardent un seul tube de 1 m. **Copier le relevé BIM** permet de le coller dans le relevé du poste pour le vérifier avant de le retenir. Si le relevé dépasse la taille que le poste peut lire, réduire le périmètre avant la copie.

La lecture seule permet de tester un filtre temporaire. Si une autre personne a enregistré un choix entre-temps, rouvrir la pièce pour retrouver la sélection enregistrée. Un choix d’une autre version de la maquette ne s’applique jamais automatiquement.

Les parcours `CAD05` et `CAD09` vérifient ces exemples sur une [pile locale jetable](tester-army-local-development.md).

```sh
node --import tsx scripts/run-tester-army-ci.ts full --app-port 3001 --grep 'CAD05|CAD09'
```
