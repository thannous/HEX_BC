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
| `startRail` | Dès 64rem, les outils du plan en barre d'icônes, bord gauche, toute la hauteur | `WorkspaceRail` |
| `endRail` | Dès 64rem, un bouton par fenêtre, bord droit | `WorkspaceRail`, `WorkspaceRailWindow` |

Une grille de zones couvre le canvas, `--workspace-inset` pour marge et écart. Les parties flottantes ne se chevauchent pas ; une zone vide laisse passer le pointeur. Placer les panneaux directement : un conteneur pleine hauteur masquerait le canvas.

## Rails et fenêtres

Facultatifs : un écran qui n'en donne pas ne change pas. Dès 64rem, les rails encadrent la grille, qui garde sa marge entre eux ; sous 64rem ils ne sont pas rendus et l'écran compose `start`, `end` et `bottom` comme avant (`onNarrowChange` le lui dit).

- Rail gauche : les outils de la barre du bas, réunis par `WorkspaceRailGroup` ; `foot` tient le bas (zoom, « Ajuster »). Le premier outil est le mode neutre de l'écran (« Déplacer le plan »), enfoncé quand rien n'est armé ; y revenir quitte l'outil armé comme son propre bouton. Un lien n'est jamais enfoncé.
- Rail droit : un `WorkspaceRailWindow` par fenêtre, dans l'ordre où elles s'empilent. `badge` compte, `dot` signale ; `detail` le dit en mots. `locked` retient la fenêtre comme elle est tant qu'une tâche en a besoin (un geste attendu sur le plan) : le bouton reste atteignable, annoncé désactivé, la raison en description.
- Avec un `endRail`, chaque `WorkspacePanel` de `end` est une fenêtre : une seule colonne contre le rail, dans l'ordre donné, plusieurs ouvertes à la fois, la colonne et chaque fenêtre redimensionnables (« Largeurs »). Elle se ferme par son bouton ou par la croix de son titre, et le focus revient au bouton ; sans fenêtre, la colonne part. L'écran pilote chacune par `control` et donne son `id` au bouton ; hors `WorkspacePanel`, `useWorkspaceWindowed()` et `WorkspaceWindowClose` font la même fenêtre.
- En bas ne restent que les cartes posées sur le plan et l'entrée de l'assistant, centrées dans la zone libre.

## Coquille

Pas d'en-tête : dès 64rem, la barre d'état porte le fil d'Ariane puis les faits publiés : `usePageStatus({ sheet, scale, format, page, activity })`. Le plus profond gagne.

Avec l'assistant, le cadre offre dès 64rem une entrée près de la barre d'outils et, au-dessus, une place où il flotte (feuille sous 64rem).

