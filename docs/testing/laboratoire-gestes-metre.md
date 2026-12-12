# Laboratoire des gestes du métreur

[Préparer TesterArmy](tester-army-local-development.md). METLAB01 utilise un plan de plomberie fictif, un compte et une affaire jetables. Aucun plan client, appel IA ou accès à une base partagée. Le port par défaut est 3001. Si nécessaire, ajouter `-- --app-port 3159` à la commande de référence.

```sh
npm run takeoff:lab
npm run takeoff:lab -- --record
```

Le premier essai suit cinq sommets sur la feuille 4. Après une remarque, le tracé doit retrouver sa géométrie, son échelle et ses 11,58 m. La réouverture doit montrer une seule mesure et aucune quantité retenue. Le parcours vérifie aussi la lecture d’une note au crayon, l’accès à la légende, les textes en bord de feuille, la palette et une rotation de 15°.

Pour le second essai, attendre la consigne dans Chromium. Poser cinq sommets distincts en trois minutes, puis toucher la feuille à l’emplacement de la remarque dans les deux minutes. Le texte est fixe. Le scénario conserve les positions au lever du pointeur depuis le coin supérieur gauche de la feuille, le type de pointeur et la longueur mesurée. Il ignore les contacts annulés et les frappes.

## Rejouer

Conserver le dossier indiqué sous `.e2e/army/labo-metre/` avant de changer de version. Ouvrir `index.html`, choisir une étape et basculer **Inspecter** pour situer les contrôles. Un clic ouvre la capture originale. Un écart fait échouer la commande.

```sh
essai="/chemin/vers/le/premier/essai"
npm run takeoff:lab -- --replay "$essai/scenario.json" --compare "$essai/resultat.json"
```

Pour créer une autre référence, modifier une copie du scénario et omettre `--compare`. Choisir `resume` parmi `button` et `shortcut` (touche L), et `screen` parmi `portrait`, `landscape` et `desktop`. Le rejeu simule le stylet. Un [essai sur appareil](development-https.md) reste nécessaire pour qualifier le Pencil.

## Itérer

```sh
npm run e2e:army:dev-loop -- start --app-port 3159
npm run takeoff:lab -- --loop
npm run e2e:army:dev-loop -- stop
```

La boucle accepte les mêmes options d’enregistrement et de comparaison. L’arrêter avant la qualification finale. La CI utilise la référence seule.
