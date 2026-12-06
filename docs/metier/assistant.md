# Assistant de chiffrage

La carte conserve les montants de la révision ouverte. Le détail du coût
interne suit les droits du membre. Les désignations et les pièces sont des
données. Le membre vérifie à l’écran les gestes préparés par l’assistant.

## Une conversation

Dans une affaire, elle est enregistrée avec l’affaire ; ailleurs, l’onglet la
garde. L’étiquette du champ dit sur quoi porte le message ; sans étiquette,
l’aide répond. Liens de rubrique et fichiers joints ne sont pas enregistrés.
Sous une réponse, seule une lecture refusée reste dite.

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

Le chiffreur vérifie la citation, justifie le lien et décide du traitement.
Les plafonds Decisions encadrent l’admission estimée. Avant une activation par
le propriétaire, mesurer sous charge les compteurs et la purge, soldes à zéro
compris. La dépense facturée peut dépasser l’estimation.

## [Revue guidée des écarts du métré](regles-metre.md#tableau-des-postes)

## Tournée de chiffrage

Une proposition fait un seul changement : offre lue retenue ou, au moteur 3, K FO
ou statut avec motif (moteurs 1 et 2 : toute ligne est chiffrée ; K FO dans la
grille). Prix dicté refusé. Avant et après viennent de la simulation (avant
enregistré : revient non recalculé ; moteur 3 : total de ligne net de remise).
Seul « Appliquer » écrit, sauf si le devis, la ligne ou l'offre a changé ;
Ctrl+Z dans la grille défait l'écriture non enregistrée.

## Gabarits de postes

Vérifier les discriminants et les synonymes dans l’aperçu. Une deuxième demande
doit conserver l’aperçu que le membre consulte.

## Passer des plans au chiffrage

Depuis Plans, « Quelle est la prochaine étape ? » mène aux Métrés. Le lecteur
reçoit les repères et exclusions confirmés, sans quantités ni prix documentaires.
Sur la fiche sans mesure ni saisie, « Propose la quantité de la DPGF » affiche
son origine. Le chiffreur choisit la portée et clique sur « Enregistrer » si la
fiche le permet. Une référence modifiée exige une nouvelle confirmation.

## Reprendre un report de métré

Dans le devis, « Pourquoi cette quantité ? » distingue l’apport du métré et la
quantité actuelle, y compris après copie, correction ou redistribution. La
preuve ouvre la page attestée. À la voix, l’assistant donne le plan et la page.
Si la préparation retient un autre indice, le poste est à revoir et la preuve
d’origine reste consultable tant que le plan est disponible.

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

- Vérifier l’interface à 360 px et les données, aperçus et erreurs de chaque surface.
- Contrôler les droits par page et la confirmation humaine sur le bon poste. Entrée dans la chatbox doit rester sans effet sur le dialogue.
- Vérifier les bornes, l’arrêt de la lecture de pièce et la conservation du payeur.
- Rattacher l’enregistrement incertain à sa carte et refuser une correction si le brouillon a changé.
- Tester les deux plafonds Decisions avec réservations concurrentes, expirées et soldes nuls.
- Comparer le total HT après « Appliquer » et Ctrl+Z.

## Recette avec le forfait ChatGPT

Sur un poste avec le forfait connecté et une affaire de test contenant un PDF
de quelques pages, lancer `MERGEONE_ASSISTANT=1 npm run dev:chatgpt`. Demander
dans l'éditeur « Que dit le CCTP sur … ? ». Vérifier que le forfait accepte le
PDF, que le passage cité répond à la question et que le lien ouvre la pièce à
la bonne page.
