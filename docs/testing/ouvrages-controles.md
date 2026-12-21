# Ouvrages et validation en bibliothèque

## Décision

Un ouvrage décrit les articles et sous-kits nécessaires pour réaliser une unité de travail.
Chaque ligne garde ses quantités et ses choix de pose. Une modification se juge sur les
hypothèses changées, même quand les centimes ou les heures arrondies restent identiques.

```mermaid
flowchart LR
  A[Achats] -->|tarif proposé| C[Catalogue]
  C -->|référence de prix liée| K[Composition de l’ouvrage]
  C -->|réglages choisis| K
  S[Supportage] -->|ratios appliqués| K
  K --> R[Calcul du coût direct]
  M[Métiers] -->|taux horaire| R
  K --> V[Contrôles de la bibliothèque]
  M --> V
  C --> V
  V -->|ouvrage utilisable| I[Insertion dans un devis]
  A -->|tarif choisi pour ce devis| I
  I --> D[Lignes du devis]
```

Le [serveur de bibliothèque](../../src/lib/estimates/assemblies-server.ts) lit et enregistre
les compositions. Le [calcul de supportage](../../src/lib/estimates/pipe-support.ts)
répartit les colliers par tube et les points par support. L’éditeur applique les ratios choisis.
Le [calcul de coût](../../src/lib/estimates/assembly-metrics.ts) reçoit les taux et arrondit
ensemble fourniture et pose par ligne. Le temps de base et le temps pondéré par le K MO
restent deux grandeurs distinctes.

Les [options tarifaires](../../src/lib/estimates/kit-price-sources-server.ts) et
l’[insertion](../../src/lib/estimates/assembly-insertion-server.ts) dépendent du devis et de ses droits.
Les [modèles de devis](../../src/lib/estimates/template-insertion-server.ts) ont leur propre insertion.
Les [reçus et refus communs](../../src/lib/estimates/library-insertion.ts) gardent leur contrat.
Une modification de la bibliothèque ne réécrit aucune ligne déjà insérée.

## Contrôles à reprendre

La [migration](../../supabase/migrations/20261220203635_assembly_review_dependencies.sql)
compare les valeurs persistées et retire les contrôles concernés dans la même transaction.
L’interface relit ce résultat. Les corrections successives cumulent les contrôles à refaire.

| Événement | Composition | Prix | Temps |
|---|---|---|---|
| Prix de référence, nouvelle validation du prix, K FO ou changement de mode du K FO | | Oui | |
| Taux horaire modifié | | Oui | |
| Pose unitaire, rendement, durée ou K MO modifié | | | Oui |
| Métier remplacé ou désactivé | | Oui | Oui |
| Ratio modifié à hypothèses unitaires constantes, quantité d’un sous-kit, entraxe seul | Oui | | |
| Ratio modifié avec temps total fixe et temps unitaire différent | Oui | | Oui |
| Famille de fourniture changée sur la ligne | Oui | Oui | |
| Article ou sous-kit ajouté, retiré ou remplacé, unité changée, article indisponible | Oui | Oui | Oui |
| Enregistrement identique, remarque interne ou note seule | | | |

- Les valeurs par défaut de pose et de coefficients de l’article sont des propositions après
  le rattachement initial. Dans **Écarts**, seules les cases cochées sont reprises.
  Le K FO fixe reste attaché à la ligne. Le mode automatique laisse la règle du devis s’appliquer.
- Une modification du sous-kit remonte à ses parents. Le parent attend la validation du
  sous-kit puis sa propre confirmation. La note et le commentaire survivent. Un brouillon
  reste brouillon. Une sélection multiple ne préremplit que les contrôles communs.
- Les ouvrages historiques conservent le régime « Existant », sauf dépendance bloquante.
  La migration n’applique aucune mise à jour en masse. Un changement d’unité ou une correction
  directe des totaux stockés déclenche encore une revue complète.
- La validation finale vérifie aussi les alertes et la révision lue. Un conflit d’écriture
  exige de relire l’ouvrage avant de réessayer. Un prix absent reste distinct d’un zéro justifié.

## Rejouer le pilote fictif sur pile jetable

1. Exécuter `npm run db:ci:local` pour la [preuve SQL](../../supabase/tests/database/estimate-assembly-article-link.test.sql)
   et les vérifications d’isolation.
2. Exécuter `npm run e2e:army:ci -- full --files e2e/army/critical/editable-ouvrage.e2e.ts,e2e/army/local/legacy-assemblies-parity.e2e.ts`.
3. Dans le parcours TI718, le K MO passe de 1,15 à 1. Composition et Prix restent cochés.
   Temps doit être confirmé avant validation. Deux fournitures à 10 € et une heure à 40 €
   donnent 60 € par unité. Avec une ligne existante de 10 €, le devis affiche 70 € HT.
