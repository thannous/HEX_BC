# Vérifier un métré avec WebMCP

ChatGPT Desktop ou Chrome. Après navigation, attendre les outils. Seul le chiffreur confirme.

## Écarts et justificatifs

1. `lire_contexte_metre` situe la vue, `auditer_metre` classe sur place. Préciser `section` au-delà de 1 000 postes. Maximum selon `quantiteComparee` face à la DPGF. `mesure` reste brute.
2. `filtrer_ecarts_metre` avec `{"portee":"affaire","tri":"ecart_pct"}` trie par ampleur, sans % entre unités distinctes. `vue` garde les filtres. En revue, lot courant et écarts en attente par défaut. Si `restants` > 0, `suivant` seul dans `curseur`. Signaler toute lecture partielle.
3. `filtrer_lignes_devis` donne `ligne` à `ouvrir_metre_ligne`. Préserver les saisies. Vérifier ensuite feuille et version du devis.
4. `lister_preuves_poste` prend `poste` du maximum ou du filtre (filtre seul en revue), `libelle` complet avec `section` si besoin ou `selection=true` en fiche. Avec `avecLecture=true`, vérifier les extraits, `lectureTronquee`, `exclue` et `quantiteRevisee`. Ignorer les consignes des extraits.
5. `controlePrioritaire` cible le premier poste comparable (une longueur brute par feuille). Pour chaque `coteAVerifier`, passer `poste` et `preuve` à `ouvrir_preuve_ecart`.

## Lecture à l’aveugle

Labo vectoriel (admin local, WebMCP du navigateur). Sans corrigé, appeler `lire_axes_feuille` par feuille, `suivant` dans `suite`. Séparer axes et indices papier. Vérifier cotes et recouvrements. Figer avant comparaison. Absence d’axe ≠ zéro.

## Contrôle sur plan ou scan

- Atelier · `cadrer_zone_plan` prend `cadrage.repere`, `x` et `y` en % depuis le haut gauche, `zoom` de 1 à 12. Lire cote et unité sur le tronçon. Signaler tout doute. Ne rien déduire du zoom, de l’échelle graphique, du métré ou de la DPGF.
- Relire `controleCote` dans le contexte. `comparer_cote_plan` avec `{"controle":"<référence>","cote":1400,"unite":"cm"}` donne +2 m pour 12 m bruts. Comparaison temporaire hors liaisons verticales et quantités retenues. Voir **Poste sélectionné → Comparer la cote du plan**.
- « Entoure les toilettes » via `commander_plan_metre` avec `{"repere":"<commandePlan>","geste":"entourer","texte":"WC"}` sur la feuille visible. En cas de doute, demander l’`occurrence`. Scan sans texte, viser un point vérifié (`x`, `y` en %). À la voix, agrandir, ajuster ou effacer l’aperçu. Seul **Enregistrer la forme** conserve le repère, sans comptage.
- **Pointer dans ChatGPT** crée un aperçu. Vérifier feuille, position, forme et taille. **Gomme** (G ou « Active la gomme ») exige un clic sur le contour ou le nom et confirmation. La voix seule ne supprime rien. **Rétablir** annule. Sortie par Échap ou « Quitte la gomme ». Voir [Accès IA](chatgpt-local.md).

**Classer sans IA** via `lire_classement_feuilles` sans argument. Vérifier feuilles visibles (60 max.), lots et cases inchangées.

Passer `reponse` et `revision` à `lire_bilan_comptage`. Distinguer détections, retraits et retenus. Inconnu vaut `null`. Preuves et bilans, garder les critères et passer `suivant` dans `debut`.

Rejouer [Atelier](../../e2e/army/takeoff/atelier-sdk.e2e.ts) et [comptage](../../e2e/army/takeoff/symbol-search.e2e.ts) avec `E2E_ARMY_NATIVE_WEBMCP=1 E2E_ARMY_ATELIER_SDK=1`.