« Plan seul » (près de la barre d'outils, dernier outil du rail gauche quand il y en a un, ou M hors saisie) ne laisse, coquille comprise, que plan, barre ou rail gauche, bandeau, alertes et entrée de l'assistant ; le rail droit et ses fenêtres partent, le focus quitte ce qui se masque. Du `notice` reste ce qui avertit : une note à ton, un bandeau `warns`, une alerte. Éteint à chaque montage ; `planOnly={false}` sans plan.

## Clavier

- F6 passe au volet suivant (canvas, rail gauche, onglets, bandeau, panneaux de gauche puis de droite ou fenêtres ouvertes dans l'ordre du rail, barre d'outils, rail droit) et Maj+F6 au précédent. Chaque volet retrouve son focus. La note n'est pas un volet : son bouton se joint par Tab.
- Sans `onClose`, aucun onglet ne se ferme ; `name` nomme un onglet que son libellé ne distingue pas (deux pages).
- Dans les onglets, les flèches déplacent le focus et Entrée ou Espace ouvre le document. Suppr ou la croix demande la fermeture : l'écran retire l'onglet, ou le garde pour confirmer. Le focus passe à l'onglet voisin ou au canvas après le dernier. La croix sert au pointeur ; l'écran ferme aussi par menu.
- La barre d'outils est un seul arrêt de tabulation, parcouru aux flèches ; un rail aussi, par Haut et Bas, Début et Fin. L'outil actif reste enfoncé ; l'infobulle montre son raccourci, lié par l'écran. Outre `WorkspaceToolButton` (`pressed` : bascule ; `expanded`, `controls` : ouvre un panneau), `WorkspaceToolLink` ouvre une page, `WorkspaceToolbarText` lit une position et `WorkspaceToolAction` pose une décision avec sa touche en indice ; `primary` la met à l'encre, une par écran ; `pressed` en fait un outil qu'on arme et quitte (à l'encre tant qu'il est armé), `compactLabel` ne garde que son icône sous 48rem, et partout où la barre manque de place pour ses mots (ils s'effacent avec ceux des outils nommés). Désactivés, ils restent atteignables (`aria-disabled`). `WorkspaceToolbarSelect` choisit parmi des options depuis une lecture (la page lue) ; `WorkspaceToolbarStack` empile des rangées et laisse le pointeur au plan entre elles. `WorkspaceToolSet` réunit les outils d'un même instrument sur un fond à lui, nommé, à part du zoom ; `text` donne à un `WorkspaceToolButton` un mot à côté de son icône (« Tracer »), le début de son nom, qui reste entier ; quand la barre manque de place là où elle est posée (sa colonne, pas l'écran), les mots s'effacent et chaque outil reste visible.
- Une touche nue ne décide que si `bareKeyMayDecide(event, root)` l'accorde : depuis le travail ou sans focus, jamais depuis `top`, `topEnd`, l'assistant, un champ ou un dialogue (`bareKeyWithheld` est la garde commune, M compris).
- Une liste que sa fenêtre peut fermer garde ses touches : l'écran les écoute au document sous cette garde. Aucune n'agit tant qu'un outil du plan est armé. Une touche de décision ne décide que si la fenêtre qui montre ce qu'elle décide est ouverte : fermée, la première pression l'ouvre, la suivante décide. Échap n'est pas lu au document. Ouverte et au focus, la liste répond elle-même.

## Panneaux

Le titre nomme la région et la replie. `landmark="complementary"` en fait un aside. `count` s'affiche à côté et décrit le bouton sans le renommer. Le corps défile seul, monté même replié ; `footer` reste épinglé dessous et part avec lui. `persistKey` garde le choix dans ce navigateur. `locked` le fige en disant pourquoi. Le contenu se compose avec `workspaceContent` : `bodyClassName={workspaceContent.body}`, des `section` à sous-titre, des lignes `row` de 36 px ; `flush` sans marge (colonnes, `.register-table`).

## Largeurs

Dès 80rem, colonnes de 18rem et 20rem ; de 64rem à 80rem, 16rem et 18rem (`--workspace-panel-width-*-compact`). Sous 64rem, les panneaux deviennent des feuilles au-dessus de la barre d'outils, côte à côte puis empilées sous 40rem, repliées sauf choix fait, une ouverte à la fois : la dernière utilisée (geste ou demande, pas montage) reste. L'écran pilote un panneau par `control` (`useWorkspacePanels`, `useWorkspacePanelState`) : le repli du cadre, hors des choix, finit avec lui, focus au titre. La racine porte alors `data-workspace-narrow`. Un panneau d'outil hors `WorkspacePanel` suit la règle par `useWorkspaceToolSheet(open, close, held)` (`held` vaut `locked`). La note y est pleine largeur, le plan dessous. Le bandeau du haut passe sous les onglets, à droite.

Avec `endResize`, la colonne de droite prend dès 64rem la largeur gardée par l'écran (`value`, `min`, `max`), laissant un tiers au canvas. Son séparateur se glisse ou suit les flèches, Début et Fin. La colonne a la hauteur de ses panneaux : dessous, le plan garde le pointeur.

Une colonne de fenêtres (`endRail`) se redimensionne sans `endResize` : le cadre garde sa largeur. Dès 64rem :

- Le séparateur « Largeur des fenêtres » longe son bord intérieur : de la largeur du jeton (le minimum) jusqu'à laisser un tiers au canvas.
- Chaque fenêtre a sous elle une poignée nommée `Hauteur de la fenêtre « titre »`, sans plafond propre : `WorkspacePanel` la pose, une fenêtre hors `WorkspacePanel` rend `WorkspaceWindowGrip` en enfant direct. Une fenêtre dimensionnée garde sa hauteur et défile dedans, jamais plus haute que la place sous son haut ; les autres se partagent le reste et cèdent les premières, puis elle cède à son tour : la colonne ne dépasse jamais.
- Gestes : souris, stylet ou doigt, un pointeur à la fois ; un appui donne le focus. Au stylet ou au doigt, la cible s'élargit hors du travail : 12 px sur le plan près de la colonne, 44 px sous le pied d'une fenêtre, à peine sur son bord. Flèches d'un pas, Début, Fin ; Entrée, double-clic ou double appui pour revenir à la taille d'origine. Un geste que le système annule rend la taille d'avant.
- Pendant un glissement, la racine porte `data-workspace-resizing` : la zone libre attend la fin pour se mesurer une fois.
- Mémoire : dans ce navigateur, la largeur par écran (`sizesKey`) et la hauteur par `id` de fenêtre. La première page rendue est celle du serveur, la taille gardée vient juste après.
- Sous 64rem, rien ne change : les feuilles gardent leur règle.

Une aide de lecture posée sur le plan (« Symboles identiques ») dit son état dans un `WorkspaceCanvasBar` : dans la pile de la barre d'outils quand elle lui prête sa place (la carte de recherche se replie pendant ce temps), sinon flottant en bas au centre de la zone libre (`area`).

La zone libre se lit avec `workspaceFreeArea` ou `useWorkspaceFreeArea(ref)`, qui suit les panneaux, les rails et les fenêtres (en ouvrir ou fermer une réajuste une page ajustée) ; `watchWorkspaceFreeArea(element, onChange)` prévient un dessin qui s'y ajuste ; `WorkspaceFreeArea` y pose un document à cadre propre.

## Adopter l'espace sur un écran

1. Inscrire la route dans `TOOL_WORKSPACE_ROUTE_PATTERNS` (`src/lib/navigation/dashboard-navigation-mode.ts`) : toute la hauteur que laisse la coquille.
2. Rendre `<Workspace canvasLabel="Plan" canvas={…} … />` avec les seuls emplacements utiles.
3. Garder dans le canvas ce qui suit le pointeur et le zoom ; ce qui se règle ou se consulte va dans un panneau.
