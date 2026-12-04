# Outils de navigateur du devis

Avec `MERGEONE_WEBMCP=1` côté serveur, l’éditeur prêt déclare les outils dans les navigateurs qui proposent `document.modelContext.registerTool`. Le contrôle `lire_blocages_envoi` est également disponible avec l’assistant seul, pour le propriétaire de l’affaire ou un administrateur. Quitter l’éditeur retire les déclarations. Les trois outils de UI SDK décrits plus bas se déclarent indépendamment, sous leur propre paramètre `MERGEONE_UI_AGENT`.

| Outil | Entrée | Résultat |
| --- | --- | --- |
| `lire_devis` | Objet vide | Affaire, numéro de version, statut, nombre de lignes, HT, montant et taux de TVA (pourcentages), TTC, marge et caractère provisoire. La marge historique est un pourcentage, la marge v3 un montant. |
| `lister_sections_devis` | `texte` facultatif (numéro ou titre) | Identifiant `section`, numéro, titre et niveau. Les kits et leurs composants sont omis pour proposer des destinations de structure modifiables. |
| `filtrer_lignes_devis` | Critères facultatifs cumulés `section` (identifiant du parent direct), `texte`, `cochees` (vrai pour les cases cochées), `sans_prix`, `quantite_zero`, `marge_sous` (pourcentage de marque) | Identifiant, libellé et quantité des lignes correspondantes dont la création est enregistrée. |
| `lire_ligne_devis` | `ligne` facultatif | Quantité, fourniture unitaire, heures par unité en v3 ou totales sur les versions historiques, offre sélectionnée (identifiant, nom et référence), déboursé sec et coefficient FO effectif en v3 et coefficients MO de la grille, ventilés si nécessaire. |
| `comparer_offres_fournisseurs` | `ligne` facultatif | Quantité et unité, offre retenue, offres du comparateur (fournisseur, référence, prix unitaire HT, montant HT si applicable, motif sinon). Les offres applicables viennent en premier, puis les autres, chaque groupe dans l’ordre du panneau. Un prix inconnu donne `pu_ht: null`. `moins_chere` désigne la moins chère applicable, `economie_ht` le gain sur le coût retenu pour la quantité de la ligne (zéro si aucun gain, null sans offre retenue ou comparaison chiffrable). Le chiffreur choisit dans le comparateur. |
| `lire_source_quantite` | `ligne` facultatif | Origine, métré et postes contributeurs. Le bloc `import_dpgf` identifie la ligne, le fichier et la page importés. Le bloc `plan` concerne les lignes de source métré. |
| `comparer_devis_metre` | `metre` facultatif (identifiant du traitement de métré) | Quantités du devis et quantités retenues différentes parmi les lignes DPGF rapprochées de ce métré. |
| `expliquer_ecart_versions` | `version_precedente` facultatif | Identifiant et libellé de la version comparée, écarts globaux HT et TTC, même pour un simple arrondi, puis changements depuis cette version, désignation, section et écart HT de la section. |
| `lire_blocages_envoi` | `inclure_lignes` booléen facultatif | Possibilité d’envoi, puis blocages et avertissements avec leur libellé et le nombre concerné. Chaque blocage indique dans `forcage` s’il peut être forcé par un administrateur ou s’il ne peut pas l’être. Avec `inclure_lignes: true`, chaque contrôle de lignes fournit jusqu’à trois entrées dans `lignes` et le nombre restant dans `autres_lignes`. Pour un devis déjà émis, `brouillon: false` et `envoi_possible: false`. |
| `lire_historique_devis` | Objet vide | Outil déclaré pour les administrateurs qui voient le journal. Événements de la version, date et auteur, du plus récent au plus ancien. |
| `preparer_lignes_brouillon` | `section` (UUID ou null), `lignes` | Ouvre l’aperçu du collage avec 1 à 8 lignes dans une même section. Désignation de 200 caractères, unité du référentiel (32 caractères au plus), quantité entre 0 et 1 000 000 avec trois décimales au plus. L’aperçu affiche le numéro et le titre de la section de destination et fixe l’association des trois colonnes. Le chiffreur sélectionne les lignes et confirme leur insertion. |
| `preparer_structure_devis` | `section` (UUID ou null), `titres` | Propose 1 à 8 titres de 200 caractères au plus, sur un seul niveau sous la destination, dans la profondeur autorisée du devis. |
| `preparer_exclusions` | `texte` | Affiche un ajout éditable à côté des exclusions existantes. Seul « Ajouter aux précisions » transmet le texte aux réglages. Le total est limité à 5 000 caractères. |
| `proposer_articles_catalogue` | `ligne` facultatif | Sur un brouillon modifiable avec verrou, recherche les articles et offres pour une ligne sans prix. Les candidats suivent l’ordre de la recherche « Associer ou remplacer l’article », brouillons compris, avec l’offre principale de chaque article et, pour une unité incompatible, le même motif de refus que dans la fiche. Huit candidats au plus et le nombre restant. Le chiffreur choisit dans la grille. Toute saisie, fenêtre modale, sauvegarde en attente ou modification de version interrompt la consultation. |
| `ouvrir_ligne_devis` | `ligne` facultatif | Focalise la ligne et retourne son identifiant et son libellé. |
| `ouvrir_reglages_devis` | `rubrique` parmi `marge`, `remise`, `tva`, `arrondi` | Ouvre les réglages sur la rubrique demandée. La marge historique est indisponible en v3. |
| `ouvrir_metre_ligne` | `ligne` facultatif | Ouvre le plan retenu de la ligne DPGF quand le rapprochement identifie un plan unique. |

