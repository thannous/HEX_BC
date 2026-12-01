# Assistance de préparation et Decisions

La préparation reste entièrement disponible sans IA. L’assistance rédactionnelle
produit des champs et des questions sourcés, à reprendre explicitement dans le
brouillon. Elle utilise le compte ChatGPT sélectionné en développement local.
Un échec du compte ChatGPT ne bascule jamais vers une autre API facturable.
Les suggestions ne confirment ni
périmètre, ni source, ni convention. Elles ne produisent aucune quantité ou
calibration valide. Les données viennent du contexte disponible de l’affaire
(préparation, identité et métadonnées des sources, brief), sans lecture des
conversations personnelles ChatGPT.

Decisions constitue une capacité serveur distincte du routage Responses. Les
réglages du profil et la préparation affichent sa disponibilité et sa consommation
API séparée. Configurer uniquement côté serveur :

```dotenv
MERGEONE_OPENAI_DECISIONS=0
MERGEONE_INTAKE_DECISIONS=0
MERGEONE_TAKEOFF_DECISIONS=0
MERGEONE_ASSISTANT_CCTP_DECISIONS=0
OPENAI_DECISIONS_API_KEY=
```

Ce bloc est prêt à être configuré, sans activation et sans dépense. Les modèles
et les données ne sont pas envoyés au fournisseur pour vérifier la configuration.
Pour activer plus tard le classement autonome, il faut une autorisation de dépense,
une clé API dédiée dans l’environnement privé et les deux indicateurs à `1`.
La seule présence d’une clé ou l’activation de Decisions dans un autre parcours
ne suffit pas à activer le classement des documents.

Ne jamais placer une clé dans une variable `NEXT_PUBLIC_*`, un artefact de test
ou le dépôt. Sans opt-in, aucun appel Decisions n’est effectué. Sans clé dédiée,
le statut est « non configuré ». La présence d’une clé ne prouve pas les droits,
le crédit ou le quota du compte : l’appel utilisateur peut encore échouer. Aucun
test automatique ne sonde des identifiants réels.

Le premier périmètre comprend :

- Intake : lorsque les deux opt-ins sont actifs et la clé configurée, Decisions
  classe directement le contenu préparé localement. ChatGPT n’est pas un préalable,
  même si sa connexion est absente ou échoue. Les PDF sont lus dans un processus
  séparé, arrêté à l’échéance de 15 secondes, avec limites de pages, texte et image
  (le plafond de heap V8 ne constitue pas un plafond de mémoire native totale) :
  deux premières pages, texte limité et aperçu JPEG de la première page
  pour un document scanné. L’aperçu utilise le module canvas optionnel de PDF.js ;
  sans celui-ci, le texte reste exploitable et une pièce scannée reste à classer.
  Les textes/tableurs utilisent leurs extraits bornés existants ; les images
  PNG/JPEG/WebP jusqu’à 1,5 Mo sont transmises comme images. Aucun PDF brut n’est
  envoyé à Decisions. Sans contenu exploitable, aucun appel payant n’est lancé.
  Les métadonnées existantes sont conservées. La catégorie est une proposition
  « À vérifier », y compris si le modèle est confiant. Un refus reste à classer ;
  un échec conserve le secours par nom, sans appel automatique à un autre fournisseur.
  Une sélection explicite de Decisions avec une configuration incomplète bloque
  la relance et ne revient pas silencieusement vers ChatGPT.
- Préparation : classification proposée des pièces, ordre conseillé des questions
  ouvertes et prochaine action parmi les étapes admissibles. Les contrôles métier
  et les inconnues bloquantes restent calculés indépendamment du modèle.
- Cockpit : sur demande explicite, conseil parmi les candidats reconstruits côté
  serveur et encore visibles dans le cockpit. Les actions épinglées sont
  préservées. La réponse n’exécute rien et ne réordonne aucune liste en cours.
