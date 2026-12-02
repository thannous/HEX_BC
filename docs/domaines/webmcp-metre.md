# Outils de navigateur du métré

La page Métrés d’une affaire déclare quatre outils WebMCP quand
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

Dans l’application ChatGPT, ouvrir **Outils du site** dans la barre
d’adresse. Dans Chrome avec WebMCP activé, ouvrir **DevTools › Application ›
WebMCP**. Les outils se retirent en quittant la vue du tableau ou du
détail.

La chatbox de l’assistant (`MERGEONE_ASSISTANT=1`) mène la même revue sans
WebMCP, par sa pastille, l’écrit et la voix : voir
[Revue guidée des écarts du métré](../metier/assistant.md#revue-guidée-des-écarts-du-métré).
Le motif ou la quantité d’une demande écrite ou vocale n’y part que si le
membre l’a dit ; un agent WebMCP agit pour le membre dans son navigateur, et
le dialogue attend toujours sa confirmation.