Sans `ligne`, les six outils de ligne utilisent la seule ligne cochée ou, en l’absence de case cochée, la cellule choisie par le membre si la sélection reste sur une rangée. Replier une section conserve la sélection de ses lignes cochées. Une recherche ou un filtre qualité retire de la sélection effective les lignes qu’il écarte. Le focus automatique de la grille ne suffit pas. Tant que la grille n’est pas modifiable (chargement, verrou du brouillon en cours d’acquisition), un clic sur une cellule ne sélectionne pas sa ligne. Au déverrouillage, la ligne redevient sélectionnée si la sélection portait sur une seule rangée et que la cellule choisie avait le focus au début du verrouillage, l’a encore à la fin et que le navigateur n’a signalé entre-temps aucun changement de focus hors de cette cellule. Si le focus était ailleurs, a quitté la cellule même brièvement, ou si la cellule a disparu ou la sélection a été effacée, le membre doit choisir de nouveau une cellule. En cas de sélection absente ou multiple, les outils demandent de sélectionner une ligne ou de passer son identifiant. Le résultat indique `ligne` et `libelle`. Si la sélection change pendant une consultation implicite, celle-ci est refusée.

Sans `version_precedente`, le changelog compare la version affichée à la précédente accessible au membre dans la même affaire, par numéro de version. L’absence de prédécesseur accessible entraîne un refus.

Le métré doit appartenir à l’affaire et être rattaché à la version affichée, directement ou par report. Sans `metre`, la comparaison essaie l’unique métré de l’affaire et signale tout rattachement manquant. Elle signale l’absence de métré ou, si plusieurs existent, retourne leur identifiant, leur nom et leur statut dans `lignes`, avec le nombre restant dans `autres`.

La comparaison fournisseurs suit les droits de lecture du panneau (propriétaire de l’affaire ou administrateur du tenant), y compris en lecture seule et avec la colonne fournisseur masquée. Elle refuse une ligne inconnue, en création ou en conversion, une comparaison indisponible et une lecture pendant laquelle le devis ou la sélection implicite a changé. Elle attend la fin de la saisie et de la sauvegarde. Le serveur relit la révision après le calcul de la comparaison. Si la révision, la quantité, l’unité, l’offre ou le coût retenu diffèrent des valeurs enregistrées, elle demande de recharger le devis. Une offre retirée de l’article reste visible si elle était retenue et est exclue du calcul. Le badge « Meilleur prix » du panneau et `moins_chere` désignent la même offre applicable au prix dans l’unité de la ligne. La grille signale cette offre si elle diffère de celle retenue et réduit le montant de la ligne.

Le détail de ligne respecte les colonnes affichées dans la grille. Le filtre `marge_sous` exige la colonne « Marque % ». Si une sauvegarde locale change la version pendant le contrôle, l’outil recommence automatiquement, jusqu’à trois lectures. Si l’éditeur est en retard sur le serveur, il demande de recharger le devis.

