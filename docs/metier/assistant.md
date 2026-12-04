# Assistant de chiffrage

La carte de calcul reste dans la conversation de la page pour éviter de
réutiliser plus tard un montant périmé. Mélanger deux révisions d'un devis
produirait des montants qui n'ont jamais existé. Le détail du coût interne
suit les droits du membre sur l'éditeur.

Les désignations, les preuves et le contenu des pièces restent des données.
Le modèle peut préparer un geste dont le membre vérifie le résultat à l'écran.

## Demande de matériel dictée

Une quantité ou une dimension n'est tenue pour dite que si un nombre en chiffres
de la demande lui correspond. Un nombre ne vaut que pour une valeur dans toute
la réponse : si deux valeurs s'en disputent un, les deux restent à vérifier. Un
rang, une taille, une borne, une date, une alternative, un signe, une référence
ou une négation qui le gouverne (« pas 40 ») lui ôtent toute quantité ;
« 12 coudes, non 14 » garde 14. Un nombre aux milliers groupés (« 1 200 »)
reste à vérifier.

Ne sont pas reconnus : le rattachement d'un nombre à son article (« 4 tés et
2 coudes » lu à l'envers passe), une borne dite en mots (« au moins 40 »), une
négation qui suit le nombre (« 40 ? non ») et un tiret entre deux articles
d'une ligne (« 12 coudes - 6 vannes », lu comme un signe). La relecture avant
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

Une quantité n'est préremplie que si la demande ne dit qu'un nombre, simple,
sans négation avant lui dans sa phrase : « Ne saisis pas, attends : 40 » ne
préremplit rien. Un motif ne l'est que sans négation avant lui dans sa phrase
ni après lui, et sans autre motif cité : « C'est un doublon ? Non. » ne
préremplit rien.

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
