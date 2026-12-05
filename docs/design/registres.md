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
| `KeyFigure` (`ui/key-figure`) | Le chiffre clé d'une carte ou d'un panneau, avec sa ligne méta, son unité et sa note. | `<KeyFigure size="atelier" label="Eau froide" value="48,60" unit="ml mesurés" />` |
| `StackedBar` (`ui/stacked-bar`) | Les parts d'un total sur un filet de 6 px, nommé et décrit. | `<StackedBar label="Répartition" segments={[{ value: 26, tone: "ink", label: "Fournitures" }]} />` |
| `DefinitionList` (`ui/definition-list`) | Le détail d'un chiffre ou d'une sélection : terme à gauche, valeur à droite. | `<DefinitionList items={[{ term: "Écart", value: "+2,60 ml", tone: "warning" }]} />` |
| `Steps` (`ui/steps`) | Des étapes numérotées : texte, à choisir (`mode="select"`) ou à déplier (`mode="expand"`), état, étiquette, barre hachurée de l'étape en cours. | `<Steps label="Du plan au prix" steps={[{ id: "lecture", title: "Lecture des plans", state: "current" }]} />` |
| `NumberedItems` (`ui/numbered-items`) | Des points numérotés à traiter ou à préciser : titre, étiquette, phrase, action. | `<NumberedItems label="Points à traiter" items={[{ id: "p1", title: "Échelle absente", tag: <Badge variant="danger">Bloquant</Badge> }]} />` |
| `OneLine` (`ui/one-line`) | Un nom de fichier ou un libellé long : une ligne, le texte entier en titre. | `<OneLine>{plan.fileName}</OneLine>` |
| `.typo-meta`, `.typo-data` | La ligne méta (mono 11, capitales) ; les quantités, repères et sources (mono 12, tabulaire). | `<span className="typo-data">48,60 ml</span>` |
| `.register-table` | Un tableau dans une carte : en-têtes méta, lignes d'une ligne, filets, colonnes alignées sur la marge de la carte. `data-figure` aligne un chiffre à droite, `data-sticky` fige une colonne ; un en-tête de ligne (`th scope="row"`) se lit comme une cellule, et la ligne visée par l'adresse (`aria-current="true"`) est sur Sable comme une ligne sélectionnée. | `<table className="register-table" data-register="atelier">` |
| `WorkspaceFreeArea`, `workspaceFreeArea` | Un document ou un plan posé dans la part du canvas qu'aucune partie flottante ne couvre. | `<Workspace canvas={<WorkspaceFreeArea>{page}</WorkspaceFreeArea>} … />` |
| `Workspace` et ses parties | L'écran d'outil : plan plein cadre, panneaux, onglets, bandeau, note, barre d'outils, contenu `workspaceContent`. | Voir [workspace.md](workspace.md) |

## La règle

Un écran compose ces pièces. Une pièce qui manque s'ajoute au kit, avec son test et une ligne ici, pas à l'écran.