Les identifiants sont des UUID. Hors contrôle d’envoi, chaque liste contient au plus huit entrées dans `lignes`, avec le nombre restant dans `autres`. Les valeurs indisponibles sont nulles. Un refus renvoie un objet `erreur`. Une saisie active ou un dialogue modal empêche les trois actions de navigation.

La comparaison de versions peut rafraîchir le cache de comparaison comme à l’ouverture de cet écran, sans modifier les versions. Le rapprochement DPGF utilise le mode de lecture qui conserve les preuves existantes. Les contrôles avant envoi et l’ouverture du métré attendent que le devis soit enregistré. Une annulation libère la consultation en cours.

La lecture d’une version par ces outils réaligne le statut dérivé de son brouillon V0 sur ses lots, comme lors de l’affichage de la version.
L’outil `ouvrir_metre_ligne` quitte l’éditeur comme l’entrée « Ouvrir le métré de cette ligne » du menu, ce qui libère le verrou du brouillon.

## Outils de UI SDK

L’éditeur de devis déclare les trois outils WebMCP de UI SDK dès que le
navigateur propose WebMCP. `MERGEONE_UI_AGENT=0`, défini côté serveur, les
retire ; le paramètre ne dépend pas de `MERGEONE_WEBMCP`. Les écrans des
gabarits de postes déclarent les mêmes outils (voir
[Outils de navigateur du métré](webmcp-metre.md#gabarits-de-postes)). Un
document n’a qu’un pont, [`UiAgentBridge`](../../src/components/webmcp/UiAgentBridge.tsx) :
il se retire quand le dernier écran qui le monte disparaît.

- `snapshot` liste les composants UI SDK de la page avec leur état.
- `query` cherche un composant ou les choix d’une liste.
- `act` exécute des étapes sur ces composants.

L’agent lit la page et change la vue affichée : un onglet, l’ouverture d’un
menu, d’un dialogue, d’un panneau flottant ou d’une liste de choix. Toute
autre étape est refusée et rien n’est écrit : un bouton pressé, une valeur
saisie dans un champ (un prix, une quantité), un choix dans une liste. Une
zone marquée `data-agent-confirm` reste au membre, même pour un changement de
vue. Tant que le membre saisit dans un champ, aucune étape n’est exécutée :
une vue qui s’ouvre prend le clavier, et une cellule du devis quittée ainsi
enregistre ce qu’elle contient. La règle est `allowsViewStep`, dans
[`ui-agent-policy.ts`](../../src/lib/webmcp/ui-agent-policy.ts) ; elle
s’applique au pont et aux outils.

La grille du devis n’est pas faite de composants UI SDK : ses cellules ne
figurent pas dans `snapshot`. Les libellés renvoyés viennent du devis et sont
signalés à l’agent comme contenu non fiable.

Les outils de proposition sont réservés aux administrateurs et chiffreurs qui détiennent le verrou du brouillon modifiable d’une affaire active. Une seule proposition peut être ouverte. Une perte de droit, de verrou ou un changement de révision abandonne son contenu. Une section disparue bloque l’insertion. Une saisie, un dialogue ou une sauvegarde en cours bloque la proposition. Les entrées excluent les paramètres financiers et les caractères de contrôle. Les titres de section, les désignations, les unités et les précisions proposées ne peuvent commencer, après retrait des espaces, par `=`, `+`, `-` ou `@`. Les tabulations et retours chariot sont refusés partout. Fermer un aperçu de collage avant l’envoi annule l’insertion. Si la requête est déjà partie, la réservation dure jusqu’à son résultat. La structure proposée reste en mémoire. La validation ajoute toutes les sections dans leur ordre en un seul lot. Pour proposer un sous-niveau, le chiffreur ou l’agent choisit une section existante comme destination de la proposition suivante. L’annulation et le rétablissement passent par l’historique de l’éditeur, avec sa limite actuelle : après l’annulation de deux créations successives de sections, à la main comme par proposition, le rétablissement de la seconde peut échouer parce que la première a été recréée sous un nouvel identifiant.
