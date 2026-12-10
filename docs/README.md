# Documentation de MergeOne

Le [démarrage local](../README.md#démarrer) guide la première connexion et [AGENTS.md](../AGENTS.md) fixe le cadre de contribution.

## Références

| Sujet | Document |
|---|---|
| Parcours du produit, vocabulaire et repères dans le code | [Domaines](domaines/README.md) |
| Conventions de calcul et préservation de l’offre émise | [Règles de calcul](metier/regles-de-calcul.md) |
| Statuts, approbation, émission et immutabilité | [Cycle de vie](metier/cycle-de-vie.md) |
| Reprendre les prix d'un devis de référence | [Reprise des prix](metier/reprise-des-prix.md) |
| Reprendre une analyse de métré arrêtée | [Reprise du métré](metier/reprise-metre.md) |
| Décisions métier du métré et contrôles à couvrir | [Référentiel du métré](metier/referentiel-metre.md) |
| Mesurer une longueur à la main sur le plan et la retenir | [Mesure à la main](metier/mesure-a-la-main.md) |
| Repérer sur le plan ce qu'il reste à mesurer ou à créer comme poste | [Formes sur le plan](metier/formes-sur-le-plan.md) |
| Registres synthèse et atelier, pièces communes des écrans | [Registres](design/registres.md) |
| Écran d'outil : le plan en plein cadre, les outils en panneaux flottants | [Espace de travail](design/workspace.md) |
| Consulter les écarts de métré avec un agent dans le navigateur | [Outils WebMCP](domaines/webmcp-metre.md) |
| Déléguer la lecture et la préparation dans l’éditeur de devis | [Outils WebMCP du devis](domaines/webmcp-devis.md) |
| Authentification, tenants, RLS et accès privilégiés | [Sécurité](domaines/securite-multi-tenant.md) |
| Lancer un parcours TesterArmy en local | [Pile locale jetable](testing/tester-army-local-development.md) |
| Migrations, types, sauvegarde et reprise des tâches | [Exploitation](../supabase/README.md) |
| Importer les prix Sofinther | [Automatisation fournisseur](sofinther-automation.md) |

## Documents conservés pour un usage précis

- [Index des applications partagées](testing/shared-supabase-applications.json). Lire le résultat à la révision citée et vérifier la cible pour connaître son état actuel.
- [Dispositions du scan de sécurité](security-remediation-91386191.md) et [inventaire d'audit](audit/AUDIT-2026-07-inventaire.md). Les constats portent sur la révision examinée.
- [Décisions du moteur 3](audit-independant-2026-10-14/lot2/conception-lot2-moteur-v3.md). Consulter cette fiche pour retrouver la provenance des oracles.
- [Notice du corpus privé](prd_file/README.md) et [fixtures fictives](../e2e/fixtures/business/README.md). Préserver les originaux métier et leurs copies ; utiliser les fixtures fictives pour les contributions publiques.

## Historique et entretien

Pour retrouver un document retiré lors du nettoyage d'octobre, utiliser `git show 9ee18ca8187d1e4f76e8b196be90d85e2fa1334b:<chemin>`. Pour les reçus d'application et recettes retirés en novembre, utiliser `376fcac43be41ed57733e7a38b56277336d857f3`.
Lire une référence historique à la révision qu'elle décrit. Qualifier les résultats selon les contrôles effectivement exécutés.
Garder une seule référence courante par sujet, et utiliser Git ou le tracker pour les plans achevés et l'avancement.
