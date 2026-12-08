# Espace de travail des outils

Le plan ou le document occupe toute la zone ; les outils flottent par-dessus dans des panneaux. Composants : `src/components/workspace` ; tailles : jetons `--workspace-*`. C'est le registre « atelier » de [registres.md](registres.md).

## Emplacements

| Emplacement | Rôle | Composant |
|---|---|---|
| `canvas` | Le dessin ou le document, sous le reste, avec pointeur, défilement et zoom | Celui de l'écran |
| `top` | Les documents ouverts, le long du bord haut ; ou les écrans d'un outil, en liens | `WorkspaceTabs` ou `WorkspaceNav` |
| `topEnd` | En haut à droite : le nom de l'écran et son action principale | `WorkspaceStrip` |
| `notice` | En haut au centre : un message sur le document, ou les faits d'une page en bandeau. Plusieurs s'empilent. | `WorkspaceNote`, `WorkspaceStrip` |
| `start` | Calques, arborescence, liste | Un ou plusieurs `WorkspacePanel` |
| `end` | Propriétés et détails de la sélection | `WorkspacePanel` |
| `bottom` | La barre d'outils, centrée entre les panneaux | `WorkspaceToolbar` |

Une grille de zones couvre le canvas, `--workspace-inset` pour marge et écart. Les parties flottantes ne se chevauchent pas ; une zone vide laisse passer le pointeur. Placer les panneaux directement : un conteneur pleine hauteur masquerait le canvas.

## Coquille

Pas d'en-tête : dès 64rem, la barre d'état porte le fil d'Ariane puis les faits publiés : `usePageStatus({ sheet, scale, format, page, activity })`. Le plus profond gagne.

Avec l'assistant, le cadre offre dès 64rem une entrée près de la barre d'outils et, au-dessus, une place où il flotte (feuille sous 64rem).

« Plan seul » (près de la barre d'outils, ou M hors saisie) ne laisse, coquille comprise, que plan, barre, bandeau, alertes et entrée de l'assistant. Du `notice` reste ce qui avertit : une note à ton, un bandeau `warns`, une alerte. Éteint à chaque montage ; `planOnly={false}` sans plan.

## Clavier

- F6 passe au volet suivant (canvas, onglets, bandeau, panneaux de gauche puis de droite, barre d'outils) et Maj+F6 au précédent. Chaque volet retrouve son focus. La note n'est pas un volet : son bouton se joint par Tab.
- Sans `onClose`, aucun onglet ne se ferme ; `name` nomme un onglet que son libellé ne distingue pas (deux pages).
- Dans les onglets, les flèches déplacent le focus et Entrée ou Espace ouvre le document. Suppr ou la croix demande la fermeture : l'écran retire l'onglet, ou le garde pour confirmer. Le focus passe à l'onglet voisin ou au canvas après le dernier. La croix sert au pointeur ; l'écran ferme aussi par menu.
- La barre d'outils est un seul arrêt de tabulation, parcouru aux flèches. L'outil actif reste enfoncé ; l'infobulle montre son raccourci, lié par l'écran. Outre `WorkspaceToolButton` (`pressed` : bascule ; `expanded`, `controls` : ouvre un panneau), `WorkspaceToolLink` ouvre une page, `WorkspaceToolbarText` lit une position et `WorkspaceToolAction` pose une décision avec sa touche en indice ; `primary` la met à l'encre, une par écran ; `pressed` en fait un outil qu'on arme et quitte (à l'encre tant qu'il est armé), `compactLabel` ne garde que son icône sous 48rem, et partout où la barre manque de place pour ses mots (ils s'effacent avec ceux des outils nommés). Désactivés, ils restent atteignables (`aria-disabled`). `WorkspaceToolbarSelect` choisit parmi des options depuis une lecture (la page lue) ; `WorkspaceToolbarStack` empile des rangées et laisse le pointeur au plan entre elles. `WorkspaceToolSet` réunit les outils d'un même instrument sur un fond à lui, nommé, à part du zoom ; `text` donne à un `WorkspaceToolButton` un mot à côté de son icône (« Tracer »), le début de son nom, qui reste entier ; quand la barre manque de place là où elle est posée (sa colonne, pas l'écran), les mots s'effacent et chaque outil reste visible.
- Une touche nue ne décide que si `bareKeyMayDecide(event, root)` l'accorde : depuis le travail ou sans focus, jamais depuis `top`, `topEnd`, l'assistant, un champ ou un dialogue (`bareKeyWithheld` est la garde commune, M compris).

## Panneaux

Le titre nomme la région et la replie. `landmark="complementary"` en fait un aside. `count` s'affiche à côté et décrit le bouton sans le renommer. Le corps défile seul, monté même replié ; `footer` reste épinglé dessous et part avec lui. `persistKey` garde le choix dans ce navigateur. `locked` le fige en disant pourquoi. Le contenu se compose avec `workspaceContent` : `bodyClassName={workspaceContent.body}`, des `section` à sous-titre, des lignes `row` de 36 px ; `flush` sans marge (colonnes, `.register-table`).

## Largeurs

Dès 80rem, colonnes de 18rem et 20rem ; de 64rem à 80rem, 16rem et 18rem (`--workspace-panel-width-*-compact`). Sous 64rem, les panneaux deviennent des feuilles au-dessus de la barre d'outils, côte à côte puis empilées sous 40rem, repliées sauf choix fait, une ouverte à la fois : la dernière utilisée (geste ou demande, pas montage) reste. L'écran pilote un panneau par `control` (`useWorkspacePanels`, `useWorkspacePanelState`) : le repli du cadre, hors des choix, finit avec lui, focus au titre. La racine porte alors `data-workspace-narrow`. Un panneau d'outil hors `WorkspacePanel` suit la règle par `useWorkspaceToolSheet(open, close, held)` (`held` vaut `locked`). La note y est pleine largeur, le plan dessous. Le bandeau du haut passe sous les onglets, à droite.

Avec `endResize`, la colonne de droite prend dès 64rem la largeur gardée par l'écran (`value`, `min`, `max`), laissant un tiers au canvas. Son séparateur se glisse ou suit les flèches, Début et Fin. La colonne a la hauteur de ses panneaux : dessous, le plan garde le pointeur.

Une aide de lecture posée sur le plan (« Symboles identiques ») dit son état dans un `WorkspaceCanvasBar` : dans la pile de la barre d'outils quand elle lui prête sa place (la carte de recherche se replie pendant ce temps), sinon flottant en bas au centre de la zone libre (`area`).

La zone libre se lit avec `workspaceFreeArea` ou `useWorkspaceFreeArea(ref)`, qui suit les panneaux ; `watchWorkspaceFreeArea(element, onChange)` prévient un dessin qui s'y ajuste ; `WorkspaceFreeArea` y pose un document à cadre propre.

## Adopter l'espace sur un écran

1. Inscrire la route dans `TOOL_WORKSPACE_ROUTE_PATTERNS` (`src/lib/navigation/dashboard-navigation-mode.ts`) : toute la hauteur que laisse la coquille.
2. Rendre `<Workspace canvasLabel="Plan" canvas={…} … />` avec les seuls emplacements utiles.
3. Garder dans le canvas ce qui suit le pointeur et le zoom ; ce qui se règle ou se consulte va dans un panneau.
