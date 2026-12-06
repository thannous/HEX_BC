# Accès HTTPS au développement local

Pour ouvrir l’application de développement sur sa tablette ou son téléphone,
il faut un nom HTTPS dont l’appareil reconnaît le certificat : une adresse
`http://192.168.x.x` ne fonctionne pas (cookie sécurisé, Supabase en boucle
locale).

Prérequis : Caddy dans le `PATH` ; Tailscale ouvert sur le poste et sur
l’appareil, certificats HTTPS du tailnet activés. L’origine est le nom
MagicDNS complet du poste, lu dans `tailscale status`.

```sh
npm run dev:devices -- --origin https://poste.exemple.ts.net
```

La commande démarre Supabase local, Next et un proxy Caddy en boucle locale
(ports 3000 et 3080, ou `--port` et `--proxy-port`). Dans un second terminal,
`tailscale serve 3080` sert ce proxy en HTTPS ; éviter `--bg`, qui survit à la
commande et publierait ce qui prendrait ensuite le port. Ouvrir `/login` sur
l’appareil. Supabase local reste démarré après l’arrêt.

Les clés locales sont publiques : qui joint le proxy détient toute la base
locale. Garder le frontal sur ses propres appareils, jamais publié sur Internet
(pas de Tailscale Funnel). `--quick-login` ajoute les boutons des comptes de
test : on y entre alors sans mot de passe, administrateur compris.

## Montage manuel

Avec un autre frontal, reprendre la configuration de `scripts/dev-devices.mjs`
et lancer :

```sh
MERGEONE_DEV_HOSTS=poste.exemple.ts.net \
MERGEONE_DEV_HTTPS_ORIGINS=https://poste.exemple.ts.net \
npm run dev:chatgpt -- --supabase=local --port 3000
```

`MERGEONE_DEV_QUICK_LOGIN_ORIGINS`, limitée à ces origines, ouvre les boutons.
Valider avec le compte Lecteur sur l’appareil : tableau de bord, rechargement,
pièce jointe de test.
