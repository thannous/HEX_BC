# Registres et pièces communes

La direction « Papier & instruments » a deux registres : un écran en choisit un et compose les pièces ci-dessous (valeurs : `src/styles/tokens.css`).

| | Synthèse | Atelier |
|---|---|---|
| Pour | Les pages de vue d'ensemble : affaire, dossier, listes | Les écrans d'outil : métré, revue, devis |
| Titre | Lora 28 / 500, un par écran | Panneau : Geist 13 / 600 |
| Carte | « Posée » : papier, filet, rayon 16, sans ombre | « Flottante » : filet et `--shadow-md` sur le plan ([workspace.md](workspace.md)) |
| Ligne | 44 px, texte 14 | 36 px, texte 13, données 12 |
| Chiffre | 36 / 500, un par carte | 32 / 500 |

## Pièces

| Pièce | Quand |
|---|---|
| `StateSign` (`ui/state-sign`) | Un état : validé, proposé, bloquant, saisie manuelle. Toujours à côté de son mot. |
| `Badge` (`ui/badge`) | Une étiquette d'état ou de catégorie : fond teinté, texte sombre de la même teinte. |
| `KeyFigure` (`ui/key-figure`) | Le chiffre clé d'une carte ou d'un panneau, avec sa ligne méta, son unité et sa note ; `tone` s'il dit un état. Sans chiffre, un tiret, unité à côté. |
| `KeyFigureGrid` (`ui/key-figure-grid`) | Les chiffres d'une période, filets entre eux. |
| `StackedBar` (`ui/stacked-bar`) | Les parts d'un total sur un filet, nommé et décrit ; `StackedBarSwatch` pour sa légende. |
| `RegisterPageHeader` (`ui/register-page-header`) | L'en-tête d'une page de synthèse : méta, titre, étiquette, actions. L'écran lui remet ses actions nues : l'en-tête tient leur rangée, qui passe à la ligne. |
| `JourneySectionHeader` (`journey/JourneyPage`) | Une section sous ce titre : h2 Geist 22 / 600, étiquette, une ligne de faits, actions. |
| `RegisterCard` (`ui/register-card`) | Une carte posée nommée par son titre (sans titre sous un en-tête de section), avec son fait et son pied (`fact` et `actions` exigent un titre) ; `RegisterTableScroll` et `RegisterCardNote` pour son tableau ou sa phrase vide. |
| `CellInput` (`ui/cell-input`) | Un champ lu comme une cellule de tableau. |
| `StickyActionBar` (`ui/sticky-action-bar`) | Les actions d'une longue page au pied de l'écran, l'état du travail à gauche. Toute barre collée en bas porte `data-page-bottom-band` : l'assistant flotte au-dessus. |
| `TaskDialogContent` (`ui/task-dialog`) | Le cadre d'une tâche en dialogue : titre et ligne méta figés, corps seul défilant, pied avec la note à gauche et les actions à droite, une seule à l'encre ; `opensInField` : ouvert dans son premier champ. |
| `TaskOutcome`, `TaskSection`, `TaskReason` (`ui/task-dialog`) | Dans ce cadre : le résultat d'abord, les parties titrées avec leur compte, la raison qui retient la confirmation. |
| `DefinitionList` (`ui/definition-list`) | Le détail d'un chiffre ou d'une sélection : terme à gauche, valeur à droite ; une valeur longue (`OneLine`) prend la place laissée. |
| `Steps` (`ui/steps`) | Des étapes numérotées : texte, à choisir (`mode="select"`) ou à déplier (`mode="expand"`), état, étiquette, barre hachurée de l'étape en cours. |
| `NumberedItems` (`ui/numbered-items`) | Des points numérotés à traiter ou à préciser : titre, étiquette, phrase, action, et ce qu'un point ouvre sous son action (`content`), sur toute sa largeur. |
| `ChoiceChips`, `Chip`, `ChipRow` (`ui/chips`) | Au doigt ou au crayon : un choix parmi quelques mots courts (une unité), qui reste enfoncé ; ou un mot qui agit d'un toucher (un motif). 44 px au toucher, texte à la ligne ; `size="compact"` tient une rangée dans une carte étroite. |
| `OneLine` (`ui/one-line`) | Un nom de fichier ou un libellé long : une ligne, le texte entier en titre. |
| `Disclosure` (`ui/disclosure`) | Ce qu'une page garde replié : ligne discrète, chevron, libellé et compte, contenu sous un filet, que la recherche du navigateur ouvre ; repliée d'elle-même, elle rend le focus à son bouton. Jamais `details`. |
| `registerColumnTells` (`ui/register-columns`) | Une colonne de registre vide partout, ou qui répète sur chaque ligne celle du dessus, n'est pas montrée ; une liste mêlée la garde. |
| `RevealOnHash` (`ui/reveal-on-hash`) | La partie qu'une adresse nomme (`#id`), arrivée après le saut du navigateur : mise en vue et focus, si l'on n'a pas agi. |
| `.typo-meta`, `.typo-data` | La ligne méta (mono 11, capitales) ; les quantités, repères et sources (mono 12, tabulaire). |
| `.register-table` | Un tableau dans une carte : en-têtes méta, lignes d'une ligne, filets, colonnes alignées. `data-figure` aligne un chiffre à droite, `data-sticky` fige une colonne, `data-fold-below` (cadre `.register-table-frame`) replie une colonne secondaire ; un en-tête de ligne (`th scope="row"`) se lit comme une cellule, la ligne visée par l'adresse (`aria-current="true"`) est sur Sable. |
| `WorkspaceFreeArea`, `workspaceFreeArea` | Un document ou un plan posé dans la part du canvas qu'aucune partie flottante ne couvre. |
| `WorkspaceToolSet`, `WorkspaceToolButton` avec `text` | Un instrument de la barre d'outils (la mesure à la main) lu comme un ensemble, à part du zoom ; ses outils nommés d'un mot tant que la barre en a la place là où elle est posée. |
| `WorkspaceCanvasBar`, `WorkspaceCanvasBarButton` | L'état d'une aide posée sur le dessin et ses quelques actions, en bas au centre de la zone libre : statut annoncé poliment, pressions gardées (le plan ne glisse ni n'entend de toucher dessous). |
| `WorkspaceNav`, `WorkspaceToolAction`, `endResize` | Les écrans d'un outil en onglets-liens ; une décision en toutes lettres avec sa touche ; une colonne de résultats élargissable. |
| `Workspace` et ses parties | L'écran d'outil : plan plein cadre, panneaux, onglets, bandeau, note, barre d'outils, contenu `workspaceContent` : voir [workspace.md](workspace.md). |

## La règle

Un écran compose ces pièces. Une pièce qui manque s'ajoute au kit, avec son test et une ligne ici, pas à l'écran.
