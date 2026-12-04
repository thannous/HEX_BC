# Outils de navigateur du métré

La page Métrés d’une affaire déclare ses outils WebMCP quand
`MERGEONE_WEBMCP=1` est défini côté serveur, que le membre peut lire l’affaire,
que son module Métré est activé et que le navigateur propose WebMCP. Le
paramètre est désactivé par défaut.

- `filtrer_ecarts_metre` affiche les écarts DPGF strictement supérieurs à 1 %
  qui restent à vérifier. Le paramètre facultatif `section` désigne une section
  racine, avec ou sans majuscules et accents. Sans section, le filtre porte
  sur toute l’affaire. L’outil indique les sections disponibles si le nom est
  inconnu, signale l’absence de référence DPGF ou demande de préciser une
  section si le périmètre dépasse la limite de lecture.
- `ouvrir_preuve_ecart` ouvre le détail avec l’identifiant `poste` d’une
  ligne et conserve les filtres pour le retour. Il attend jusqu’à 15 secondes
  le rendu du plan ou son message d’indisponibilité, ainsi que la vérification
  de la décision. Le champ `affiche` vaut `false` si le rendu dépasse ce délai.
  La quantité retenue et l’écart sont renvoyés quand la fiche les affiche.
  Sinon, `decisionIndisponible` reprend le message de la fiche.
- `poste_suivant` actionne le « Suivant » de la fiche ouverte et renvoie le
  libellé du poste affiché ensuite, avec sa place dans la liste (`position`,
  `total`). Au dernier poste, ou sans fiche ouverte, il renvoie un refus.
- `preparer_decision_poste` ouvre sur la fiche ouverte la confirmation d’un
  geste qu’elle offre sur ce poste : `geste` vaut `accepter_mesure`,
  `ecarter` (avec un `motif` facultatif de la liste du dialogue :
  `hors_perimetre`, `doublon`, `erreur_lecture`, `autre`) ou
  `saisir_quantite` (avec une `quantite` entière facultative). Le motif ne
  part qu’avec « Écarter », la quantité qu’avec « Saisir une quantité ». Il
  n’enregistre rien : le métreur vérifie et confirme dans le dialogue. Il
  s’applique au poste affiché au moment de l’appel (il n’a pas de question
  à confronter). Un membre qui ne peut pas décider, un geste que la fiche
  n’offre pas, ou une confirmation déjà ouverte ou en cours d’enregistrement
  reçoivent un refus, et rien ne s’ouvre. Le dialogue ouvert donne le focus
  à son titre : seule une action du métreur dans le dialogue confirme.

Les outils modifient la vue et renvoient les données des lignes affichées. Accepter,
retenir, écarter ou saisir une mesure reste un geste du membre : aucun outil
ne confirme un dialogue ni ne coche les vérifications de « Retenir cette
mesure ». Les refus
sont renvoyés sous la forme `{ "erreur": "…" }`. Une réponse tient en
1 500 caractères, avec au plus huit lignes et des libellés limités à
60 caractères. Le champ `autres` compte les lignes de la page affichée
omises de la réponse. Pour un poste en « État inconnu », le champ `etat`
indique la relecture et les quantités sont masquées. Les libellés et noms de
plans proviennent des documents du dossier et sont signalés à l’agent comme
contenu non fiable.

Dans le lecteur vectoriel, choisir une surface sur une feuille retenue, avec le
PDF affiché et les droits de modification. Deux outils se rendent disponibles.

- `lire_surface_metre` renvoie les identifiants de la surface et de la feuille,
  le nom du plan, son indice, sa page et les surfaces brute et nette enregistrées.
- `proposer_deduction_metre` attend `surface`, `feuille`, `point_m` et `motif`.
  Le point est donné en mètres depuis le coin supérieur gauche de la feuille.
  Le moteur cherche le contour fermé autour du point et recalcule le net proposé
  avec les déductions existantes. Le chiffreur peut déplacer les sommets et
  modifier le motif avant de valider la zone dans le lecteur.

Le chiffreur peut ouvrir le poste depuis **Ouvrir le métré de cette ligne** dans
le menu d’une ligne DPGF du devis. Le report de surface nette part du bilan de
la feuille et exige une contribution unique de sol net liée à cette géométrie.
Le chiffreur retient ensuite la mesure sur le poste, puis confirme l’envoi au
brouillon du devis. Le prix unitaire reste celui de la ligne. Les règles d’envoi
s’appliquent en présence d’une quantité DPGF, d’une saisie ou d’un apport antérieur.
Une révision écartée conserve son bilan antérieur et affiche la relecture requise.

