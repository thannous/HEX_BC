# Compte Drive personnel dans MergeOne

Google révoque ensemble les jetons d’un compte pour l’application. Garder
l’accès tant qu’une autre connexion MergeOne utilise ce compte. Après une
suppression hors de l’application, révoquer à la main uniquement si aucune
autre connexion ne l’utilise. Vérifier cette condition également en cas de
reconnexion simultanée.

Une opération déjà envoyée peut aboutir malgré la désactivation. Le dernier
contrôle de droits et l’appel à Google ne forment pas une transaction atomique.
Les écritures proposées se limitent au commentaire et au renommage explicites.

Pour une installation avec des doublons, faire choisir au membre le compte à
conserver avant la migration. Arrêter les anciens serveurs avant l’ouverture
du nouveau parcours.

Pour activer l’intégration, appliquer la migration, configurer OAuth en lecture
Drive, activer Google Picker sur le même projet et renseigner
`MERGEONE_GOOGLE_PICKER_API_KEY` et `MERGEONE_GOOGLE_CLOUD_PROJECT_NUMBER`.
Limiter la clé Picker aux origines prévues et à l’API utilisée. Qualifier le
consentement réel séparément des réponses Google simulées.
