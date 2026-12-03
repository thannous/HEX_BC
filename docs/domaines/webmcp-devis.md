# Outils de navigateur de l’éditeur de devis (essai)

L’éditeur de devis déclare les trois outils WebMCP de UI SDK quand
`MERGEONE_UI_AGENT=1` est défini côté serveur et que le navigateur propose
WebMCP. Le paramètre est désactivé par défaut et ne dépend pas de
`MERGEONE_WEBMCP`.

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