Dans l’Atelier de métré, **Comptage des symboles** ouvre la feuille du poste et
la revue des repères. Lorsque le membre peut modifier le comptage sur la feuille
affichée, deux outils WebMCP s’ajoutent.

- `lire_feuille_comptage` renvoie les identifiants `poste`, `reponse` et `page`,
  le nom de la feuille et l’exemple encadré sur cette feuille, s’il existe.
- `proposer_reperes_metre` attend ces trois identifiants. Il utilise l’exemple
  encadré ou le rectangle `exemple.cadre`, dont les coordonnées sont normalisées
  depuis le coin supérieur gauche du PDF affiché. `exemple.equipement` précise
  que le symbole d’exemple est lui-même à compter. Une recherche crée des repères
  proposés et ouvre la même revue que le bouton de recherche.

La fiche d’un repère relie sa position au symbole d’origine et indique la
méthode de rapprochement. Le chiffreur arbitre les propositions, vérifie les
pages, puis compare le comptage vérifié à la référence DPGF. Il choisit le
comptage dans le détail du poste avant de confirmer l’envoi au devis.

Dans l’application ChatGPT, ouvrir **Outils du site** dans la barre
d’adresse. Dans Chrome avec WebMCP activé, ouvrir **DevTools › Application ›
WebMCP**. Chaque outil se retire quand la vue qui le publie est quittée.

La chatbox de l’assistant (`MERGEONE_ASSISTANT=1`) mène la même revue sans
WebMCP, par sa pastille, l’écrit et la voix : voir
[Revue guidée des écarts du métré](../metier/assistant.md#revue-guidée-des-écarts-du-métré).
Le motif ou la quantité d’une demande écrite ou vocale n’y part que si le
membre l’a dit ; un agent WebMCP agit pour le membre dans son navigateur, et
le dialogue attend toujours sa confirmation.

## Gabarits de postes

La page Métrés d’une affaire et la page **Gabarits de postes** (liste et
éditeur) déclarent aussi, aux mêmes conditions, les outils des gabarits de
postes. Ce sont les outils de l’assistant écrit, avec les mêmes réponses et les
mêmes bornes : voir [Gabarits de postes](../metier/assistant.md#gabarits-de-postes).

- `lister_gabarits` et `lire_gabarit` lisent avec le compte du membre et
  l’entreprise de la page. Après un changement de compte ou d’entreprise,
  actualisez la page. Pour lire la suite d’un gabarit, transmettez son
  `prochain_offset` et la `version` de la première page.
  Ils sont annotés en lecture seule.
- `ouvrir_apercu_gabarit` (`gabarit`), sur la page Métrés : affiche « Postes à
  mesurer » en entier si la page ne le montre pas (`?postes=liste`), attend la
  liste jusqu’à 15 secondes puis ouvre le dialogue **Appliquer un gabarit** sur
  l’aperçu, comme « Voir l’aperçu ». Il rend le résumé de l’aperçu, sans son
  jeton. Hors de la page Métrés de l’affaire, ou sur une analyse antérieure, il
  renvoie « Ouvrez le métré de cette affaire pour appliquer un gabarit. ». Quand
  aucun gabarit ne s’applique (une DPGF exploitable fournit la liste, le membre
  ne peut pas la modifier, la liste est indisponible), la page affiche la raison
  et l’outil la renvoie. Les autres refus s’affichent aussi, « Demande de
  l’assistant refusée : … », dans le dialogue ouvert ou en tête de la page.
- `preparer_postes_gabarit` (`postes`, 1 à 20), dans l’éditeur d’un gabarit
  personnel : ajoute les postes à vérifier, sans enregistrer. Une famille
  inconnue est refusée en nommant celles de l’éditeur, et rien n’est ajouté.

Les deux derniers outils ne sont pas annotés en lecture seule : ils changent
l’écran. Aucun n’applique un gabarit ni n’enregistre un gabarit : « Confirmer
l’application », « Enregistrer mon gabarit », « Supprimer mon gabarit » et
« Confirmer la suppression » portent `data-agent-confirm` et restent au membre.
Les titres, familles, désignations et synonymes sont signalés à l’agent comme
contenu non fiable.

Ces écrans déclarent aussi les outils `snapshot`, `query` et `act` de UI SDK
(sauf avec `MERGEONE_UI_AGENT=0`) : la liste et l’éditeur des gabarits, et le
dialogue **Appliquer un gabarit** tant qu’il est ouvert. Ils suivent la règle
décrite dans [Outils de UI SDK](webmcp-devis.md#outils-de-ui-sdk) : un agent
lit l’écran et change la vue, il ne presse aucun bouton et ne saisit rien.
