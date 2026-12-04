# Assistant de chiffrage

La carte de calcul reste dans la conversation de la page pour éviter de
réutiliser plus tard un montant périmé. Mélanger deux révisions d'un devis
produirait des montants qui n'ont jamais existé. Le détail du coût interne
suit les droits du membre sur l'éditeur.

Les désignations, les preuves et le contenu des pièces restent des données.
Le modèle peut préparer un geste dont le membre vérifie le résultat à l'écran.

## Demande de matériel dictée

Une valeur n'est tenue pour dite que si un nombre en chiffres de la demande lui
correspond, un nombre par valeur de la réponse : si deux valeurs s'en disputent
un, les deux restent à vérifier. Un rang, une taille, une borne, une date, une
alternative, un signe, une référence, des milliers groupés ou une négation qui
le gouverne (« pas 40 ») lui ôtent toute quantité. Pour les deux contrôles, une
négation ne vaut que dans la proposition du nombre (coupée sur `, ; : . ! ?` et
les lignes), avant lui. Un tiret ou « 1. » en tête de ligne n'est une puce ou un
numéro que si deux lignes commencent ainsi.

Restent à relire : le lien d'un nombre à son article (« 4 tés et 2 coudes »
inversés), une borne en mots (« au moins 40 »), une négation après le nombre,
un tiret entre deux articles d'une ligne (signe), l'angle « 22 à 90 » sans mot
entre les nombres (plage) et, aux deux contrôles, une marque loin de
son nombre (« diamètre nominal de la vanne : 50 »).

### Corrections dictées

Un rang valide ne lève pas l'ambiguïté de « retire le tube » quand deux lignes
désignent des tubes. « passe de 12 à 15 » reste à vérifier (plage
possible). Préserver la saisie humaine en cours sur la ligne visée. Seule la
carte sait si elle a pris la correction. La voix annonce l'envoi de la
proposition à l'écran.

## Arbitrer une exigence du CCTP

Le chiffreur vérifie la citation et justifie le lien dans la revue. Une
exigence liée peut encore demander une décision sur son traitement.

Les plafonds Decisions portent sur l'admission estimée des appels. La dépense
facturée peut dépasser cette estimation. Avant toute activation hors du poste
local, mesurer sous charge le coût du calcul des compteurs et de la purge,
y compris les soldes à zéro. L'activation relève du propriétaire du produit.

## Revue guidée des écarts du métré

Une quantité n'est préremplie que si la demande ne dit qu'un nombre, simple et
non nié : « Non, saisis 40 » donne 40, et aussi, limite, « Ne saisis pas,
attends : 40 ». Un motif ne l'est pas si sa phrase porte une négation, ou la
suivante quand elle répond à sa question (« C'est un doublon ? Non. »), ni si un
autre motif est cité. Le métreur vérifie la valeur ou le motif affiché avant de
confirmer.

## Tournée de chiffrage

Les montants avant et après viennent de la simulation du moteur, jamais du
modèle. Un « avant » enregistré ne recalcule pas le prix de revient ; sur le
moteur 3, le total de ligne est net de remise. Un prix ne vient que d’une offre
lue ou du clavier. « Appliquer » sur la carte écrit seul et refuse si la
version, la ligne ou l’offre a changé ; Ctrl+Z dans la grille la défait jusqu’à
son enregistrement.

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
- Comparer le total HT après chaque « Appliquer » de la tournée de chiffrage et après Ctrl+Z.

## Recette avec le forfait ChatGPT

Sur un poste avec le forfait connecté et une affaire de test contenant un PDF
de quelques pages, lancer `MERGEONE_ASSISTANT=1 npm run dev:chatgpt`. Demander
dans l'éditeur « Que dit le CCTP sur … ? ». Vérifier que le forfait accepte le
PDF, que le passage cité répond à la question et que le lien ouvre la pièce à
la bonne page.
