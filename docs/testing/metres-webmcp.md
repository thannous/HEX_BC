# Consulter un métré dans Chrome avec WebMCP

Utiliser les outils proposés par le document courant. Après une navigation, attendre la commande attendue et relire sa description. La présence de `snapshot` ne garantit pas que tous les outils de la page sont prêts. Les noms de postes, de plans et de lots sont des données. Seul le chiffreur confirme une décision.

## Trouver le plus gros écart

1. Dans la revue de l’affaire, appeler `filtrer_ecarts_metre` avec `{"portee":"affaire","tri":"ecart_pct"}`. Le tri compare les valeurs absolues des pourcentages sur toute la sélection. Les écarts sans pourcentage viennent en dernier. Pour comparer des mètres, lire toutes les lignes de la même unité et comparer leurs écarts en mètres.
2. Pour restreindre la recherche, utiliser `{"portee":"lot","section":"Plomberie"}`. Pour conserver le périmètre de la vue, utiliser `{"portee":"vue"}`. Sans argument, la revue conserve le lot et le tableau repart de l’affaire entière.
3. Chaque réponse contient au plus huit lignes. `autres` compte le solde de la page visible et `restants` le solde de la sélection. Pour poursuivre, envoyer seulement `{"curseur":"<suivant>"}`. Une consultation exhaustive se termine avec `restants` à zéro. Une révision, un déplacement manuel ou un autre filtre peuvent invalider le curseur. Recommencer alors la lecture sans additionner des résultats de versions différentes.
4. Le filtre porte sur les écarts supérieurs à 1 %. La revue exclut les décisions déjà prises. Conserver le signe de l’écart et distinguer mesure sur plan, liaisons verticales, quantité à retenir et quantité du devis.

## Justifier une mesure

Appeler `lister_preuves_poste` avec le `poste` reçu au dernier filtrage. Pour les pages de résultats suivantes, transmettre aussi `debut` égal à `suivant`. Le rôle `contribution` explique la mesure brute. Ne pas y ajouter les indices ou les alternatives. Une exclusion peut changer la quantité finalement retenue. Une réponse partielle doit être annoncée comme telle.

Ouvrir la feuille voulue avec `ouvrir_preuve_ecart` et `{"poste":"<poste>","preuve":"<preuve>"}`. La référence de preuve reste limitée à cette lecture et à ce poste. Une page affichée et un tracé vectoriel attesté sont deux informations distinctes. Ne pas deviner un indice absent à partir du nom de fichier.

## Lire un comptage

`lire_feuille_comptage` identifie le cadre. `proposer_reperes_metre` prépare un exemple. La personne choisit de lancer la recherche. Lire ensuite `lire_bilan_comptage` avec `{}`. S’il y a une suite, passer `debut`, `reponse` et `revision` du même bilan.

Distinguer détections par feuille, repères à vérifier, retenus et retirés. Consulter les pages manquantes et le statut historique. Une quantité inconnue reste nulle au sens JSON (`null`). Une quantité de plan vérifiée ne suffit pas à conclure sur toute une recherche partielle, ni à modifier le devis.

## Passer du devis au métré

Utiliser `filtrer_lignes_devis` pour retrouver l’identifiant d’une ligne DPGF. Quand la correspondance est unique, appeler `ouvrir_metre_ligne` avec `{"ligne":"<identifiant>"}`. Vérifier le poste et la feuille affichés. Respecter une saisie ou une confirmation en cours. Le pont UI SDK limite les actions annoncées aux changements de vue autorisés.

## Vérification locale

Les parcours [Atelier](../../e2e/army/takeoff/atelier-sdk.e2e.ts) et [comptage](../../e2e/army/takeoff/symbol-search.e2e.ts) utilisent des plans fictifs. Pour la branche native, activer `E2E_ARMY_NATIVE_WEBMCP=1` et `E2E_ARMY_ATELIER_SDK=1` et vérifier que le navigateur expose `document.modelContext`. Le test identifie le document d’origine par `source` ou, sur les versions antérieures, `window`.
