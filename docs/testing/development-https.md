# Accès HTTPS au développement local

L'accès depuis un autre appareil utilise un proxy HTTPS devant Next et les
routes Supabase appelées par le navigateur. Next et Supabase écoutent sur la
boucle locale. Le réseau accède au proxy avec un nom d'hôte explicite.

1. Démarrer Supabase et relever l'URL de son API dans la sortie de
   `npm run supabase:local -- start`. Garder le fichier des comptes de test
   dans son emplacement privé.
2. Donner au proxy un certificat de confiance pour le nom d'hôte choisi et
   conserver ce nom dans les en-têtes `Host` et `X-Forwarded-Host`. Le proxy
   fixe `X-Forwarded-Proto: https`. Limiter son écoute aux interfaces prévues.
3. Démarrer Next depuis la racine du dépôt. Remplacer le nom d'exemple par le
   nom réel et utiliser le même port Next dans le proxy.

```sh
MERGEONE_DEV_HOSTS=mergeone.dev.test \
MERGEONE_DEV_HTTPS_ORIGINS=https://mergeone.dev.test \
MERGEONE_ASSISTANT=1 npm run dev:chatgpt -- --supabase=local --port 3000
```

`MERGEONE_DEV_HTTPS_ORIGINS` accepte des origines HTTPS exactes séparées par
des virgules. Ce mode utilise le formulaire de connexion et un cookie sécurisé.
Le serveur continue à contacter Supabase par la boucle locale.

Transférer uniquement les routes Auth effectivement utilisées par le navigateur
(par exemple `/auth/v1/token`, `/auth/v1/user` et `/auth/v1/logout`), la Data API
`/rest/v1/*`, les fichiers `/storage/v1/*` et le WebSocket Realtime
`/realtime/v1/*` vers l'API Supabase. Retirer les cookies MergeOne avant ce
transfert. Transférer les autres requêtes à Next. PostgreSQL, Studio et les
routes d'administration Auth restent en boucle locale.

Valider avec le compte Lecteur depuis un autre appareil. Ouvrir le tableau de
bord, recharger la page et vérifier qu'une pièce jointe de test s'ouvre en HTTPS.
