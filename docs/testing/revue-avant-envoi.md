# Vérifier le chiffrage avant envoi

Enregistrer le brouillon V3. Dans **Vérification avant envoi** ou **Revue
du chiffrage**, choisir **Revoir le chiffrage avec l’IA** (propriétaire
ou administrateur autorisé, assistant ou WebMCP activé).

1. Commencer par **Quantifiées sans prix**. **Sans prix à quantité nulle**
   ouvre les lignes regroupées. Les conflits avec une prescription restent
   visibles dans la vue d’ensemble.
2. **Écarts chiffrés** présente le plus grand écart HT en premier. Ne pas
   additionner les montants. La DPGF et le métré peuvent viser la même
   ligne. Un impact inconnu ne vaut pas zéro.
3. En présence de plusieurs pièces, choisir la **DPGF contractuelle de
   référence** puis **Comparer cette DPGF**. Ce choix vaut pour la revue.
   **Pièces, indices et contrôles réalisés** distingue les sources retenues,
   écartées et non lues. Consulter **Revue partielle** pour les limites.
   Un import non validé ou sans provenance vérifiable ne permet pas de
   confirmer la pièce. Vérifier les tableaux et schémas sur les originaux.

À prestation, caractéristiques, unité et conditions comparables, toute
baisse et toute hausse d’au moins 50 % entre DN voisins sont signalées.
Si seul le DN est précisé, vérifier la rubrique de conduites citée.
L’estimation applique la différence de PU HT avant remise à la quantité
du diamètre supérieur. Aucun prix n’est imposé.

- **Voir la ligne** revient dans l’éditeur pour corriger le devis.
- **Justifier une exception** et **À revoir** restent dans cet onglet
  pour la même revue, même en changeant de filtre. **Copier les décisions**
  avant de changer de référence, de modifier le devis ou de recharger.
- **Actualiser la revue** relit le devis et les pièces enregistrés.
- **Préparer la question à l’IA** laisse relire le message avant envoi.
  Avec WebMCP seul, le copier dans l’agent connecté. Les annotations et
  fichiers ne sont pas joints. La revue ne modifie ni n’envoie le devis.

## Recette sur base locale jetable

[Parcours fictifs](../../e2e/army/local/engine-v3-before-send.e2e.ts)
V3E25 (volume), V3E26 (CCTP, DN, correction), V3E27 (priorités, DPGF,
métré, décisions et perte de référence). Sans WebMCP ni assistant,
vérifier que la commande reste absente.

```sh
E2E_ARMY_NATIVE_WEBMCP=1 E2E_ARMY_WORKERS=1 node --import tsx scripts/run-tester-army-ci.ts full --app-port 33829 --files e2e/army/local/engine-v3-before-send.e2e.ts
```
