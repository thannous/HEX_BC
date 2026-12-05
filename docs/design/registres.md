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
| `TaskDialogContent` (`ui/task-dialog`) | Le cadre d'une tâche en dialogue : 720 px au plus, feuille pleine hauteur sous 640 px. Titre court et ligne méta figés, corps seul défilant, pied avec la note à gauche et les actions à droite, une seule en encre. `name` donne l'objet au nom accessible. | `<TaskDialogContent title="Envoyer au devis" meta={<OneLine>{plan}</OneLine>} bodyLabel="Contenu de l'envoi" actions={…}>` |
| `TaskOutcome`, `TaskSection`, `TaskReason` (`ui/task-dialog`) | Dans ce cadre : le résultat d'abord (chiffre clé, barre des parts, destination en liste de définitions), les parties titrées avec leur compte, et la raison qui retient la confirmation, signe et mots, dans la note du pied. | `<TaskReason kind="blocking">Aucune ligne retenue à envoyer.</TaskReason>` |
| `OneLine` (`ui/one-line`) | Un nom de fichier ou un libellé long : une ligne, le texte entier en titre. | `<OneLine>{plan.fileName}</OneLine>` |
| `.typo-meta`, `.typo-data` | La ligne méta (mono 11, capitales) ; les quantités, repères et sources (mono 12, tabulaire). | `<span className="typo-data">48,60 ml</span>` |
| `.register-table` | Un tableau dans une carte : en-têtes méta, lignes d'une ligne, filets, colonnes alignées sur la marge de la carte. `data-figure` aligne un chiffre à droite, `data-sticky` fige une colonne. | `<table className="register-table" data-register="atelier">` |
| `Workspace` et ses parties | L'écran d'outil : plan plein cadre, panneaux, onglets, bandeau, note, barre d'outils, contenu `workspaceContent`. | Voir [workspace.md](workspace.md) |

## La règle

Un écran compose ces pièces. Une pièce qui manque s'ajoute au kit, avec son test et une ligne ici, pas à l'écran.
