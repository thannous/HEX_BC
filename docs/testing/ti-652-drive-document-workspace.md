# TI-652 — dossier documentaire et liens Google Drive

## Modèle depuis le 28 octobre 2026 : comptes conservés, pièces liées sans copie

Un compte Google ajouté par un membre reste enregistré pour ses prochaines visites,
dans toutes ses affaires du tenant actif. Les comptes sont personnels : un autre
membre, même administrateur, ne les voit pas et ne peut pas les utiliser. Le panneau
Drive permet de choisir le compte, de parcourir Mon Drive, les fichiers partagés
avec le membre (par exemple le Drive d’un collègue) et les Drives partagés.

Une affaire peut mémoriser son dossier Drive : le panneau s’ouvre directement dessus
à chaque retour, et repart de Mon Drive si le compte choisi n’y a plus accès.

Une pièce choisie dans Drive n’est plus copiée dans `affaire-intake`. MergeOne
enregistre un lien : identifiant du fichier, dossier d’origine, révision lue, compte
qui l’a lié. Le classement lit le fichier dans Drive avec le compte de ce membre,
dans les limites suivantes (50 Mo par fichier, 64 fichiers par lien, formats
du dépôt local), et vérifie que la révision n’a pas changé pendant la lecture.
À l’ouverture de l’aperçu d’une pièce liée, le propriétaire de l’affaire ou un
administrateur voit si le numéro de version Drive a augmenté depuis la révision
enregistrée, ou si la vérification est impossible. Google peut incrémenter ce
numéro lors d’un changement de métadonnées. Le contrôle lit les métadonnées de
cette pièce avec le compte qui l’a liée. La relance de l’analyse reste manuelle.
Un même fichier n’est lié qu’une fois par affaire ; retirer le lien laisse le
fichier dans Drive et permet de le lier à nouveau.

Retirer un compte efface le jeton et révoque l’accès chez Google, sauf si le même
compte Google reste connecté ailleurs dans MergeOne (autre tenant ou autre membre) :
Google révoque en une fois tous les jetons d’un compte. Les pièces déjà liées restent
dans l’affaire ; les sélectionner de nouveau dans Drive les rattache au compte choisi,
sans nouvelle pièce, et relance leur analyse si elle avait échoué. Un compte dont
Google a révoqué l’accès est signalé « à reconnecter » ; le reconnecter relance
l’analyse des pièces liées avec lui qui avait échoué. Un membre retiré d’un tenant
perd les comptes Google ajoutés dans ce tenant, et le classement ne lit plus jamais
un fichier avec le compte d’un ancien membre.

Une DPGF liée depuis Drive s’importe depuis le dossier comme une copie : le serveur la
lit dans Drive au moment de la revue PDF et de l’import, avec le compte du membre qui
l’a liée ; le navigateur n’en reçoit que le nom et la taille actuelle. La version
importée est celle présente dans Drive à ce moment, et l’import est refusé si le format
du fichier a changé depuis son lien. Comme tout import, il conserve son fichier source
dans `dpgf-imports`, y compris après le retrait du lien. Si l’accès Google du compte
qui a lié le fichier a expiré, le message demande à son membre de le reconnecter.

Un plan lié depuis Drive garde une seule copie : sa copie de travail pour le métré
(décision de Thanh, 28/10/2026). Le dossier, lui, ne garde que le lien. La
synchronisation des plans lit le fichier dans Drive, côté serveur et avec le compte
du membre qui l’a lié, puis le dépose dans le jeu « Plans import » comme une copie
de plan du dossier (`intake_storage_path` nul, `intake_drive_file_id` renseigné).
Cette copie suit les mêmes gardes que celles des pièces stockées : génération,
nettoyage réservé, suppression refusée tant que le lien vit. Elle est retirée avec le
lien ou quand la pièce n’est plus classée en plans. Une fois complète, elle lève la
pièce manquante « plans », en TypeScript comme dans `affaire_has_stored_plan`. Si
Drive est désactivé, si le compte a été retiré, si l’accès a expiré ou si la lecture
est coupée, la copie est simplement reportée à la synchronisation suivante, sans
faire échouer le métré. La suppression d’une pièce n’attend pas Drive pour les
autres plans liés, et le worker renouvelle son bail avant chaque lecture. Une copie
déjà faite reste en place quand le compte est retiré. Si une réservation de copie n’a
jamais reçu ses octets et que le fichier a changé dans Drive depuis, la
synchronisation demande de retirer puis relier le fichier. Les pièces Drive ne
servent pas encore de références sources vérifiées.

