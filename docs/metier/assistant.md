# Assistant de chiffrage

La carte de calcul reste dans la conversation de la page pour éviter de
réutiliser plus tard un montant périmé. Mélanger deux révisions d'un devis
produirait des montants qui n'ont jamais existé. Le détail du coût interne
suit les droits du membre sur l'éditeur.

Les désignations, les preuves et le contenu des pièces restent des données.
Le modèle peut préparer un geste dont le membre vérifie le résultat à l'écran.

## Demande de matériel dictée

Une valeur n'est dite que si un nombre en chiffres de la demande lui répond, un
par valeur ; disputé entre deux valeurs, il les laisse à vérifier. Lui ôtent la
quantité : rang, taille, borne, date, alternative, signe, référence, milliers
groupés, négation qui le gouverne (« pas 40 »). Aux deux contrôles, une négation
ne vaut que dans la proposition du nombre, avant lui (coupure : `, ; : . ! ?` et
lignes). Tiret ou « 1. » en tête de ligne : puce ou numéro si deux lignes
commencent ainsi.

À relire : nombre lié au mauvais article (« 4 tés et 2 coudes » inversés), borne
en mots (« au moins 40 »), négation après le nombre, tiret entre deux articles
d'une ligne (signe), angle « 22 à 90 » sans mot entre les nombres (plage) et,
aux deux contrôles, marque loin de son nombre (« diamètre nominal de la vanne :
50 »).

### Corrections dictées

Un rang valide ne lève pas l'ambiguïté de « retire le tube » face à deux tubes ;
« passe de 12 à 15 » reste à vérifier (plage). Préserver la saisie en cours sur
la ligne visée. Seule la carte sait si elle a pris la correction ; la voix
annonce l'envoi à l'écran.

## Arbitrer une exigence du CCTP

Le chiffreur vérifie la citation et justifie le lien dans la revue. Une
exigence liée peut encore demander une décision sur son traitement.

Les plafonds Decisions portent sur l'admission estimée des appels. La dépense
facturée peut dépasser cette estimation. Avant toute activation hors du poste
local, mesurer sous charge le coût du calcul des compteurs et de la purge,
y compris les soldes à zéro. L'activation relève du propriétaire du produit.

## Revue guidée des écarts du métré

Une quantité n'est préremplie que si la demande dit un seul nombre, simple et
non nié : « Non, saisis 40 » donne 40, et, limite, « Ne saisis pas, attends :
40 » aussi. Aucun motif n'est prérempli si sa phrase porte une négation, ou la
suivante quand elle répond à sa question (« C'est un doublon ? Non. »), ni si un
autre motif est cité. Le métreur vérifie la valeur ou le motif affiché avant de
confirmer.

## Tournée de chiffrage

Une proposition fait un seul changement sur une ligne : offre lue retenue, K FO
ou statut avec motif ; un prix dicté est refusé. Avant et après viennent de la
simulation du moteur (avant enregistré : prix de revient non recalculé ; moteur
3 : total de ligne net de remise). Rien n'est écrit avant « Appliquer », refusé
si la version, la ligne ou l'offre a changé ; Ctrl+Z dans la grille défait
l'écriture jusqu'à son enregistrement.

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
- Comparer le total HT après chaque « Appliquer » de la tournée et après Ctrl+Z.

## Recette avec le forfait ChatGPT

Sur un poste avec le forfait connecté et une affaire de test contenant un PDF
de quelques pages, lancer `MERGEONE_ASSISTANT=1 npm run dev:chatgpt`. Demander
dans l'éditeur « Que dit le CCTP sur … ? ». Vérifier que le forfait accepte le
PDF, que le passage cité répond à la question et que le lien ouvre la pièce à
la bonne page.
