# Accès HTTPS au développement local

Pour accéder depuis un autre appareil, garder Next et Supabase en boucle locale
et exposer un proxy HTTPS sur les seules interfaces prévues.

1. Démarrer Supabase avec `npm run supabase:local -- start`. Relever son URL
   d’API et garder le fichier des comptes de test dans son emplacement privé.
2. Donner au proxy un certificat de confiance pour le nom d’hôte choisi.
   Conserver ce nom dans `Host` et `X-Forwarded-Host`. Fixer
   `X-Forwarded-Proto: https`.
3. Démarrer Next depuis la racine du dépôt avec le même port que dans le proxy.
   Remplacer le nom d’exemple par le nom réel.

```sh
MERGEONE_DEV_HOSTS=mergeone.dev.test \
MERGEONE_DEV_HTTPS_ORIGINS=https://mergeone.dev.test \
MERGEONE_ASSISTANT=1 npm run dev:chatgpt -- --supabase=local --port 3000
```

Transférer uniquement les routes Auth utilisées par le navigateur (par exemple
`/auth/v1/token`, `/auth/v1/user` et `/auth/v1/logout`), la Data API
`/rest/v1/*`, les fichiers `/storage/v1/*` et le WebSocket Realtime
`/realtime/v1/*` vers l’API Supabase. Retirer les cookies MergeOne avant ce
transfert. Transférer les autres requêtes à Next. PostgreSQL, Studio et les
routes d’administration Auth restent en boucle locale.

Les boutons des comptes de test n’y apparaissent qu’avec
`MERGEONE_DEV_QUICK_LOGIN_ORIGINS=https://mergeone.dev.test`, origine aussi
listée dans `MERGEONE_DEV_HTTPS_ORIGINS`. Qui joint ce proxy entre alors
sans mot de passe, administrateur compris : la réserver à ses appareils.

Valider le formulaire de connexion et le cookie sécurisé pour l’origine
autorisée. Avec le compte Lecteur sur un autre appareil, ouvrir le tableau de
bord, recharger la page et ouvrir une pièce jointe de test en HTTPS.
