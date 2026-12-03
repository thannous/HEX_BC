# Quantités de référence et métré

Décisions métier validées par le propriétaire le 8 novembre 2026 pour
[TI-680](https://linear.app/ti-max/issue/TI-680/metre-l3-surface-imprimee-ou-mesuree-selon-la-base-de-la-ligne-de-prix).
Ce document décrit le contrat métier de l'implémentation TI-680. Les résultats de
qualification et l'état de livraison sont à vérifier séparément ; ce contrat
ne constitue pas une preuve de déploiement.

## Quantité chiffrée et provenance

Pour deux quantités comparables, retenir la valeur supérieure pour protéger le
chiffreur, quelle que soit sa source. Conserver séparément :

- la quantité de référence, notamment celle de la DPGF fournie ;
- la quantité trouvée sur les plans, indépendante de la quantité chiffrée ;
- la quantité retenue pour chiffrer ;
- l'écart et son état de vérification.

Une quantité corrigée ou retenue pour chiffrer ne remplace jamais la mesure
originelle dans le contrôle. L'écart doit rester visible après application au
devis, y compris lorsque la référence est la plus élevée.

| Référence DPGF | Métré | Quantité à chiffrer | Écart à conserver | Vérification quantitative |
| --- | --- | --- | --- | --- |
| 3 000 m | 3 020 m | 3 020 m | 20 m, soit 0,667 % | Non exigée par ce seuil |
| 3 000 m | 2 980 m | 3 000 m | 20 m, soit 0,667 % | Non exigée par ce seuil |
| 3 000 m | 3 060 m | 3 060 m proposée | 60 m, soit 2 % | Exigée avant de retenir la proposition |

Les autres contrôles restent applicables : un faible écart n'autorise pas une
mesure dont l'échelle, la base ou le rattachement ne sont pas fiables.

## Échelle du contrôle et cumul

Le seuil de vérification est **strictement supérieur à 1 %**. Il s'applique aux
écarts cumulés sur la même ligne de devis, à unité, matériau et diamètre
identiques pour les réseaux. Le total de l'affaire ou d'un autre réseau ne peut
pas diluer un écart de cette ligne.

Lorsque plusieurs paires de quantités de référence et mesurées sont connues pour
la ligne, additionner leurs écarts absolus, sans compensation entre écarts
positifs et négatifs. Rapporter ce cumul à la quantité totale de référence de la
ligne, avant tout arrondi d'affichage. Lorsque seule une référence DPGF totale
existe, comparer ce total au métré total ; ne pas inventer une ventilation de la
référence par tronçon.

- Un écart de 3 cm sur un tronçon de 20 cm représente seulement 0,001 % d'une
  ligne de 3 000 m : il ne déclenche pas à lui seul de vérification.
- Deux mille écarts de 3 cm sur cette même ligne représentent 60 m, soit 2 % :
  une vérification est exigée.
- Deux références de 50 m et deux mesures de 51 m et 49 m donnent des totaux
  identiques, mais un écart cumulé de 2 m sur 100 m : une vérification est exigée.

La proposition antérieure `max(2 %, 0,1 m²)` est remplacée par ce contrat dans la
règle `area_printed`, aujourd’hui en version 4 (TI-705). Le contrôle distinct du
chevauchement géométrique des pièces conserve son propre contrat.

## Bases des surfaces

- Pour les ouvrages au sol, notamment chape et revêtement, la base par défaut
  est le **sol net à exécuter**, sauf indication explicite de la ligne.
- La **SHAB** s'utilise seulement lorsque la ligne de prix la demande
  explicitement.
- Pour le **plancher chauffant**, saisir la **surface réellement équipée**
  avec une justification qui indique son origine, par exemple un calepinage
  ou une étude. Une même pièce peut avoir deux superficies différentes pour
  son revêtement et son chauffage.

La base par défaut de la prestation ne prouve pas celle de l'étiquette du plan.
Dans la revue ciblée, une seule question par feuille indique combien de lignes
attendent la base des surfaces imprimées. Déclarer **sol net**, **SHAB**,
**surface équipée** ou **autre base**, puis indiquer le type et le repère de la
source (légende, cartouche, tableau des surfaces ou autre document). La base
explicitement lue sur une étiquette reste prioritaire. Si la feuille ou la base
reste indéterminée, la surface attend une relecture.

La comparaison en m² exige la même base, le même périmètre, le bon indice et
une échelle utilisable pour la surface. Une seconde cote contradictoire
suspend la comparaison dans son périmètre. Le contour du lecteur vectoriel
mesure le sol net. La SHAB et la surface équipée nécessitent leur propre source
de mesure. Pour les paires
comparables, la quantité retenue est la plus élevée des deux et la mesure
d’origine reste conservée. Le cumul des écarts absolus déclenche une revue
quand il dépasse 1 % de la référence de la ligne de prix.

Sans seconde quantité comparable, produire le métré et sa provenance : la règle
du maximum et le seuil d'écart ne peuvent pas être appliqués artificiellement.

## Application et contrôles

Les preuves de qualification doivent
couvrir la quantité effectivement appliquée au devis, sa persistance, la
conservation de la référence et de la mesure, les deux sens du maximum, le cumul
sans compensation, le seuil de 1 % et le refus des comparaisons de bases ou de
lignes différentes. La simple suggestion de la valeur supérieure dans la revue
ne suffit pas si l'application SQL utilise encore une autre quantité.

L’acceptation d’un écart exige un motif codé, la base de la surface écrite et
une note (TI-686, D9). La revue reprend la base connue depuis l’étiquette ou la
déclaration. Le motif « contour mesuré retenu » indique que la surface écrite
couvre un autre périmètre et permet de garder le contour (D21). Une déclaration
modifiée rouvre les acceptations dont le contexte a changé. Voir
[Aire du polygone cohérente avec la surface imprimée](regles-metre.md#aire-du-polygone-cohérente-avec-la-surface-imprimée).
Voir les [règles actuelles du métré](regles-metre.md) et la
[lecture vectorielle](lecture-vectorielle.md) pour le comportement du code
existant. Une migration locale validée ne prouve pas son application sur la base
partagée, ni le déploiement de l'application.
