# Forfait ChatGPT dans MergeOne local

Le fournisseur impose un retour OAuth HTTP sur `127.0.0.1` au port de Next.
Avec un serveur distant, rendre ce port accessible depuis la boucle locale du
navigateur. Un proxy HTTPS vers Next HTTP permet ce retour avec un hôte
autorisé. Le HTTPS natif de Next seul ne fournit pas ce retour HTTP.

Pour un alias DNS ou un tunnel, définir le nom d’hôte exact dans
`MERGEONE_DEV_HOSTS` avant le démarrage.

## Utilisation

1. Lancer `npm run local:dev`.
2. Ouvrir [localhost:3001/login](http://localhost:3001/login) avec un compte de
   test, puis **Mon profil**. En cas de changement de port, modifier aussi l’URL.
   Garder la même adresse pendant le parcours OAuth.
3. Dans **Accès IA › Abonnement ChatGPT**, choisir **Continue with ChatGPT** et
   consentir avec un compte éligible. **Tester la connexion** utilise le forfait
   pour une demande réelle. **Gérer ma consommation** ouvre les limites ChatGPT.

Les appels Decisions relèvent d’une facturation distincte.

## Analyse en attente du Mac autorisé

Avant toute reprise, vérifier que le Mac associé à l’analyse est réveillé, connecté et disponible. Un travail en file peut encore démarrer.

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
