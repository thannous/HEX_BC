# Redirection des e-mails sortants

Un lien de portail reçu dans la boîte de test reste actif. Une acceptation par
ce lien vaut acceptation du devis. Vérifier séparément les e-mails de Supabase
Auth dans la console du projet hébergé. Un lien `mailto:` ouvre la messagerie.

## Avis de métré terminé et d’ouvrages à valider

Ces deux e-mails sont coupés par défaut, sans alerte. Les notifications de
l’application et les autres e-mails ne dépendent pas de ce réglage.

Pour les rallumer, vérifier `EMAIL_FROM`, `RESEND_API_KEY`,
`MERGEONE_TAKEOFF_EMAIL_ORIGIN` et le mode d’envoi, définir
`MERGEONE_NOTICE_EMAILS=1`, puis redéployer. Pour les couper de nouveau, retirer
ce réglage et redéployer.

Au retour, un avis en attente depuis plus de trois jours ne part pas. L’e-mail
des ouvrages donne le nombre à valider ce jour-là ; des ouvrages pour lesquels un
e-mail avait déjà été préparé avant la coupure n’en déclenchent pas un nouveau à
eux seuls.

## Avant un déploiement

Définir `EMAIL_REDIRECT_TO` pour le mode de redirection et vérifier le mode
sans exposer l’adresse. Avant de modifier le mode ou la boîte, vérifier les
envois en attente de reprise. Après une réponse incertaine, rapprocher l’état
et l’enveloppe de la tentative précédente avant tout nouvel envoi.

## Passer à l'envoi réel

Après accord du propriétaire, définir `EMAIL_DELIVERY_MODE=live`. Pour
adresser à son destinataire un message déjà redirigé, lancer un nouvel envoi
du devis, ou remettre le bon de commande en brouillon
puis le renvoyer.
