# Vérifier les mesures à la main

Dans le détail d’un poste, ouvrir **Mesures à la main**. Une échelle
vérifiée ne sert que dans sa vue. Pour un détail sans échelle, choisir
**Poser l’échelle** près de son nom ou sous le tracé concerné. Le message
affiché après le tracé donne aussi accès à cette action sur le plan. Pointer les
deux extrémités d’une cote dans ce détail et saisir sa longueur réelle.
Le total peut alors être retenu pour le poste. Une seule cote manuelle
est conservée par page. La poser dans une autre vue remplace la précédente.

Un tracé qui traverse deux vues doit être découpé. Les cadres exclus
du métré le restent. Sur une page où un poste déjà envoyé comporte
un tracé, la cote est figée.

Avec **Suivre un trait**, la sélection de tous les traits du même style
compte séparément deux parcours symétriques et une seule fois un trait
repassé. Si la lecture atteint sa limite avant la fin d’un parcours,
elle refuse la sélection. Tracer alors les portions à la main.

Le parcours `MAIN05` vérifie, sur une feuille fictive, les boutons en
portrait et paysage, la cote au stylet et la saisie des 7 m du détail.
Lancer sur une [pile locale jetable](tester-army-local-development.md).

```sh
node --import tsx scripts/run-tester-army-ci.ts full --app-port 3001 --grep MAIN05
```
