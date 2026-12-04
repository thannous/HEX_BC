# TI-652 — dossier documentaire et liens Google Drive

Google peut incrémenter le numéro de version lors d’un changement de
métadonnées. La relance de l’analyse reste manuelle.

Le retrait d’un compte doit tenir compte des autres connexions MergeOne du
même compte Google : Google révoque tous ses jetons pour le client OAuth.

Pour un plan lié depuis Drive, la seule copie conservée sert de copie de
travail au métré. Voir aussi la [recette du compte unique](google-drive-single-account.md).

Une synchronisation retardée doit préserver une réservation existante et
laisser le référencement vérifié distinct de la copie de travail.

Seul Picker doit recevoir un jeton d’accès Google ; le jeton de rafraîchissement
reste côté serveur.

## Configuration Google Cloud

Créer un client OAuth Web par environnement afin qu’un retrait local ne coupe
pas aussi la connexion de production. Déclarer
`<origine>/api/google-drive/oauth/callback` comme URI de redirection autorisée.
Déclarer la portée `drive.readonly` sur l’écran de consentement. Sa lecture de
tout le Drive exige une validation avant activation sur un environnement réel.

Pour le pilote sur pile possédée, activer Drive API et Google Picker API sur le
projet de recette, puis déclarer la portée `drive.file` pour les comptes de
test. Déclarer l’origine de test dans le client OAuth. Si la clé Picker est
restreinte par site, prévoir l’origine de test et `https://docs.google.com/*`.
Restreindre la clé à Google Picker API.

## Recette réelle

1. Refuser le premier consentement et vérifier l’absence de compte.
2. Accepter avec le compte de test et vérifier la portée renvoyée par Google.
3. Lier trois fichiers fictifs dont un plan PDF et un DPGF. Recharger et
   vérifier le classement.
4. Retirer le compte et vérifier que Google refuse le jeton. Garder les
   valeurs des jetons hors du reçu.

Les parcours simulés ne qualifient pas le consentement, les appels Google ni
la lecture réelle des fichiers pendant la synchronisation.
