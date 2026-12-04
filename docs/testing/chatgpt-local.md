# Forfait ChatGPT dans MergeOne local

Le fournisseur impose un retour OAuth HTTP sur `127.0.0.1` au port de Next.
Avec un serveur distant, rendre ce port accessible depuis la boucle locale du
navigateur. Un proxy HTTPS vers Next HTTP permet ce retour avec un hôte
autorisé. Le HTTPS natif de Next seul ne fournit pas ce retour HTTP.

Pour un alias DNS ou un tunnel, définir le nom d’hôte exact dans
`MERGEONE_DEV_HOSTS` avant le démarrage.

## Utilisation

1. Démarrer Supabase comme indiqué dans le [démarrage local](../../README.md#démarrer),
   puis lancer `npm run dev:chatgpt -- --supabase=local --port 3001`.
2. Ouvrir [localhost:3001/login](http://localhost:3001/login) avec un compte de
   test, puis **Mon profil**. En cas de changement de port, modifier aussi l’URL.
   Garder la même adresse pendant le parcours OAuth.
3. Dans **Accès IA › Abonnement ChatGPT**, choisir **Continue with ChatGPT** et
   consentir avec un compte éligible. **Tester la connexion** utilise le forfait
   pour une demande réelle. **Gérer ma consommation** ouvre les limites ChatGPT.

Un effort supérieur peut augmenter la durée et la consommation. Garder le
serveur ouvert pendant le métré. L’accès et la facturation
[Decisions](decisions.md) sont indépendants du forfait.

## Analyse en attente du Mac autorisé

Une analyse en file sur le forfait attend son Mac : ce n'est pas un résultat inconnu. La reprise hébergée ne
la clôt qu'une fois les avis de fin activés, et dans deux cas.

- **Délai de prise en charge** (`pickup_grace`, 15 min par défaut, 10 min au moins) : le Mac est actif depuis
  ce délai, n'a rien sous bail, n'a rien pris, renouvelé ni terminé pendant ce délai, les limites d'admission
  du tenant lui permettraient de la prendre, et l'analyse attend depuis ce délai (`TAKEOFF_WORKER_NOT_STARTED`).
- **Plafond d'attente** (`wait_ceiling`, 24 h par défaut, 1 h au moins) : seule issue pour un Mac en veille,
  jamais manifesté (`TAKEOFF_WORKER_HOST_SILENT`), occupé ou retenu par ces limites
  (`TAKEOFF_WORKER_QUEUE_EXPIRED`).

Les deux durées se règlent dans la ligne d'activation. Une analyse ainsi close ne peut plus être prise en
charge ni relancée.

## Stockage et frontières

Après un arrêt brutal, arrêter les processus MergeOne de ce checkout et
vérifier le PID dans `.lock/pid` avant de retirer uniquement le verrou périmé.
Conserver les fichiers JSON de connexion. Si la révocation distante échoue
lors d’une déconnexion, retirer aussi l’application dans les paramètres ChatGPT.

## Clé API OpenAI

Saisir la clé depuis la boucle locale du Mac. L’adresse affichée par le
navigateur et l’en-tête `Host` reçu par le serveur peuvent diverger derrière
un proxy ou une redirection de port. L’interface de saisie garde la clé hors
du réseau quand le navigateur accède directement à la boucle locale.

**Tester le modèle** effectue un appel facturable sans document client.
**Retirer** désactive l’accès local. Révoquer la clé chez OpenAI depuis le
compte du fournisseur.

Un essai réel du propriétaire couvre l’écriture et la relecture dans le
Trousseau macOS. Pour le faire, enregistrer la clé dans **Mon profil**, tester
le modèle, puis choisir **Clé API OpenAI** et le plan fictif
`army-chatgpt-plan` dans le [labo métré](takeoff-lab.md#clé-api-openai).
Comparer le résultat à la vérité terrain du plan et relever le modèle et le coût.

Garder tous les accès à la clé brute dans la saisie loopback et l’adaptateur
secret. Éviter les actions serveur pour la clé brute, dont les arguments sont
affichés dans le terminal en développement.

## Vérification

Les transports simulés prouvent le câblage. Qualifier séparément le
consentement OAuth, l’inférence réelle avec le forfait et le comportement de
`security` sur un Trousseau réel. Garder le pouls local indépendant de la
reprise pour qu’une analyse longue n’interrompe pas le signal de présence.

Pour un essai d’inférence explicitement autorisé, préparer
`.private/chatgpt-local-live-probe.json` dans un checkout de QA isolé avec
`accessToken`, `model`, `expiresAt` et `reasoningEffort`. Conserver les
jetons de rafraîchissement et d’identité hors de ce fichier. Utiliser un
backend loopback et le plan fictif. Retirer le fichier privé après le run.
