# Registres et pièces communes

La direction « Papier & instruments » a deux registres. Un écran en choisit un et compose les pièces ci-dessous ; les valeurs viennent de `src/styles/tokens.css`.

| | Synthèse | Atelier |
|---|---|---|
| Pour | Les pages de vue d'ensemble : affaire, dossier, listes | Les écrans d'outil : métré, revue, devis |
| Titre | Lora 28 / 500, un par écran | Panneau : Geist 13 / 600 |
| Carte | « Posée » : papier, filet, rayon 16, sans ombre | « Flottante » : filet et `--shadow-md` sur le plan ([workspace.md](workspace.md)) |
| Ligne | 44 px, texte 14 | 36 px, texte 13, données 12 |
| Chiffre | 36 / 500, un par carte | 32 / 500 |

## Pièces

| Pièce | Quand | Usage |
|---|---|---|
| `StateSign` (`ui/state-sign`) | Un état : validé, proposé, bloquant, saisie manuelle. Toujours à côté de son mot. | `<StateSign kind="proposed" />À valider` |
| `Badge` (`ui/badge`) | Une étiquette d'état ou de catégorie : fond teinté, texte sombre de la même teinte. | `<Badge variant="warning">À trancher</Badge>` |
| `KeyFigure` (`ui/key-figure`) | Le chiffre clé d'une carte ou d'un panneau, avec sa ligne méta, son unité et sa note ; `tone` s'il dit un état. | `<KeyFigure size="atelier" label="Eau froide" value="48,60" unit="ml mesurés" />` |
| `KeyFigureGrid` (`ui/key-figure-grid`) | Les chiffres d'une période, filets entre eux. | `<KeyFigureGrid>{figures}</KeyFigureGrid>` |
| `StackedBar` (`ui/stacked-bar`) | Les parts d'un total sur un filet de 6 px, nommé et décrit ; `StackedBarSwatch` pour sa légende. | `<StackedBar label="Répartition" segments={[{ value: 26, tone: "ink", label: "Fournitures" }]} />` |
| `RegisterPageHeader` (`ui/register-page-header`) | L'en-tête d'une page de synthèse : méta, titre, étiquette, actions. | `<RegisterPageHeader meta="Administration" title="Suivi" />` |
| `RegisterCard` (`ui/register-card`) | Une carte posée nommée par son titre, avec son fait et son pied ; `RegisterTableScroll` et `RegisterCardNote` pour son tableau ou sa phrase vide. | `<RegisterCard flush title="Réseaux" fact="8 postes">` |
| `CellInput` (`ui/cell-input`) | Un champ lu comme une cellule de tableau. | `<CellInput aria-label="Unité" value={unit} />` |
| `StickyActionBar` (`ui/sticky-action-bar`) | Les actions d'une longue page au pied de l'écran, l'état du travail à gauche. | `<StickyActionBar label="Publication" status={state}>` |
| `DefinitionList` (`ui/definition-list`) | Le détail d'un chiffre ou d'une sélection : terme à gauche, valeur à droite. | `<DefinitionList items={[{ term: "Écart", value: "+2,60 ml", tone: "warning" }]} />` |
| `OneLine` (`ui/one-line`) | Un nom de fichier ou un libellé long : une ligne, le texte entier en titre. | `<OneLine>{plan.fileName}</OneLine>` |
| `.typo-meta`, `.typo-data` | La ligne méta (mono 11, capitales) ; les quantités, repères et sources (mono 12, tabulaire). | `<span className="typo-data">48,60 ml</span>` |
| `.register-table` | Un tableau dans une carte : en-têtes méta, lignes d'une ligne, filets, colonnes alignées sur la marge de la carte. `data-figure` aligne un chiffre à droite, `data-sticky` fige une colonne. | `<table className="register-table" data-register="atelier">` |
| `Workspace` et ses parties | L'écran d'outil : plan plein cadre, panneaux, onglets, bandeau, note, barre d'outils, contenu `workspaceContent`. | Voir [workspace.md](workspace.md) |

## La règle

Un écran compose ces pièces. Une pièce qui manque s'ajoute au kit, avec son test et une ligne ici, pas à l'écran.
