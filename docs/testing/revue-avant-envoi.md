# Vérifier le chiffrage avant envoi

Sur un brouillon au moteur 3, enregistrer les dernières modifications.
Dans **Vérification avant envoi** ou **Revue du chiffrage**, choisir
**Revoir le chiffrage avec l’IA**. La revue est disponible pour le
propriétaire ou un administrateur autorisé, lorsque l’assistant ou les
outils WebMCP sont activés.

La revue commence par recalculer les prix et les montants HT. Elle indique
la version, les pièces, leurs indices et les contrôles partiels. Une alerte
renvoie à la ligne, à l’exigence ou à la page disponible. Un libellé proche
ne suffit pas à prouver la couverture d’une prestation. Vérifier les
tableaux et les schémas sur les originaux.

Pour des ouvrages comparables, le contrôle du prix unitaire HT avant
remise signale toute baisse et toute hausse d’au moins 50 % entre deux
DN voisins. Ce seuil sert à attirer l’attention. Il ne prescrit aucun prix.
Les écarts peuvent se recouper, notamment entre une quantité mesurée et
une quantité importée. Ne pas additionner leurs montants.

- **Voir la ligne** revient dans l’éditeur pour effectuer la correction.
- **Justifier une exception** et **À revoir** conservent une annotation
  dans l’onglet, pour la seule revue en cours. **Copier les décisions**
  permet de la conserver avant une modification ou un rechargement.
- **Actualiser la revue** reprend les données enregistrées. Quand le
  devis ou les pièces ont changé, les anciennes décisions ne sont pas
  reprises.
- **Préparer la question à l’IA** ouvre le message à relire avant de le
  transmettre à l’assistant. Avec WebMCP seul, copier la question dans
  l’agent connecté au devis. Les annotations et les fichiers de la revue
  ne sont pas joints à cette question. L’assistant utilise ses propres
  outils de lecture selon les droits existants.

Aucun de ces contrôles ne passe le devis au statut envoyé. Reprendre la
vérification avant envoi après correction.

## Recette sur base locale jetable

Le parcours `V3E26` vérifie un CCTP fictif, les prix de trois diamètres,
la correction d’un prix et le maintien du statut brouillon. Sans WebMCP ni
assistant, le même parcours vérifie l’absence de la commande et la stabilité
du devis. Le parcours `V3E25` vérifie l’avertissement de quantité pour un
prix de référence validé, y compris après rechargement.

```sh
E2E_ARMY_NATIVE_WEBMCP=1 node --import tsx scripts/run-tester-army-ci.ts full --app-port 3001 --grep 'V3E25|V3E26'
```
