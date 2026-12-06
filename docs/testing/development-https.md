# Accès HTTPS au développement local

Pour ouvrir l’application de développement sur sa tablette ou son téléphone,
il faut un nom HTTPS dont l’appareil reconnaît le certificat. Une adresse
`http://192.168.x.x` ne fonctionne pas : la session repose sur un cookie
sécurisé et Supabase reste en boucle locale.

Prérequis : Caddy dans le `PATH`, et un frontal HTTPS que l’appareil joint,
par exemple Tailscale Serve (l’origine est alors le nom de la machine).

```sh
npm run dev:devices -- --origin https://mergeone.dev.test
```

La commande démarre Supabase local, puis Next et un proxy Caddy en boucle
locale (ports 3000 et 3080, ou `--port` et `--proxy-port`). Le proxy ne répond
qu’à ce nom et transmet à Supabase les seules routes du navigateur, sans les
cookies MergeOne. Servir ensuite le port du proxy en HTTPS sous ce nom
(`tailscale serve --bg 3080`), puis ouvrir `/login` sur l’appareil.

Les boutons des comptes de test n’y apparaissent qu’avec `--quick-login`. Qui
joint ce proxy entre alors sans mot de passe, administrateur compris : le
réserver à ses appareils.

## Montage manuel

`scripts/dev-devices.mjs` porte la configuration de référence du proxy. Le
lanceur prend les mêmes origines par variables :

```sh
MERGEONE_DEV_HOSTS=mergeone.dev.test \
MERGEONE_DEV_HTTPS_ORIGINS=https://mergeone.dev.test \
npm run dev:chatgpt -- --supabase=local --port 3000
```

`MERGEONE_DEV_QUICK_LOGIN_ORIGINS`, limitée à ces origines, ouvre les boutons.

Valider le formulaire de connexion et le cookie sécurisé. Avec le compte
Lecteur sur un autre appareil, ouvrir le tableau de bord, recharger la page et
ouvrir une pièce jointe de test en HTTPS.