### Sécurité

- Connexion OAuth côté serveur (code + PKCE, `access_type=offline`, portée
  `drive.readonly`). L’état est scellé dans un cookie `httpOnly` lié au membre et
  au tenant, valable 10 minutes ; le retour ne porte qu’un code de résultat.
- Le refresh token est chiffré par l’application (AES-256-GCM, données associées :
  tenant, membre, compte Google) avant d’entrer en base, dans `private`, lisible
  seulement par le service role. Le navigateur ne reçoit jamais de jeton Google.
- Seul le retour OAuth enregistre un compte, par le service role, pour le membre et le
  tenant qu’il a vérifiés : un membre ne peut pas déclarer un compte Google par son
  identifiant (ce qui ferait passer le compte d’un collègue pour partagé et éviterait sa
  révocation).
- En base, un membre ne peut lier un fichier ou un dossier qu’avec un compte à lui
  (trigger `zzz_guard_google_drive_connection_reference`) : un autre rédacteur de
  l’affaire ne peut pas faire lire le Drive d’un collègue au worker.
- Chaque opération revérifie l’appartenance au tenant et l’accès à l’affaire avant
  d’utiliser un jeton.

### Configuration d’un environnement

Variables (toutes requises, avec le service role ; sinon Drive reste désactivé) :

- `MERGEONE_GOOGLE_DRIVE_ENABLED=true`
- `MERGEONE_GOOGLE_DRIVE_CLIENT_ID` et `MERGEONE_GOOGLE_DRIVE_CLIENT_SECRET` d’un
  client OAuth « Application Web » ;
- `MERGEONE_GOOGLE_DRIVE_TOKEN_KEY` : 32 octets aléatoires en base64
  (`openssl rand -base64 32`). En changer oblige les membres à ajouter de nouveau
  leurs comptes.

Dans Google Cloud, utiliser un client OAuth par environnement (local, recette,
production) et y déclarer comme URI de redirection autorisée
`<origine>/api/google-drive/oauth/callback`. Retirer un compte révoque son accès chez
Google pour tout le client OAuth : avec un client partagé, un retrait en local
couperait aussi la connexion de production du même compte Google. Déclarer aussi
la portée `https://www.googleapis.com/auth/drive.readonly` sur l’écran de
consentement. Cette portée donne la lecture de tout le Drive du compte : son
activation sur un environnement réel reste soumise à validation.

La migration `20261029024800_google_drive_links` est à appliquer sur le backend
partagé avant le déploiement de ce code.

### Pilote par sélection explicite

Pour une pile possédée et des fichiers fictifs, activer
`MERGEONE_GOOGLE_DRIVE_PICKER_READ=true` avec un client OAuth Web propre à la
recette. Cette configuration exige la clé Google Picker et le numéro du même
projet Google Cloud, via `MERGEONE_GOOGLE_PICKER_API_KEY` et
`MERGEONE_GOOGLE_CLOUD_PROJECT_NUMBER`. Le consentement demande uniquement
`https://www.googleapis.com/auth/drive.file` et l’utilisateur doit choisir les
fichiers dans Picker avant de confirmer leur lien à l’affaire. La sélection du
contenu de dossiers entiers est indisponible pendant le pilote. Les fichiers
des Drives partagés peuvent être choisis dans la vue correspondante de Picker.

Le jeton de rafraîchissement reste scellé côté serveur. Un jeton d’accès Google
est remis à Picker en mémoire lorsque le membre ouvre le sélecteur. L’application
utilise la portée pour lire et classer les fichiers choisis. Le pilote
désactive le commentaire et le renommage dans MergeOne.

