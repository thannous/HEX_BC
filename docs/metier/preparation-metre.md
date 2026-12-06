# Préparation enregistrée du métré

## Activation

Après le déploiement de la page d’affaire qui montre l’état du métré, le
propriétaire fixe les dates du démarrage automatique et des avis de fin d’analyse.
Activer l’analyse par plan après ces deux dates et la mise à jour du Mac
autorisé. Mesurer la réservation de départ d’un appel avant cette bascule.
Appliquer les conditions d’autorisation du dépôt pour la migration et le
déploiement. [Consignes du dépôt](../../AGENTS.md)

## Cadrage avant le lancement

Depuis **Dossier → Confirmer le brief** ou **Métrés → Paramètres du métré**,
une page présente les plans à lire, les quantités à relever et des réglages
avancés. **Lancer le métré** confirme ce qu’elle affiche, l’enregistre et le
lance ; le serveur revérifie la préparation. Le pointage de l’échelle ouvre
le plan en plein écran. **Confirmer le brief sans lancer** n’analyse rien.

## Inconnues et états

Une réserve engage un responsable sur le périmètre. La revue des résultats
reste nécessaire : le périmètre écrit guide l’analyse sans établir que
chaque quantité en relève.

Une suggestion tirée d’un nom de fichier reste une indication à examiner sur
le plan pour établir la présence de l’ouvrage.

## Tri des pages

Le tri vise à économiser des pages tout en gardant les pages utiles. Vérifier
la sélection proposée avant de l’accepter, et compléter les pages à la main si
nécessaire. Après avoir enregistré des préparations avec le tri, maintenir des
versions compatibles de l’application et de son worker pour relire les
brouillons et leurs instantanés.

## Utiliser les plans du bureau d’études

- Dans le dossier, ouvrir le DXF ou le DWG converti et choisir une présentation. **Ajouter toutes les présentations en PDF** crée une page par onglet dans l’ordre du dessin. Une fenêtre dont la projection est incompatible est signalée à la lecture.
- Dans la préparation du métré, **Échelles de toutes les feuilles** permet de vérifier en lot les rapports métriques. Examiner les feuilles ambiguës et les dessins à plusieurs échelles avant leur utilisation.
- Dans le lecteur de métré, **Exporter le métré de la feuille (DXF)** restitue les tracés retenus et les déductions sur des calques en mètres. Utiliser le repère de la feuille calibrée pour les positionner dans GstarCAD ou AutoCAD.
- Pour un nouvel indice PDF issu de Dalux, ouvrir **Comparer les indices** ou **Comparer les versions Dalux** dans le dossier. Choisir les pages correspondantes et, si nécessaire, pointer deux repères communs. Confirmer le calage pour reporter les contributions des zones inchangées. Le bilan identifie les tracés à revoir et permet de télécharger le plan annoté ou de verser une copie au dossier.

## Exploiter les métrés

Dans **Dossier → Outils des plans**, assembler deux à quatre feuilles pour suivre un réseau au raccord, séparer un PDF mixte en pièces identifiées ou rapprocher les hachures de cloisons de la légende. La reconstitution d’un PDF vérifie l’empreinte de l’original.

Dans la revue du métré, **Exploiter les tracés** ouvre la vue 3D à partir des hauteurs renseignées, les quantitatifs de commande et les variantes de prix. Pour modifier un devis en brouillon, sélectionner le tracé et le poste destinataire, vérifier la simulation du total HT, puis confirmer l’affectation. Le rapprochement des portes avec la nomenclature et la quincaillerie est accessible depuis le comptage des symboles. Un agent installé sur le poste peut aussi relire un export ou une feuille autorisée. [Configurer l’agent du poste](agent-du-poste.md)

## Bâtiment et niveau d’un plan

Le bâtiment suggéré par le brief ou le périmètre reste une aide à la saisie.
La localisation corrigée reste une donnée descriptive du plan.

## Reprise après duplication

Examiner un brouillon supplémentaire laissé sans analyse après une
interruption ou des lancements simultanés. Le garder protège une éventuelle
édition concurrente.

## CCTP sans texte

Un CCTP numérisé, protégé, sans prescription ou lu hors délai ne bloque pas la
confirmation : le lecteur de plans n’en reçoit rien, ni son nom. Seul le
démarrage automatique le dit dans la zone Métré.

## Qualification

Un appel simulé ne qualifie pas un appel réel au forfait ou à Decisions.

## Contrôles à automatiser

- Un lien vers un jeu de plans ou une version présélectionne ce choix à l’ouverture, puis un choix manuel reste sélectionné tant qu’il est proposé.
- De la confirmation au premier appel, le mandat engage le payeur, la connexion, les réglages et le plafond affichés lors de la confirmation, sans repli vers une autre source de paiement.
- Le suivi public et le répartiteur appliquent la même règle à l’état de chaque plan.
- En cas de changement de session, la zone du métré et le centre d’activité écartent toute réponse en vol de l’ancienne session.
- Une mise à jour en arrière-plan du centre d’activité garde le focus, la sélection et la saisie en cours.
- Les adaptateurs de lecture de plans reçoivent uniquement le plan et ses références admises, en excluant la DPGF et ses extraits.
- Les voies manuelle et automatique appliquent les mêmes limites aux plans et aux pièces, la première bloquant sur une référence illisible et la seconde la signalant puis l’écartant.
- Un échec ou une reprise après duplication préserve les brouillons, les analyses et les éditions concurrentes.
