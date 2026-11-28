# Outils de navigateur du métré

La page Métrés d’une affaire déclare deux outils WebMCP quand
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

Les outils modifient la vue et renvoient les données des lignes affichées. Accepter,
retenir, écarter ou saisir une mesure reste un geste du membre. Les refus
sont renvoyés sous la forme `{ "erreur": "…" }`. Une réponse tient en
1 500 caractères, avec au plus huit lignes et des libellés limités à
60 caractères. Le champ `autres` compte les lignes de la page affichée
omises de la réponse. Pour un poste en « État inconnu », le champ `etat`
indique la relecture et les quantités sont masquées. Les libellés et noms de
plans proviennent des documents du dossier et sont signalés à l’agent comme
contenu non fiable.

Dans l’application ChatGPT, ouvrir **Outils du site** dans la barre
d’adresse. Dans Chrome avec WebMCP activé, ouvrir **DevTools › Application ›
WebMCP**. Les deux outils se retirent en quittant la vue du tableau ou du
détail.
