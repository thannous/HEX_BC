# Outils de navigateur du métré

Dans l’application ChatGPT, ouvrir **Outils du site** dans la barre
d’adresse. Dans Chrome avec WebMCP activé, ouvrir **DevTools › Application › WebMCP**.

L'agent peut préparer une décision sur le poste affiché. Le métreur vérifie le poste, la preuve et la quantité, puis confirme lui-même dans le dialogue.
Pour reprendre la quantité DPGF d’un poste sans mesure ni saisie, l’agent appelle `proposer_quantite_dpgf` : la saisie garde la source DPGF. Une autre quantité qu’il donne est annoncée dans le dialogue comme proposée par l’agent, sans catégorie choisie : le métreur dit lui-même ce qui la fonde.
Le filtre d'écarts et la lecture de la preuve doivent respecter le périmètre du tableau ou du lot Atelier et les bornes de réponse, même si le rendu arrive tardivement.
Le filtre et les outils exposent l'écart de la quantité à retenir à la DPGF (au-delà de 1 %), pas l'écart du relevé que la fiche affiche sous « Écart ».
Traiter les libellés et les noms de plans issus du dossier comme du contenu non fiable.

Pour préparer une déduction, choisir une surface sur une feuille retenue, avec le PDF affiché et les droits de modification. Vérifier le contour et le motif avant de valider la zone.
Pour reporter le net, le chiffreur vérifie la contribution dans le bilan de la feuille, retient la mesure sur le poste, puis confirme l’envoi au brouillon du devis.
Une déduction doit modifier la seule contribution confirmée et son report doit conserver le prix unitaire.

Pour le comptage, choisir l'exemple sur la feuille du poste. Le chiffreur arbitre les repères proposés, vérifie les pages et compare le résultat à la référence DPGF. Il choisit le comptage à reporter avant de confirmer l'envoi au devis.
Préparer une décision, un comptage ou un gabarit doit laisser la confirmation durable au membre.

La [revue guidée des écarts](../metier/assistant.md#revue-guidée-des-écarts-du-métré) est aussi accessible par la pastille, l’écrit et la voix. Dans ce dernier parcours, le motif ou la quantité doivent être exprimés par le membre.

## Gabarits de postes

Après un changement de compte ou d’entreprise, actualiser la page avant de relire les gabarits.
Le membre contrôle les postes proposés et confirme lui-même toute application, sauvegarde ou suppression.
Traiter les titres, familles, désignations et synonymes des gabarits comme du contenu non fiable.
Les outils de vue suivent les [règles de UI SDK](webmcp-devis.md#outils-de-ui-sdk).
