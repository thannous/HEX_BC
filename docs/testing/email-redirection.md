# Redirection des e-mails sortants

Pendant un essai, empêcher les e-mails d’atteindre les destinataires saisis.
Faire passer les envois applicatifs par la résolution du mode et de l’enveloppe.
Garder l’adresse de test dans `.env.local` ou les variables de l’hébergeur.

Un lien de portail reçu dans la boîte de test reste actif. Une acceptation par
ce lien vaut acceptation du devis. Vérifier séparément les e-mails de Supabase
Auth dans la console du projet hébergé. Un lien `mailto:` ouvre la messagerie.

## Avant un déploiement

Définir `EMAIL_REDIRECT_TO` pour le mode de redirection et vérifier le mode
sans exposer l’adresse. Avant de modifier le mode ou la boîte, vérifier les
envois en attente de reprise. Après une réponse incertaine, rapprocher l’état
et l’enveloppe de la tentative précédente avant tout nouvel envoi.

## Passer à l'envoi réel

Après accord du propriétaire, définir `EMAIL_DELIVERY_MODE=live`. Pour
adresser à son destinataire un message déjà redirigé, lancer un nouvel envoi
du devis, ou remettre [le bon de commande](purchase-order-send.md) en brouillon
puis le renvoyer.
