# Vérifier les mesures à la main

Dans le détail du poste, ouvrir **Mesures à la main**. Choisir **Poser
l’échelle** près du nom de la vue ou sous le tracé. Pointer les bouts
d’une cote puis saisir sa longueur réelle pour retenir le total. L’échelle
vérifiée vaut pour cette vue seule. Poser une cote manuelle dans une autre
vue remplace la précédente sur la page.

Découper un tracé qui traverse deux vues. La lecture par poste indique
la vue et l’échelle utilisées. Une portion ambiguë reste à vérifier. Les cadres exclus
du métré le restent. Sur une page où un poste déjà envoyé comporte
un tracé, la cote est figée.

Avec **Suivre un trait**, la sélection de tous les traits du même style
compte séparément deux parcours symétriques et une seule fois un trait
repassé. Si la lecture atteint sa limite avant la fin d’un parcours,
elle refuse la sélection. Tracer alors les portions à la main.

Après une panne pendant l’annulation de 150 tracés, **Réessayer** confirme
le lot interrompu. **Annuler** reste disponible pour la suite.

Au clic, contrôler les raccords colorés avant de prendre la longueur.
Les justificatifs de lecture les comptent aussi par nature.

- Une conduite qui traverse un vide de 6 points au plus peut expliquer
  une coupure. Vérifier que les deux réseaux restent distincts.
- Jusqu’à 64 points, une étiquette de conduite doit couvrir le vide.
  Sans étiquette lisible, mesurer les morceaux séparément.
- Au coude, des tirets de même rythme de chaque côté permettent de
  suivre l’angle droit.

Tester une fenêtre rectangulaire qui laisse voir 200 des 400 points
d’un trait. Le clic prend les 200 points visibles. Pour une découpe
oblique ou courbe, vérifier les bords et les trous à l’œil. Le lecteur
utilise le rectangle englobant.

Avec **Annoter** (**B**), écrire au stylet ou choisir **Texte** et toucher
le plan. **Entrée** valide, **Maj + Entrée** ajoute une ligne. Retrouver
ses annotations sur la même page du même plan, quel que soit le poste.
Elles sont privées et sans effet sur le métré.

En [local](tester-army-local-development.md), `MAIN05` teste la cote
au stylet en portrait et paysage, `MAIN06` les annotations.
[Rejouer la reprise](laboratoire-gestes-metre.md).

```sh
node --import tsx scripts/run-tester-army-ci.ts full --app-port 3001 --grep 'MAIN05|MAIN06'
```
