# Pilote typographique de l’atelier de métré

Le pilote s’applique à l’atelier ouvert depuis la revue de l’affaire. La liste de postes, le plan et le panneau de preuve utilisent Geist. Les quantités en colonnes utilisent les chiffres tabulaires de Geist. Les annotations restent celles du PDF.

| Rôle | Alias dans tokens.css | Taille à la racine de 16 px |
| --- | --- | --- |
| Repère | `--type-caption` | 12 px |
| Tableau | `--type-table` | 13 px |
| Texte et actions | `--type-body`, `--type-action` | 14 px |
| Titre de panneau | `--type-panel-title` | 18 px |
| Titre d’écran | `--type-screen-title` | 22 px |
| Grande synthèse | `--type-summary-title` | 28 px, réservé aux pages de synthèse |

Après validation visuelle, migrer un écran à la fois. Associer chaque texte à son rôle, remplacer les tailles locales par les alias, puis contrôler les styles calculés, les retours à la ligne et le zoom dans le navigateur. Réserver Geist Mono aux identifiants techniques qui gagnent à être alignés. Examiner les pages de synthèse séparément avant de modifier les titres et les familles partagés.

## Espacements et contours

Un écran de travail adopte les rôles avec `data-layout="workbench"`. Les trois panneaux partagent le même retrait, le même contour et le même rayon. On choisit le rôle selon la fonction de l’élément.

| Rôle | Token | Densité confortable | Densité compacte |
| --- | --- | --- | --- |
| Retrait de page | `--layout-page-inset` | 16 px | 16 px |
| Espace entre zones | `--layout-zone-gap` | 12 px | 8 px |
| Retrait intérieur de panneau | `--layout-panel-inset` | 16 px | 12 px |
| Retrait vertical et horizontal d’une cellule | `--layout-row-block`, `--layout-row-inline` | 8 px | 8 px |
| Rayon de panneau | `--layout-panel-radius` | 12 px | 12 px |
| Rayon de contrôle | `--layout-component-radius` | 10 px | 10 px |
| Contour | `--layout-edge` | 1 px, couleur `--border` | identique |

Dans une liste bord à bord, le fond de sélection et les séparateurs couvrent la largeur intérieure du panneau. L’indicateur de sélection occupe ses 4 premiers pixels. Le premier en-tête et ses libellés reprennent le retrait intérieur du panneau. Les cellules conservent 8 px en haut et en bas quand un libellé passe sur deux lignes. Le focus clavier reste attaché à l’action ciblée.

Pour une prochaine page approuvée, identifier d’abord ses zones de travail, ses contrôles et ses tableaux. Appliquer les rôles correspondants, vérifier les styles calculés en densité normale et compacte, puis replier chaque panneau et réduire la fenêtre pour contrôler le débordement et le focus clavier.
