# Régression SQL du contrat d’offre

Exécuter le [probe](../../scripts/tester-army/check-offer-contract-sql.py) sous
postgres sur une pile native locale isolée et qualifiée, avec autorisation
d’appliquer le candidat localement. Réserver la pile à cette exécution.

Les montants et copies synthétiques ne qualifient ni la justesse financière du
moteur 1 ni le gel du moteur 2. Pour qualifier une offre historique, choisir
avant migration un vrai PDF avec ses CGV et son sceau, puis préserver sa
preuve indépendante.

Les réservations, décisions et fins d’envoi concurrentes doivent préserver
l’idempotence, le verrouillage et la preuve fournisseur.

Les enveloppes historiques request1 doivent se rejouer sans déduire une
identité ou un document à partir des données vivantes.

Vérifier sur la copie réelle, par HTTP, le parser, le portail, l’export et
l’absence de repli historique après suppression, reliaison ou changement de
marqueurs du document.

Le rapport public doit exclure les preuves brutes, les capacités et les
données d’utilisateur.
