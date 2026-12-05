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

## [Revue guidée des écarts du métré](regles-metre.md#tableau-des-postes)

## Tournée de chiffrage

Une proposition fait un seul changement : offre lue retenue ou, au moteur 3, K FO
ou statut avec motif (moteurs 1 et 2 : toute ligne est chiffrée ; K FO dans la
grille). Prix dicté refusé. Avant et après viennent de la simulation (avant
enregistré : revient non recalculé ; moteur 3 : total de ligne net de remise).
Seul « Appliquer » écrit, sauf si le devis, la ligne ou l'offre a changé ;
Ctrl+Z dans la grille défait l'écriture non enregistrée.

## Gabarits de postes

L'aperçu et les postes préparés laissent au membre le soin de vérifier les
discriminants et les synonymes avant application ou enregistrement. Un deuxième
appel ne doit pas lui retirer l'aperçu qu'il est en train de lire.

## Passer des plans au chiffrage

Sur la page Plans d’une affaire, « Quelle est la prochaine étape ? » propose
d’ouvrir ses métrés. L’assistant indique où confirmer le périmètre, vérifier
les mesures, retenir les quantités et envoyer un plan au devis. Dans le
devis, il s’appuie sur la ligne sélectionnée et les outils de chiffrage
existants. La lecture des plans reçoit le périmètre confirmé, avec ses
repères et ses exclusions, après retrait des quantités et des prix
documentaires.

Sur la fiche d’un poste sans mesure ni saisie, « Propose la quantité de la
DPGF » peut présenter la quantité de référence. La fiche affiche son origine.
Sur un poste dont la saisie est ouverte, le chiffreur l’enregistre en
choisissant sa portée et en cliquant sur « Enregistrer ». Une référence
mise à jour pendant l’ouverture du dialogue doit être relue et confirmée.

## Reprendre un report de métré

Depuis le devis, « Pourquoi cette quantité ? » relit le reçu et la contribution
qui alimente la ligne. Après copie, correction ou redistribution, l’assistant
peut nommer l’opération et distinguer l’apport du métré de la quantité actuelle
du devis. Le lien de preuve ouvre la page attestée. À la voix, l’assistant
peut donner le nom du plan et le numéro de page. Quand la préparation retient
un autre indice, le poste est à revoir et la preuve d’origine reste consultable
tant que ce plan est disponible.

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
