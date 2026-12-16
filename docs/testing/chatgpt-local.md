# Accès IA dans MergeOne local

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

## Voix et clé personnelle

Dans **Mon profil → Accès IA**, saisir la clé OpenAI dans le champ masqué, choisir **Vérifier et enregistrer**, puis **Ma clé API OpenAI** et le modèle. Dans le [métré](metres-webmcp.md), ouvrir l’assistant et cliquer sur **Démarrer la voix**. Autoriser le micro. La voix et les réponses sont facturables. La navigation WebMCP utilise la session du membre.

La clé vient du champ du profil. Les anciennes fiches demandent une nouvelle saisie. Aucune ancienne clé du Trousseau ne sert de repli. **Retirer** supprime l’accès dans MergeOne. Pour révoquer une clé, utiliser [OpenAI](https://platform.openai.com/api-keys).

Sur Mac, le Trousseau protège uniquement la clé de chiffrement des nouvelles fiches. Pour un serveur local sans Mac, l’administrateur fournit au processus `MERGEONE_AI_PROFILE_ENCRYPTION_KEY`, un secret dédié de 32 octets aléatoires encodé en Base64 standard avec remplissage. Le provisionner via le gestionnaire de secrets du serveur, hors dépôt et journaux. Garder la même valeur pour tous les processus et redémarrages. Sans elle, les fiches chiffrées avec cette protection restent illisibles. L’édition hébergée reste exclue.

Utiliser la boucle locale ou le proxy HTTPS déclaré. Les worktrees du même dépôt sur la même pile locale gérée retrouvent le profil du membre et de son entreprise. Une installation autonome garde ses propres profils. TesterArmy et les sessions derrière proxy restent isolés. Avant de retirer un verrou périmé, arrêter les processus qui partagent le dossier et vérifier le PID. Préserver les fichiers du profil.

Les plafonds du profil sont exprimés en euros et convertis en dollars avant envoi. Un lot déjà lancé garde son budget.
