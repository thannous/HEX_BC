# MergeOne — chiffrage BTP

MergeOne (dépôt historique `HEX_BC`) accompagne une affaire, du dépôt des pièces
DPGF/plans/CCTP au devis, à sa validation et aux commandes fournisseurs.
Le code utilise Next.js App Router, React, TypeScript, Supabase et Tailwind ;
[package.json](package.json) et le lockfile fixent les versions.

## Démarrer

Utilisez la version de Node indiquée dans [`.nvmrc`](.nvmrc). La pile Supabase
native fonctionne sous macOS 14+ sur Apple silicon ou sous Linux avec
glibc 2.35+, avec un compte utilisateur ordinaire. Sous Windows, utilisez WSL
avec Ubuntu 22.04 ou une distribution compatible et un checkout Linux.

Depuis la racine du dépôt, lancez ces commandes dans l’ordre.

```sh
npm ci
npm run supabase:local -- start
npm run start:local
```

La CLI Supabase fournie par le projet lance les services sans Docker. Au
premier démarrage, elle télécharge les services, applique les migrations et
crée quatre comptes de test dans la même entreprise locale. La commande génère
aussi `.env.supabase.local` pour connecter l’application à cette base.
À chaque démarrage, `npm run supabase:local -- start` active la mesure à la main pour les entreprises locales sans réglage existant, y compris celles créées depuis le dernier démarrage.

Ouvrez [localhost:3001/login](http://localhost:3001/login). Dans **Comptes de
test locaux**, cliquez sur **Administrateur**, **Ingénieur**, **Directeur** ou
**Lecteur** pour vous connecter en un clic. Déconnectez-vous pour essayer un
autre rôle.

Chaque développeur obtient ses propres identifiants dans
`~/.supabase/mergeone-dev/active/login.json`. Le fichier reste privé et hors de
Git. Pour retrouver son chemin, utilisez `npm run supabase:local -- status`.
Le redémarrage conserve les comptes et les données de test.

Sur cette base locale, le lanceur allume ce qui ne coûte rien : le module de
métré, l’Atelier piloté par l’agent du navigateur et les outils WebMCP, ainsi
que l’assistant avec `npm run dev:chatgpt`. Au démarrage, il affiche chaque
fonction, son état et la variable qui la change. Une valeur posée dans
`.env.local` ou dans le shell l’emporte. Les fonctions qui facturent une API
(Decisions) ou demandent des clés (Google Drive) restent éteintes tant que vous
ne les réglez pas.

- Port 3001 occupé. Lancez `npm run dev -- --port 3002`, puis ouvrez
  [localhost:3002/login](http://localhost:3002/login). Il faut un checkout
  distinct pour faire tourner deux serveurs Next en même temps.
- Pour arrêter Next, faites Ctrl+C dans son terminal. Quand vous avez terminé
  vos sessions locales, `npm run supabase:local -- stop` arrête la base en
  gardant ses données.
- Pour une recette avec une base jetable, suivez le
  [guide TesterArmy](docs/testing/tester-army-local-development.md). Pour activer
  le forfait ChatGPT, suivez le [guide ChatGPT local](docs/testing/chatgpt-local.md#utilisation).

## Build de production local

Tout lancement local utilise la base Supabase locale ; seule l’application
hébergée atteint Supabase de production. Pour une tablette, plus rapide qu’un
serveur de développement :

```sh
npm run supabase:local -- start
npm run serve:local -- --port 3001
```

La commande construit l’application avec les réglages de la base locale, puis
la sert sur `127.0.0.1` avec les mêmes fonctions que `npm run dev:chatgpt` :
forfait ChatGPT, métré et lectures locales, comptes de test, version et
nouveautés en pied de page (étiquette LOCAL). Les comptes de test restent
offerts en boucle locale. `--skip-build` sert le dernier build fait par cette
commande avec les mêmes réglages : l’interface est celle du build, mais les
lectures et workers lancés à part exécutent les scripts actuels du checkout.
Derrière le proxy HTTPS de [l’accès HTTPS](docs/testing/development-https.md),
ajoutez `--origin https://<nom>[:<port>]`, et `--quick-login` pour les comptes
de test sur cette origine. Pour les autres variables, consultez
[`.env.example`](.env.example).

## Vérifier une modification

Dès le premier push, ouvrez la PR vers `main` en brouillon avec `gh pr create --draft`.
La CI rejoue `npm run verify:fast` et peut anticiper les parcours du brouillon.
Après les corrections, lancez `gh pr ready`. Les six contrôles requis vérifient les
[preuves du brouillon](docs/testing/tester-army-ci.md#qualification-en-brouillon)
ou exécutent les tests. Ils se relancent à chaque push en revue.

Lorsqu’une PR ajoute uniquement des reçus au registre des migrations, la CI vérifie leur contenu,
les fichiers SQL et leurs empreintes, puis rejoue les tests qui lisent le registre. Chaque groupe
Node peut reprendre les autres résultats d’une exécution réussie de `main` sur les mêmes entrées
et la même image de runner. Une preuve absente relance le groupe entier. Le label `army-full`
permet de demander la campagne habituelle.

Après `npm ci`, activer le hook une fois par clone avec
`git config --local core.hooksPath .githooks`. Lors de `git push`, il vérifie
les espaces fautifs et les marqueurs de conflit du patch. ESLint contrôle les
fichiers JavaScript et TypeScript des commits envoyés. Pour la première
publication d’une branche, le diff part de son ancêtre commun avec le `main`
suivi du remote de destination. Les URL de lecture et d’envoi de ce remote
doivent correspondre. GitHub Actions conserve le contrôle TypeScript complet.

| Besoin | Commande |
|---|---|
| Types / lint | `npm run typecheck` / `npm run lint` |
| Test ciblé pendant une itération | `npm test -- <fichier>` |
| Contrôle complet de la PR | `quality-gate` sur GitHub |
| Contrôle complet en local si nécessaire | `npm run verify:pr` |
| Parcours affecté sur pile locale jetable | `npm run e2e:army:local -- --grep '<pattern>'` |
| Migrations et RLS locales | `npm run db:ci:local` |
| Préparer une publication (ne déploie rien) | `npm run check:release` |

Une modification documentaire nécessite une vérification des références et du diff.
Les parcours TesterArmy se lancent sur la [pile locale jetable](docs/testing/tester-army-local-development.md).
Les commandes complètes restent dans [package.json](package.json).

## Repères

- [Documentation](docs/README.md) : règles de calcul, cycle du devis, parcours,
  sécurité et exploitation.
- [AGENTS.md](AGENTS.md) : contrat de contribution, limites d'autorisation et
  vérifications attendues.
- [API OpenAPI](openapi.json) : contrat généré depuis
  [`src/lib/openapi`](src/lib/openapi/), consultable sur `/api/docs` en développement et en preview Vercel.
  En production, cette interface nécessite `ENABLE_OPENAPI_DOCS=1`.
- [CHANGELOG.md](CHANGELOG.md) : versions gérées par Release Please.

Le push ne déploie pas l'application : [vercel.json](vercel.json) désactive les
déploiements Git. Après fusion, appliquer les migrations relues selon le guide de la base partagée. Le déploiement demande l’accord du propriétaire.
