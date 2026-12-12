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

## Revue du chiffrage

Dans un **brouillon au moteur 3**, ouvrez **Plus d’actions → Revue du chiffrage** après la sauvegarde. Ce menu est proposé au propriétaire de l’affaire ou à un administrateur quand l’assistant local ou WebMCP est déjà actif. Les calculs de la fenêtre ne déclenchent aucun appel au modèle. Dans une conversation, l’assistant peut utiliser le même outil de lecture, `analyser_brouillon`, et confronter les résultats aux pièces du dossier.

### 1 · Fiabiliser le chiffrage

- **Prix des ensembles** regroupe les composants d’un kit, signale les écarts entre kits de même nom et les postes aussi facturés séparément. Relisez le détail des offres pour vérifier les inclusions.
- **Temps de pose** compare les cadences du même article dans la même unité pour la même prestation. Après un premier contrôle, sélectionnez au besoin une version envoyée ou acceptée de la même affaire. Sur une ligne sans ventilation atelier et chantier, simulez une autre cadence.
- **Risques prioritaires** commence par les pertes calculables sur les ventes nettes de remise, puis liste les montants à vérifier. Une ligne peut figurer dans les deux groupes.
- **Offre client** compare au brouillon jusqu’à quatre PDF ou classeurs XLSX de 20 Mio chacun. Le texte du PDF et les cellules restent dans l’onglet. Contrôlez les pages scannées et la mise en page sur les originaux. La vérification des montants par ligne utilise les colonnes du DPGF client MergeOne.

### 2 · Dossier et achats

- **Contradictions du DCE** rapproche les exigences actives, les lignes du devis et les précisions. Demandez ensuite à l’assistant de citer les passages du CCTP et les plans qui confirment ou infirment chaque écart.
- **Paniers fournisseurs** compare le coût, le regroupement et un compromis qui pénalise chaque fournisseur de 1 % pour le classement. Les montants affichés excluent cette pénalité. Filtrez la rubrique pour rester à 200 lignes au plus. Précisez le port, le franco après remise, la remise et les indisponibilités, puis recalculez. Les frais inconnus rendent le résultat indicatif.
- **Effets d’une décision** rapproche une décision des postes, exigences et clauses. Sélectionnez une ligne et une quantité pour calculer son effet à prix constant. Retenez un constat pour proposer le texte de la décision dans les précisions. Relisez-le avant de l’ajouter puis d’enregistrer.

### 3 · Métré et réseaux

- **Parcours des réseaux** rassemble les observations par poste et présente les tronçons du registre des verticales. Vérifiez les jonctions sur les coupes, notamment quand plusieurs vues représentent le même ouvrage.
- **Étages et zones similaires** confronte les relevés des feuilles à une feuille témoin. Une mesure inconnue, une unité différente ou un poste absent demande un arbitrage.
- **Sous-détail des tracés** utilise les longueurs étalonnées. Renseignez la longueur des barres, l’entraxe maximal et la cadence. Vérifiez chaque raccord proposé et les supports aux extrémités. Les mesures manuelles restent réservées au chiffreur.

La sélection est temporaire. Copiez-la avant de changer de contrôle. Les propositions ne modifient directement ni le devis ni le métré. Si les données changent pendant la pagination, relancez le contrôle.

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
