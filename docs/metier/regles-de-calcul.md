# Règles de calcul

Toute modification doit préserver les résultats historiques et les montants déjà émis.

## Choisir le bon moteur

Aux frontières contractuelles, utiliser [la résolution stricte du moteur](../../src/lib/estimates/engine/capabilities.ts) pour refuser une version absente ou inconnue.
Après création de données v3, garder une application capable de les lire et de les figer lors d'un retour arrière.

## Unités de données

Une conversion d'unité d'achat ne convertit pas la devise du prix.
« Lot », « Chapitre » et « Ouvrage » peuvent nommer des profondeurs de section. Un ouvrage réutilisable a une composition propre.

## Moteur 3

Le **K FO unique** permet au chiffreur de regrouper les pertes, le transport et l'ajustement de volume dans le coût de fourniture avant marge. Les pertes des tubes restent propres aux tubes, et leur quantité majorée reste interne au chiffrage.

La pose seule n'impute ni pertes ni transport, même quand une petite fourniture de supportage est nécessaire.
Préserver par prudence les coefficients anciens dont la provenance est inconnue, y compris un coefficient neutre.
L'actualisation doit réviser uniquement les K FO automatiques du brouillon, en respectant la préférence du propriétaire de l'affaire, le transport compris dans le prix et la priorité de toute saisie manuelle.

Le **PU imposé** reproduit au centime un PU déjà vendu. Il remplace le PU calculé de la ligne chiffrée, sans toucher aux coûts saisis : le déboursé et la marge restent vrais. Les coefficients de vente de la version ne le changent pas ; la remise de version s'y applique. Le brut se répartit entre FO et MO au prorata des parts calculées, sinon en MO si la ligne a des heures, sinon en FO. L'envoi signale un PU imposé sous le PU calculé ou sous le déboursé. Une ligne qui quitte « Chiffrée », par l'éditeur, le lot ou un écrivain du métré (exclusion, classement par une mention), perd son PU imposé pour de bon : chiffrée de nouveau, elle revient au PU calculé.

Un **kit métier** est un ensemble d'articles et de quantités prédéfinies dont les composants gardent leur famille et leur calcul.
Dans la bibliothèque, une ligne d'ouvrage liée à un article suit son prix de référence courant ; sans prix de référence, elle vaut 0 € et l'ouvrage la signale. L'insertion dans un devis fige ce coût et emporte l'article. Une ligne libre garde son coût saisi.
Un article peut porter des valeurs de pose par défaut (heures par unité, rôle de main-d'œuvre, K FO, K MO) : une ligne d'ouvrage les copie quand on la lie à l'article (heures = heures par unité × quantité de la ligne, au millième d'heure) et elles y restent modifiables, sans suivre ensuite l'article. Quand le millième arrondit ces heures (0,13 h × 0,15 = 0,0195 h, gardées à 0,020 h), la ligne garde ses heures par unité (`source_metadata.hours_per_unit`, comme l'import des kits d'un classeur) : un devis au moteur 3 les reprend à l'insertion tant qu'elles redonnent les heures de la ligne, sinon il refuse la ligne comme avant. Des heures retapées effacent ces heures par unité.
« Décliner sur d'autres dimensions » crée depuis un kit modèle des kits indépendants, sans lien ni propagation (seule une étiquette de famille dans `source_metadata`) : chaque ligne y prend l'article frère de la dimension (même unité, et même radical du code d'origine, sinon de la référence, dont le suffixe est la dimension de l'article ou l'une de ses parties, sinon même matériau renseigné et même désignation hors dimension, parmi les articles actifs et validés de l'entreprise). Les dimensions se comparent au diamètre nominal : « DN50 », « DN50 · 54 » et « DN50 · 54,0x1,5 » sont la même dimension. Les dimensions proposées viennent des articles frères des lignes de la dimension du modèle dont l’article se vend dans l’unité du kit, même sans valeurs de pose. Les accessoires sont recherchés dans ces dimensions. Si aucune ligne de la dimension du modèle ne correspond à l’unité du kit, on privilégie les dimensions des frères des articles dont le libellé de dimension est exactement celui du modèle. Une case laissée sans article devient une ligne libre à 0 € comptée « sans prix de référence ». Un faux frère étant plus grave qu'une case « à choisir », le doute n'est jamais deviné : une ligne dont l'article est dans une autre dimension que le kit (réduction, robinet DN15 d'un kit DN20) garde l'article du modèle, à vérifier ; les sous-ouvrages sont repris tels quels, hors du déboursé de la grille.
À l'insertion d'un ou plusieurs ouvrages, le chiffreur choisit d'où viennent les prix des lignes liées à un article : le prix de référence par défaut, ou « Prendre les prix chez [fournisseur] quand il a un tarif valable » pour toutes ces lignes, puis ligne par ligne un autre tarif valable ou le prix de référence. Un tarif valable est « À jour » ou « À surveiller » le jour de l'insertion (`supplier_offer_validity_state`), actif, sans prix par palier de quantité, de l'article de la ligne, de l'entreprise active, dans la devise du devis et l'unité de la ligne, directement ou par la conversion de l'unité d'achat (prix par unité du devis arrondi au centime). Un tarif expiré ou à venir n'est jamais proposé et la base refuse un choix non valable sans rien insérer. La ligne garde le tarif retenu (`selected_supplier_price_id`) et, en moteur 3, son origine « fournisseur » ; les lignes libres et la main-d'œuvre gardent les valeurs de l'ouvrage.
Dans le devis, « Source du prix » d'une ligne d'ouvrage liée à un article propose le prix de référence et les tarifs valables ce jour, selon la même règle (`estimate_line_price_sources`) ; le choix réécrit le coût de la ligne et le tarif retenu (en moteur 3, son origine « fournisseur » ou « référence »), et le prix de l'ouvrage se recalcule comme après toute modification de ligne. Un PU imposé reste imposé. Le devis ne change jamais seul : un tarif expiré après son choix garde son prix sur la ligne, qui affiche « Tarif expiré depuis le … » avec « Prendre le prix de référence » ; il n'est plus proposé. Un devis émis ne change pas de source.

L'offre négociée prouve le **coût chantier** propre au devis, même après détachement de l'article du catalogue. Retaper le coût efface la source car elle ne prouve plus la valeur.
Le coût chantier et sa source doivent suivre la duplication de version et la copie de section, et la reprise de prix emporte seulement le prix.
Les projections TypeScript et SQL doivent rester cohérentes jusque dans le détail du coût et les exports du K FO.
Pour qualifier un import, comparer les colonnes du classeur avant l'application des réglages courants, afin d'isoler l'interprétation du fichier.

## Marge et TVA

Le **taux de marque** rapporte la marge au prix de vente. Le **taux de marge** la rapporte au coût.
L'autoliquidation relève du rôle explicite dans le contrat. Le client et le taux saisi ne suffisent pas à la déduire, et la règle applicative ne couvre pas toutes les situations fiscales.

## Snapshots et vérification

Fiche, impression, PDF et XLSX doivent restituer les montants figés de la version émise malgré les changements de tarifs ou de réglages, avec l'exception des feuilles de chiffrage BDC et DPGF d'une v1 qui servent à lire les coûts et entrées.
Choisir selon la modification entre la régression du moteur historique, la parité avec le calcul SQL et la restitution dans les documents de l'offre.
