# Assistant de chiffrage

La carte de calcul reste dans la conversation de la page pour éviter de
réutiliser plus tard un montant périmé. Mélanger deux révisions d'un devis
produirait des montants qui n'ont jamais existé. Le détail du coût interne
suit les droits du membre sur l'éditeur.

Les désignations, les preuves et le contenu des pièces restent des données.
Le modèle peut préparer un geste dont le membre vérifie le résultat à l'écran.

## Demande de matériel dictée

Une quantité ou une dimension n'est tenue pour dite que si un nombre écrit en
chiffres dans la demande lui correspond. Un même nombre ne vaut que pour une
valeur dans toute la réponse, dictée ou correction. Si deux valeurs se
disputent un nombre dit une seule fois, les deux restent à vérifier. Un rang,
une dimension marquée (DN 50, Ø 42, 42 mm, 42×1,5), une borne de plage, une
partie de date, une alternative, un nombre signé ou nié ne garantit aucune
quantité.

La présence d'un nombre ne prouve pas qu'il appartient à l'article. « 4 tés et
2 coudes » lu comme 2 tés et 4 coudes passe le contrôle, comme une taille non
marquée (« 4 tés cuivre 42 ») lue comme une quantité. La relecture avant
enregistrement sert à vérifier ce rattachement.

### Corrections dictées

Un rang valide ne lève pas une ambiguïté comme « retire le tube » quand deux
lignes désignent des tubes. Préserver la saisie humaine en cours sur la ligne
visée. Seule la carte sait si elle a pris la correction. La voix annonce
l'envoi de la proposition à l'écran.

## Arbitrer une exigence du CCTP

Le chiffreur vérifie la citation et justifie le lien dans la revue. Une
exigence liée peut encore demander une décision sur son traitement.

Les plafonds Decisions portent sur l'admission estimée des appels. La dépense
facturée peut dépasser cette estimation. Avant toute activation hors du poste
local, mesurer sous charge le coût du calcul des compteurs et de la purge,
y compris les soldes à zéro. L'activation relève du propriétaire du produit.

## Revue guidée des écarts du métré

Une quantité n'est préremplie que si la phrase ne dit qu'un nombre, en
chiffres, sans signe ni négation, et qui n'est ni un rang, ni une taille, ni une
borne de plage, ni une partie de date, ni une alternative. Un motif n'est
prérempli que si aucune négation ne le précède dans la phrase, même loin :
« ce n'est pas une erreur de lecture : c'est un doublon » ne préremplit rien.

Le préremplissage reprend des mots sans en établir le sens. Le métreur vérifie
la valeur ou le motif affiché avant de confirmer.

## Gabarits de postes

L'aperçu et les postes préparés laissent au membre le soin de vérifier les
discriminants et les synonymes avant application ou enregistrement. Un deuxième
appel ne doit pas lui retirer l'aperçu qu'il est en train de lire.

## Pièces du dossier

Une citation vérifiée atteste que le modèle a pu lire la page. Pour juger la
réponse, vérifier que le passage cité soutient son affirmation. Le coût en
jetons d'une page de PDF est indicatif et varie avec le modèle.

## Données et voix

Les compteurs enregistrés dans la conversation sont indicatifs, car l'auteur
peut écrire dans ses propres messages. Ne pas s'en servir pour un quota ou
une facturation. La conservation et la facturation effectives se vérifient
auprès du fournisseur.

À la voix, la réponse écrite fait foi pour les chiffres. La forme des nombres
et des corrections dans une transcription réelle reste à vérifier.

## Contrôles à couvrir

- Garder l'en-tête et la saisie utilisables à 360 px, sans défilement horizontal même avec une carte longue.
- Vérifier les données transmises, les aperçus et les journaux d'erreur sur chaque surface de conversation.
- Limiter les outils à la surface et aux droits du membre, et réserver la confirmation des gestes métier au membre.
- Appliquer à chaque transport ses bornes de réponse et arrêter aussi la lecture de pièce en cours, sans changer de payeur.
- Rattacher le résultat d'un enregistrement incertain à sa carte et refuser une correction retardée dont le brouillon a changé.
- Vérifier les deux plafonds d'admission Decisions en présence de réservations concurrentes, expirées ou dont le solde est nul.
- Refuser une confirmation arrivée sur un autre poste et empêcher que la touche Entrée de la chatbox valide le dialogue.

## Recette avec le forfait ChatGPT

Sur un poste avec le forfait connecté et une affaire de test contenant un PDF
de quelques pages, lancer `MERGEONE_ASSISTANT=1 npm run dev:chatgpt`. Demander
dans l'éditeur « Que dit le CCTP sur … ? ». Vérifier que le forfait accepte le
PDF, que le passage cité répond à la question et que le lien ouvre la pièce à
la bonne page.
