# Parcours et repères du code

MergeOne organise le chiffrage d'une affaire, de ses pièces d'entrée à l'offre
client et à la préparation des achats.

## Affaire, pièces et import

Le registre conserve les décisions humaines et les pièces, questions ou hypothèses à résoudre avant émission.
À l'import DPGF, ne pas assimiler les heures de ligne à des heures par unité.
Seule la colonne « PU de vente imposé HT » fixe un PU de vente ; « Prix unitaire de vente » reste un contrôle.
Une fiche client se réutilise d'une affaire à l'autre. Tant qu'une affaire y est liée, son client porte le nom de la fiche, et renommer la fiche renomme toutes ses affaires. Délier l'affaire garde ce nom en texte libre.

## Chiffrage et bibliothèque

L'auteur des anciens brouillons anonymes ne peut pas être établi, ce qui exclut leur restauration automatique.
La génération ponctuelle d'ouvrages est un parcours distinct de la génération d'un devis complet V0.
Les modules d'opération doivent garder leurs plans purs et éviter de réimporter la façade.
Une lecture d'une visite précédente ou un reçu incohérent ne doit ni confirmer ni rejouer une écriture du devis.
Un lot vide doit vérifier accès, verrou et révision avant de résoudre le moteur.

## Sources techniques et métré

Le chiffreur choisit la référence CCTP qui fait foi.
Le prix seul ne prouve pas qu'une exigence est couverte. La décision humaine s'appuie sur les citations vérifiées et se revoit si ses dépendances techniques changent. La couverture qualifie l'exigence examinée.
Les lectures paginées et les reçus de métré doivent préserver le périmètre et la preuve sans répéter d'effet.
En cas de reçu incohérent après mutation, relire les données avant toute nouvelle intervention.
Un poste ajouté à la main ne se supprime pas s'il a une autre source (gabarit, DPGF, dossier, lecture), une quantité retenue ou sa propre part envoyée au devis. Ses tracés et repères partent avec lui, sauf sur un plan déjà envoyé. Le journal garde l'auteur, la date et les nombres, et plus aucun geste ne vise ce poste.

## Catalogue et achats

Relire le reçu d'un transfert après une issue réseau incertaine avant de le retenter.
Le transfert doit empêcher une seconde commande des mêmes lignes après annulation ou suppression de la commande cible.
Une conversion d'achat repose sur le conditionnement explicitement proposé par le fournisseur.

## Sorties et vocabulaire

Interrompre les effets, compensations comprises, après un reçu d'envoi indécidable et conserver le contenu et la clé pour la reprise manuelle.
Une réponse tardive d'une autre ouverture ne doit pas fermer le dialogue courant.

| Terme | Sens dans le produit |
| --- | --- |
| Affaire | Dossier regroupant pièces, registre et versions de devis. |
| DPGF | Décomposition du prix global et forfaitaire, importée puis chiffrée. |
| CCTP | Cahier des clauses techniques particulières servant de référence technique. |
| FO / MO | Fournitures / main-d'œuvre. |
| Déboursé | Coût direct calculé avant coefficients de vente ; voir les règles du moteur. |
| Snapshot / sceau | Données de calcul figées / empreinte d'intégrité de l'offre. |
| Variante | Alternative de chiffrage ; ne vaut pas avenant contractuel. |
| Fiche client | Client réutilisable de l'entreprise, avec ses interlocuteurs ; une affaire liée en prend le nom. |