- Métré, tri des pages (TI-663) : sur demande explicite à l’étape « Mes documents »
  du niveau Détaillé (C), un appel par page de chaque plan actif (type, niveau,
  zone en questions `choice`). Il exige en plus `MERGEONE_TAKEOFF_DECISIONS=1`
  (`getTakeoffDecisionsCapability()`), sans quoi le bouton est désactivé avec sa
  raison. Les pages sont lues côté serveur par le lecteur partagé
  `src/lib/pdf/page-render-server.ts` (texte borné à 12 000 caractères, vignette
  JPEG de 1 200 px au plus et 1,5 Mo, processus séparé à 768 Mo et 20 s + 10 s
  par page, plafonné à 120 s ; 60 pages au plus par plan, au-delà la sélection
  reste manuelle). Quatre appels au plus en parallèle, plafond de
  200 000 jetons par tri (`TAKEOFF_PAGE_TRIAGE_MAX_TOKENS`), aucun nouvel appel
  après 200 s, arrêt au premier échec, sans relance ni autre fournisseur. Les
  pages inchangées réutilisent leur réponse ; une page illisible reste « À
  vérifier » sans appel et n'empêche pas la lecture des suivantes. Une page n’est proposée à l’écart
  que pour une réponse complète, avec une vignette à laquelle ne manque aucune image du
  PDF (plus de 8 mégapixels ou illisible), d’un type exclu (coupe, façade,
  toiture, masse, pièce écrite) à une confiance d’au moins 0,8 ; toute autre page
  reste retenue « À vérifier ». Voir [Préparation du métré](../metier/preparation-metre.md).
- Métré, classes des groupes de tracés (TI-662) : dans le worker de niveau C, avec
  `MERGEONE_TAKEOFF_VECTORS=1` et `MERGEONE_TAKEOFF_DECISIONS=1`. Les groupes qu'aucun
  mot-clé ne classe passent par les règles (même couleur, bande), puis Decisions pour
  le reste (TI-704 : une question par groupe avec sa propre image, détail « low »,
  classe retenue à un écart p1 − p2 de 0,5). Plafonds : 10 appels de 20 groupes par
  document et traitement, et un plafond de jetons par traitement
  (`TAKEOFF_VECTOR_DECISIONS_MAX_TOKENS`). Au premier échec, Decisions s'arrête pour le
  reste du traitement, sans relance. Un échec ne fait jamais échouer le métré : les
  groupes restent « à revoir ». Un métré du forfait ChatGPT local lit ses groupes avec
  ce forfait plutôt que Decisions (TI-704 option B, aucune clé serveur, aucun jeton
  Decisions) ; seul ce forfait exécute désormais les métrés, le worker n'interroge donc
  plus Decisions pour ses groupes. Voir [Lecture vectorielle](../metier/lecture-vectorielle.md).
- Reprise des prix : sur demande explicite dans l’éditeur, choix parmi les articles
  candidats d’un devis de référence pour les seules lignes « à vérifier »
  (question `choice`, valeur « aucun » admise). La proposition ne coche aucune ligne
  et n’écrit rien ; voir [Reprise des prix](../metier/reprise-des-prix.md).

L’adaptateur utilise `gpt-6-luna` et `POST /v1/decisions`. Il accepte un message
développeur, un `detail` par image, et des questions portant leurs propres parties
(mots, JSON, image) ; l’empreinte de requête ne garde que le hachage des images. Il valide
séparément chaque réponse, ses choix et ses scores. La `confidence` d’un choix est
l’écart entre ses deux premières probabilités, pas la probabilité du choix. Une réponse absente, invalide ou refusée
reste à revoir ; les autres restent exploitables. Une erreur réseau, de quota ou
d’accès ne déclenche ni reprise automatique, ni autre fournisseur facturable.
L’empreinte de requête inclut le tenant, l’utilisateur, les sources et les choix.
Le cache du fournisseur est cloisonné par tenant et utilisateur. Les clés et les
erreurs brutes du fournisseur ne sont jamais renvoyées au navigateur.

Les relances unitaires, par sélection et globales utilisent le même classement.
La disponibilité de Decisions peut les autoriser même sans ChatGPT local.
Les gardes tenant/projet, source manuelle, date de modification manuelle, suppression
et concurrence restent appliquées avant la relance et lors de l’écriture du résultat.
« Valider » garde la décision humaine et actualise ensuite le dossier et le brief.

