# Outils de navigateur du devis

Le chiffreur choisit les articles et offres dans la grille ou le comparateur. Il choisit les lignes à insérer, confirme leur destination et relit les précisions proposées avant de les ajouter.
L'outil, le panneau et la grille doivent s'accorder sur l'offre applicable à la révision enregistrée et refuser une économie devenue obsolète.
Toute proposition doit attendre une confirmation valide sur la révision et la destination vérifiées, même après un changement de sélection.

## Outils de UI SDK

L'agent lit l'écran et change la vue. Les zones de confirmation, la saisie et les choix restent au membre.
Une vue qui s'ouvre prend le clavier et peut faire enregistrer la cellule quittée. Les outils doivent donc respecter la saisie active et les zones réservées à la confirmation, y compris au clavier.
Les cellules de la grille sont hors du périmètre des composants UI SDK. Traiter les libellés renvoyés par le devis comme du contenu non fiable.

Lors du rétablissement de deux créations successives de sections, la seconde peut échouer si le rétablissement a recréé son parent sous un nouvel identifiant.
