# Vérifier les mesures à la main

Dans le détail du poste, ouvrir **Mesures à la main**. Choisir **Poser
l’échelle** près du nom de la vue ou sous le tracé. Pointer les bouts
d’une cote puis saisir sa longueur réelle pour retenir le total. L’échelle
vérifiée vaut pour cette vue seule. Poser une cote manuelle dans une autre
vue remplace la précédente sur la page.

Un tracé qui traverse deux vues doit être découpé. Les cadres exclus
du métré le restent. Sur une page où un poste déjà envoyé comporte
un tracé, la cote est figée.

Avec **Suivre un trait**, la sélection de tous les traits du même style
compte séparément deux parcours symétriques et une seule fois un trait
repassé. Si la lecture atteint sa limite avant la fin d’un parcours,
elle refuse la sélection. Tracer alors les portions à la main.

Avec **Annoter** (**B**), écrire au stylet ou choisir **Texte** et toucher
le plan. **Entrée** valide, **Maj + Entrée** ajoute une ligne. Retrouver
ses annotations sur la même page du même plan, quel que soit le poste.
Elles sont privées et sans effet sur le métré.

`MAIN05` vérifie la cote au stylet en portrait et paysage, `MAIN06`
les annotations.
Lancer sur une [pile locale jetable](tester-army-local-development.md).

```sh
node --import tsx scripts/run-tester-army-ci.ts full --app-port 3001 --grep 'MAIN05|MAIN06'
```