## Validation manuelle de l’intégration autonome

Aucun test ni appel fournisseur n’a été lancé pour cette modification, conformément
à la demande du propriétaire. La préparation de configuration laisse les opt-ins
désactivés. Après une activation explicitement autorisée et un budget convenu,
relancer une seule pièce non manuelle à la fois : PDF avec texte, PDF scanné, image
et tableur. Répéter avec ChatGPT déconnecté pour constater l’indépendance.
Vérifier la proposition, son maintien « À vérifier », le refus/échec éventuel,
la conservation des métadonnées et des classements manuels, puis confirmer via
« Valider ». Les autres formats restent en classement manuel si aucun extrait
local n’est disponible. Aucun résultat simulé ne prouve la précision métier.

Les suggestions acceptées conservent leur provenance bornée dans la préparation
et son instantané : affaire/tenant, révision, empreintes, date, fournisseur/modèle,
version de consigne, consommation et identifiants acceptés. Les propositions non
acceptées restent dans la réponse de l’assistant. Changer la préparation ou ses
sources invalide la proposition affichée ; une mutation conserve ses contrôles
d’accès et de concurrence habituels.

## Qualification

La couverture historique utilise des réponses simulées et n’appelle pas OpenAI.
Ils couvrent le contrat transport, le cloisonnement, les candidats inconnus,
les refus partiels, les erreurs et la conservation des données confirmées.
La campagne navigateur déterministe valide la préparation manuelle sans accès IA.
Ces résultats ne qualifient pas la modification autonome actuelle et ne prouvent
ni l’accès réel à Decisions ni sa précision métier.

Un essai réel exige un accès configuré et autorisé, une affaire témoin du tenant
désigné et un budget API connu. Fixer les sources et la version du code, noter
les catégories/questions/actions attendues avant l’appel, puis consigner les
propositions, refus, consommation et corrections humaines. Ne pas qualifier la
précision à partir des seules probabilités du modèle. Aucun appel réel n’est
nécessaire pour vérifier le parcours manuel.

## Banc du tri des pages (TI-663)

`npm run takeoff:bench -- --mode triage --dataset <dataset> --docs <ids|all>
--max-decisions-tokens <n> --out <run_path>` applique le tri du produit à chaque
PDF du jeu privé qui a une vérité `truth/pages/<id>.json`, avec un contexte de banc
(`bench:<id>`, empreinte du plan), un passage par page et par version de consigne,
sans relance, sous le plafond donné (vérifié avant chaque appel), et s’arrête au
premier échec. Il ne lit que `OPENAI_DECISIONS_API_KEY` et
`MERGEONE_OPENAI_DECISIONS=1`, injectés pour la commande seule : jamais
`--env-file`, et la clé n’entre pas dans le rapport. Le rapport donne les pages
gardées proposées à l’écart (le rappel doit rester à 100 %), la précision par type,
le seuil qui garderait chaque page utile hors réserve, les jetons et les durées.
Une extraction peut ensuite ne lire que les pages retenues (`--pages-from
<rapport du tri>`), comme le worker ne copie que les pages confirmées.

La dépense suit le budget de TI-658 (2 M de jetons par exécution, 10 M sur L2 à
L4). La première mesure (3 novembre 2026, consigne `takeoff-page-triage-v1`) est
publiée sur TI-658 ; la réserve n’a servi qu’une fois, seuil figé à 0,8.

La consigne `takeoff-page-triage-v2` (TI-671) ajoute un extrait borné du
cartouche à la question de niveau. TRI01 vérifie qu’un niveau au-delà des
12 000 caractères apparaît dans le tri d’un PDF fictif. La mesure p50/p95 sur un
DCE multipage relève de TI-706.

Références officielles vérifiées le 29 octobre 2026 :
[guide Decisions](https://developers.openai.com/api/docs/guides/decisions) et
[création d’une décision](https://developers.openai.com/api/reference/resources/decisions/methods/create).
