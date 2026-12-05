# Espace de travail des outils

Le plan ou le document occupe toute la zone, et les outils flottent par-dessus dans des panneaux. Les composants vivent dans `src/components/workspace` et leurs tailles viennent des jetons `--workspace-*` de `src/styles/tokens.css`. C'est le registre « atelier » de [registres.md](registres.md).

## Emplacements

| Emplacement | Rôle | Composant |
|---|---|---|
| `canvas` | Le dessin ou le document, sous tout le reste, avec son pointeur, son défilement et son zoom. Le fond de table pointillé l'entoure. | Celui de l'écran |
| `top` | Les documents ouverts, le long du bord haut ; ou les écrans d'un outil, en liens | `WorkspaceTabs` ou `WorkspaceNav` |
| `topEnd` | En haut à droite : le nom de l'écran et son action principale | `WorkspaceStrip` |
| `notice` | En haut au centre du canvas : un message sur le document, ou les faits d'une page sur un bandeau. Plusieurs s'empilent. | `WorkspaceNote`, `WorkspaceStrip` |
| `start` | Calques, arborescence, liste | Un ou plusieurs `WorkspacePanel` |
| `end` | Propriétés et détails de la sélection | `WorkspacePanel` |
| `bottom` | La barre d'outils, centrée entre les panneaux | `WorkspaceToolbar` |

Une grille de zones recouvre le canvas avec `--workspace-inset` comme marge et comme écart. Les parties flottantes ne se chevauchent jamais, et une zone vide laisse passer le pointeur. Placer les panneaux directement dans leur emplacement : un conteneur pleine hauteur masquerait le canvas.

## Clavier

- F6 passe au volet suivant (canvas, onglets, bandeau, panneaux de gauche puis de droite, barre d'outils) et Maj+F6 au précédent. Chaque volet retrouve son focus. La note n'est pas un volet : son bouton se joint par Tab.
- Sans `onClose`, aucun onglet ne se ferme ; `name` donne à un onglet son nom accessible quand le libellé ne le distingue pas (deux pages d'un même plan).
- Dans les onglets, les flèches déplacent le focus et Entrée ou Espace ouvre le document. Suppr ou la croix demande la fermeture : l'écran retire l'onglet, ou le garde s'il doit d'abord confirmer. Le focus passe à l'onglet voisin, ou au canvas après le dernier. La croix ne sert qu'au pointeur : un écran utilisé avec un lecteur d'écran tactile propose aussi la fermeture dans son propre menu.
- La barre d'outils est un seul arrêt de tabulation, parcouru aux flèches. L'outil actif reste enfoncé ; l'infobulle montre son raccourci, que l'écran lie lui-même. Outre `WorkspaceToolButton` (`pressed` : bascule ; `expanded`, `controls` : ouvre un panneau), `WorkspaceToolLink` ouvre une page, `WorkspaceToolbarText` lit une position et `WorkspaceToolAction` pose une décision avec sa touche en indice ; `primary` la met à l'encre, une par écran. Désactivés, les outils restent atteignables (`aria-disabled`).

## Panneaux

Le titre nomme la région et, bouton, la replie. `landmark="complementary"` en fait un aside, pour le détail de la sélection. `count` s'affiche à côté et décrit le bouton sans le renommer. Le corps défile seul et reste monté une fois replié ; `footer` reste épinglé dessous et disparaît avec lui. Avec `persistKey`, ce navigateur garde le choix. `locked` le fige en disant pourquoi. Le contenu se compose avec `workspaceContent` : `bodyClassName={workspaceContent.body}`, des `section` à sous-titre, des lignes `row` de 36 px ; `flush` sans marge (colonnes, `.register-table`).

## Largeurs

De 80rem, les colonnes mesurent 18rem et 20rem ; entre 64rem et 80rem, 16rem et 18rem (`--workspace-panel-width-*-compact`). Sous 64rem, les panneaux deviennent des feuilles posées au-dessus de la barre d'outils, côte à côte puis empilées sous 40rem, repliées au départ sauf choix déjà fait. La note y prend toute la largeur sous la rangée du haut. Le bandeau du haut passe sous les onglets, à droite, dès que les deux ne tiennent plus sur une ligne.

Avec `endResize`, la colonne de droite prend dès 64rem la largeur que l'écran garde (`value`, `min`), sans laisser au canvas moins d'un tiers de l'espace. Son séparateur se glisse, ou se règle aux flèches (gauche élargit), Début et Fin.

La zone libre du canvas se lit avec `workspaceFreeArea` ou `useWorkspaceFreeArea(ref)`, qui suit les panneaux ; `WorkspaceFreeArea` y pose un document à cadre propre.

## Adopter l'espace sur un écran

1. Inscrire la route dans `TOOL_WORKSPACE_ROUTE_PATTERNS` (`src/lib/navigation/dashboard-navigation-mode.ts`), qui lui donne toute la hauteur entre les barres de la coquille.
2. Rendre `<Workspace canvasLabel="Plan" canvas={…} top={…} topEnd={…} start={…} end={…} bottom={…} />` et ne remplir que les emplacements utiles.
3. Garder dans le canvas ce qui suit le pointeur et le zoom. Ce qui se règle ou se consulte va dans un panneau.
