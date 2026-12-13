# MergeOne — chiffrage BTP

MergeOne relie les plans et les pièces de l’affaire au métré, au devis et aux commandes fournisseurs.

## Démarrer

Utilisez [la version de Node du projet](.nvmrc) et un compte ordinaire sur macOS 14+ Apple silicon ou Linux avec glibc 2.35+. Sous Windows, utilisez un checkout Linux dans WSL.

```sh
npm ci
npm run local:dev
```

Ouvrez [la connexion locale](http://localhost:3001/login) et choisissez un rôle dans **Comptes de test locaux**.
Le chemin des identifiants privés est donné par `npm run supabase:local -- status`.
La base persiste entre les sessions. Après avoir arrêté Next, `npm run supabase:local -- stop` arrête la base.

Pour le build de production sur cette même base locale, lancez `npm run local:production`.
Les deux commandes acceptent un autre port avec `-- --port 3002`.
Sur tablette, utilisez [l’accès HTTPS](docs/testing/development-https.md).
Pour l’assistant, suivez [la connexion au forfait ChatGPT](docs/testing/chatgpt-local.md#utilisation).

## Contribuer

Activez les contrôles avant envoi avec `git config --local core.hooksPath .githooks`.
Après un commit qui modifie l’affichage initial, `npm run e2e:army:affected` lance les parcours concernés.
Les [commandes](package.json), le [cadre de contribution](AGENTS.md) et les [procédures d’exploitation](docs/README.md) sont dans le dépôt.

[iOS et Android](mobile/README.md) · [Contrat OpenAPI](openapi.json) · [Historique des versions](CHANGELOG.md)