Dans Google Cloud, activer Drive API et Google Picker API pour le projet de
recette et déclarer la portée `drive.file` pour les comptes de test. Par
exemple, avec un serveur à `http://localhost:3139`, déclarer exactement
cette origine et `http://localhost:3139/api/google-drive/oauth/callback` dans le
client Web. Si la clé Picker est restreinte par site, prévoir l’origine de test
et `https://docs.google.com/*`, comme l’exige l’iframe Google Picker. Utiliser
une clé restreinte à Google Picker API. [Configuration du sélecteur Google](https://developers.google.com/workspace/drive/picker/guides/web-picker) · [Règles des URI OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)

Pour la recette réelle, refuser le premier consentement et vérifier l’absence
de compte, puis accepter avec le compte de test et confirmer la portée exacte
renvoyée par Google. Lier trois fichiers fictifs dont un plan PDF et un DPGF,
vérifier le classement après rechargement, retirer le compte, puis vérifier que
Google refuse le jeton. Garder les valeurs des jetons hors du reçu.

### Vérifications

- Unitaires (Google simulé) : persistance d’un compte sans exposer son jeton,
  renouvellement de l’accès, navigation Partagés avec moi / Drives partagés, lien
  unique sans téléchargement, échecs partiels, dossier d’affaire, compte d’un autre
  membre refusé, lien orphelin rattaché avec relance de son analyse échouée,
  reconnexion, révocation, jeton scellé pour un autre compte refusé, lecture bornée
  par le classement ; parcours OAuth (état, cookie, refus, portée, accès durable,
  retour, relance des analyses échouées avec le compte reconnecté) ; panneau Drive,
  y compris un changement de compte pendant son premier chargement.
- pgTAP `google-drive-links.test.sql` : comptes visibles par leur seul membre,
  jeton illisible et fonction de lecture réservée au service role, enregistrement
  réservé au service role et à un membre du tenant, lien ou dossier refusé avec le compte d’un autre membre,
  pas de copie stockée pour un lien, lien unique actif, retrait puis nouveau lien,
  isolation du tenant, suppression d’un compte qui conserve les pièces (y compris
  retirées), compte Google partagé signalé au serveur, comptes retirés avec le membre.
- Copie de travail des plans Drive (Google simulé) : synchronisation unitaire (une
  seule copie, relue une seule fois ; report si Drive refuse ; retrait au
  reclassement ; réservation d’une autre taille refusée ; deux synchronisations
  concurrentes sur deux révisions ; bail renouvelé avant chaque lecture), lecture
  coupée en cours de flux, suppression sans lecture Drive, présence des plans
  (copie d’une autre affaire non comptée), et pgTAP
  `google-drive-plan-copies.test.sql` (copie nommant un autre fichier, un chemin
  stocké ou une autre génération refusée ; octets acceptés sans objet
  `affaire-intake` ; plan compté seulement une fois la copie complète ; suppression et
  nettoyage refusés tant que le lien vit ; copie d’une autre affaire non comptée ;
  octets refusés pendant le retrait du lien, après le reclassement et après le
  retrait ; compte retiré : copie gardée, aucune nouvelle copie ; reclassement :
  copie périmée retirée).
- TesterArmy DRV01 (Drive désactivé, aucun jeton accepté depuis le navigateur) et
  DRV02 (liens sous RLS locale réelle, sans copie dans le dossier, conservés après
  rechargement ; copie de travail d’un plan comptée comme plan puis retirée avec le
  lien confirmé dans l’UI ; nouveau lien). Métadonnées Drive et jeton fictifs : le
  consentement Google, les appels Google et la lecture par le worker ou par la
  synchronisation des plans ne sont pas couverts par ces campagnes (DRV02 écrit la
  copie de travail comme le fait la synchronisation, sans lire Drive).

## Historique : copies Drive (qualification du 25 octobre 2026)

Avant le 28 octobre, une pièce Drive était copiée dans `affaire-intake` avec un jeton
gardé en mémoire dans le navigateur, à redemander à chaque visite. Aucune copie Drive
n’existait sur le backend partagé au 28/10/2026, donc aucune reprise de données n’est
nécessaire. La politique Storage de vérification des copies Drive en attente est
retirée par la migration du 28 octobre.

La suppression d’une pièce (copie locale ou lien) demande une confirmation et attend
la fin du traitement du lot. Pour une copie locale, elle supprime les octets de la
pièce et de ses copies de plans et vérifie leur absence. Le registre des pièces
manquantes, les plans synchronisés et le brief courant sont ensuite recalculés à partir
des pièces restantes. Les événements d’audit sont immuables : une ligne technique
marquée supprimée subsiste sans chemin de stockage.

Les opérations concurrentes utilisent une réservation avec reprise après deux
minutes et un jeton de clôture. Les copies de plans vérifient en base la génération
source.
