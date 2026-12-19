# MergeOne sur iOS et Android

SwiftUI et [WebKit](https://developer.apple.com/documentation/webkit/wkwebview) sur iPhone et iPad, Java et [WebView](https://developer.android.com/develop/ui/views/layout/webapps/webview) sur Android. Les affaires, plans, devis et achats utilisent la session et les droits du site. Ils nécessitent une connexion. Le sélecteur système permet de joindre des pièces.

## Sur le chantier

**Relevé** fonctionne même si le serveur est indisponible. Ajoutez les longueurs en mètres. `4`, `2,35` et `2.65` donnent `9,00 m`. Le calcul se fait en millimètres entiers. Vérifiez les tronçons et l’unité avant de coller le nombre copié. Le relevé affiche d’où il part : libre, ou l’affaire, le poste et la zone de la page ouverte. Il reste en mémoire jusqu’à l’arrêt du processus et l’écran le dit dès l’ouverture. Seul un ajout compte : fermer avec une saisie en attente demande de l’ajouter, de continuer ou de l’abandonner. Ouvert depuis une autre affaire ou un autre poste, il demande de reprendre ou de recommencer. À la déconnexion, les longueurs restent et les noms d’affaire sont oubliés. Aucun devis n’est modifié.

## Installation locale

Utilisez une [pile locale](../README.md#démarrer) avec des données fictives. **MergeOne Local** (`fr.mergeone.mobile.local`) ouvre [le tableau de bord](http://localhost:3001/dashboard). Les identifiants se saisissent dans le site. Gardez les accès et certificats hors du dépôt.

Sur iOS 17 ou ultérieur, ouvrez [le projet](ios/MergeOne.xcodeproj) dans Xcode, sélectionnez **MergeOne** puis un simulateur. Pour compiler depuis la racine du dépôt, utilisez cette commande.

```sh
xcodebuild -project mobile/ios/MergeOne.xcodeproj -scheme MergeOne \
  -configuration Debug -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath .build/ios build
```

Sur Android 10 ou ultérieur, ouvrez [le projet](android) dans Android Studio avec Java 17 et le SDK 37. Le lanceur vérifie l’[empreinte Gradle](https://gradle.org/release-checksums/).

```sh
mobile/android/gradlew -p mobile/android :app:assembleDebug :app:lint
```

Installez `mobile/android/app/build/outputs/apk/debug/app-debug.apk` sur l’émulateur.
Reliez son localhost à la pile dédiée. Dans Simlock, utilisez `run_on_device` avec `adb` et `["reverse","tcp:3001","tcp:3001"]`. Répétez pour le port HTTP de l’API Supabase indiqué par la pile. Ne relayez pas le port SQL. Touchez ensuite **Réessayer**.

## Vérification et diffusion

`sh mobile/checks/run.sh` compare les deux implémentations aux mêmes [longueurs](checks/lengths.tsv), [adresses](checks/navigation.tsv) et [contextes](checks/contexts.tsv). Passez `ios` ou `android` pour cibler un seul compilateur. Sur appareil, contrôlez connexion, plan, retour du sélecteur, clavier, rotation, interruption et reprise hors réseau.

Release (`fr.mergeone.mobile`) cible l’[origine de production](../e2e-production-qa.config.ts). Confirmez domaine et identifiants avant signature. Les essais physiques et la publication restent à faire. Cette version ne gère ni export de fichiers, ni LiDAR, ni synchronisation hors ligne des affaires.
