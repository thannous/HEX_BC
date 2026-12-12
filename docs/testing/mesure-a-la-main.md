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

**Vérifier la continuité d’une conduite** dans la sélection et dans les
justificatifs d’une lecture automatique. Le total inclut les portions déduites.
La sélection montre leur emplacement en couleur et en indique le nombre par
nature. La fiche de la lecture conserve ce décompte pour chaque ligne.

- Un croisement peut expliquer une interruption alignée de 6 points au plus.
  L’autre réseau doit réellement traverser le vide et se prolonger des deux
  côtés. Un té, deux bouts simplement alignés ou des diamètres incompatibles
  restent séparés.
- Au-delà de 6 points et jusqu’à 64 points, seule une étiquette de conduite
  centrée dans le vide explique l’interruption. Vérifier le sens du texte
  et la correspondance du réseau. Un nom de pièce ne suffit pas.
- Trois tirets établissent un rythme. Au coude, si le rythme concorde de
  chaque côté, la longueur suit les deux branches jusqu’à l’angle droit.

Au clic, l’absence d’étiquette lisible peut laisser les morceaux séparés.
En cas de doute, garder les tronçons visibles et les mesurer un par un.

Avec **Annoter** (**B**), écrire au stylet ou choisir **Texte** et toucher
le plan. **Entrée** valide, **Maj + Entrée** ajoute une ligne. Retrouver
ses annotations sur la même page du même plan, quel que soit le poste.
Elles sont privées et sans effet sur le métré.

Pour contrôler une fenêtre de présentation, dessiner un trait de 400 points
dont seuls 200 points apparaissent dans le cadre. Le clic prend les 200 points
imprimés. Un trait entièrement caché ne se sélectionne pas. Les fenêtres
rectangulaires parallèles aux bords de la page sont découpées exactement.
Pour une découpe oblique, courbe ou percée, vérifier le résultat à l’écran.
Le lecteur utilise le rectangle englobant de la forme et ignore ses trous.

Pour une prise de 150 tracés, interrompre le réseau au premier ou au deuxième
lot de retraits. **Réessayer** confirme uniquement le lot interrompu.
**Annuler** reste disponible pour les tracés encore présents sur la page.

Sur une feuille à plusieurs échelles, la lecture par poste indique le numéro
de vue et le rapport utilisé. Un tracé à cheval sur deux cadres reste incertain.
Deux représentations du même ouvrage restent à vérifier séparément.

Le parcours `MAIN05` vérifie, sur une feuille fictive, les boutons en
portrait et paysage, la cote au stylet et la saisie des 7 m du détail.
Le parcours `MAIN06` contrôle les annotations.
Lancer sur une [pile locale jetable](tester-army-local-development.md).

```sh
node --import tsx scripts/run-tester-army-ci.ts full --app-port 3001 --grep 'MAIN05|MAIN06'
```
