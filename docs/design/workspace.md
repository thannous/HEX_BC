# Espace de travail des outils

Le plan ou le document occupe toute la zone, et les outils flottent par-dessus dans des panneaux. Les composants vivent dans `src/components/workspace` et leurs tailles viennent des jetons `--workspace-*` de `src/styles/tokens.css`.

## Emplacements

| Emplacement | Rôle | Composant |
|---|---|---|
| `canvas` | Le dessin ou le document, sous tout le reste. Il garde son propre pointeur, son défilement et son zoom. | Celui de l'écran |
| `top` | Les documents ouverts, le long du bord haut | `WorkspaceTabs` |
| `start` | Calques, arborescence, liste | Un ou plusieurs `WorkspacePanel` |
| `end` | Propriétés et détails de la sélection | `WorkspacePanel` |
| `bottom` | La barre d'outils, centrée entre les panneaux | `WorkspaceToolbar` |

Une grille de zones recouvre le canvas avec `--workspace-inset` comme marge et comme écart. Les parties flottantes ne se chevauchent donc jamais, et une zone vide laisse passer le pointeur vers le canvas.

## Clavier

- F6 passe au volet suivant (canvas, onglets, panneaux de gauche, panneaux de droite, barre d'outils) et Maj+F6 au précédent. Chaque volet retrouve l'élément qui y avait le focus.
- Dans les onglets, les flèches déplacent le focus, Entrée ou Espace ouvre le document, et Suppr le ferme. Le focus passe alors à l'onglet voisin.
- La barre d'outils occupe un seul arrêt de tabulation et ses outils se parcourent avec les flèches. L'outil actif reste enfoncé, et l'infobulle montre son raccourci sans le lier : l'écran le lie lui-même.

## Panneaux

Le titre nomme la région et sert de bouton pour la replier. Le corps défile seul et reste monté une fois replié. Avec `persistKey`, le choix est conservé dans ce navigateur. Sous 64rem, les panneaux latéraux deviennent des feuilles posées au-dessus de la barre d'outils, côte à côte puis empilées sur un téléphone. Ils démarrent repliés, sauf choix enregistré.

## Adopter l'espace sur un écran

1. Inscrire la route dans `TOOL_WORKSPACE_ROUTE_PATTERNS` (`src/lib/navigation/dashboard-navigation-mode.ts`), qui lui donne toute la hauteur entre les barres de la coquille.
2. Rendre `<Workspace canvasLabel="Plan" canvas={…} start={…} end={…} top={…} bottom={…} />` et ne remplir que les emplacements utiles.
3. Garder dans le canvas ce qui suit le pointeur et le zoom. Ce qui se règle ou se consulte va dans un panneau.
