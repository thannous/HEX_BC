# Lecture vectorielle des plans (métré L3)

La lecture vectorielle mesure les réseaux et les surfaces de pièces à partir des
tracés et du texte du PDF, sans modèle. Elle est déterministe : la même page donne
toujours les mêmes groupes, la même échelle et les mêmes longueurs.

Le code est dans [`src/lib/takeoff/vectors/`](../../src/lib/takeoff/vectors/).
Le banc la mesure avec `npm run takeoff:bench -- --pipeline vector`
([`vector-run.ts`](../../src/lib/takeoff/bench/vector-run.ts)). Seule l'étape
Decisions, facultative, appelle un modèle (voir le classement).

Les seuils ci-dessous sont des valeurs de départ. Max peut les changer : chacun
est une constante nommée et versionnée dans le code.

## Étapes

1. **Extraction** ([`extraction.ts`](../../src/lib/takeoff/vectors/extraction.ts)).
   - pdfjs lit la page dans un processus séparé. Ce processus est tué après 15 s :
     la page échoue alors explicitement et rien n'est mesuré.
   - On garde :
     - les tracés peints en trait, avec leur couleur, leur épaisseur, leur tiret et
       leur calque ;
     - les textes, avec leur position.
   - Les surfaces seulement remplies et les tracés de détourage ne sont pas mesurés.
     Un trait fermé tracé sur son propre remplissage est marqué comme tel (TI-751) :
     la même peinture le remplit et le trace, ou un remplissage seul imprimé avant lui
     (ni masqué, ni à opacité nulle ; un motif compte) a la même emprise, à 0,05 pt
     près. Un remplissage que son détourage cache, même en partie, n'est pas une
     preuve : seul compte celui que le détourage montre en entier. Les 20 000
     derniers remplissages seuls sont retenus. Un trait coupé en morceaux ouverts
     par un détourage n'est ni fermé ni marqué. Limites : un remplissage blanc qui
     masque, ou une autre forme de même emprise, compte comme le remplissage du
     trait ; une peinture qui remplit et trace compte comme remplie même quand sa
     règle de remplissage annule le remplissage de ses contours (le même rectangle
     deux fois en pair-impair).
   - Seule la page visible (sa CropBox) est lue. Ce que le dessin porte au-delà n'est pas
     imprimé : un trait qui passe le bord est coupé au bord, un trait ou un texte tout
     entier au-delà (un cartouche rogné) n'est pas lu.
   - Une erreur de contenu (opérateur invalide, objet manquant) ou une coordonnée hors
     plage d'un trait imprimé, même au-delà du bord, fait échouer la page : pdfjs ne
     rend jamais une page lue en partie.
   - Un détourage (W n, ou le cadre BBox d'une forme) coupe les tracés qui le suivent :
     seul ce qu'il montre est mesuré. Un détourage rectangulaire est exact ; une autre
     forme est prise par son rectangle englobant.
   - La part raster d'une page est l'union des images qui la couvrent, dans leur
     détourage : deux images superposées ne comptent qu'une fois. Une image sur un
     calque masqué par la configuration par défaut (OFF), par exemple un ancien scan
     gardé sous le plan, n'est pas imprimée : elle ne compte pas.
   - Un trait entièrement transparent (opacité de trait `/CA 0` d'un ExtGState) n'est
     pas imprimé : il n'est pas lu, mais son tracé détoure encore ce qui le suit (`W S`).
     Un trait à demi transparent reste lu. Une image peinte à opacité nulle (`/ca 0`)
     ne compte pas dans la part raster.
   - Un groupe de transparence (forme `/Group /S /Transparency`) est lu comme pdfjs
     l'imprime : son cadre BBox le détoure ; peint à opacité 1 sans isolement, il garde
     l'opacité en cours ; sinon son contenu repart à l'opacité 1 et le groupe est peint
     à l'opacité de remplissage extérieure (rien n'est imprimé à `/ca 0`). La forme d'un
     masque de transparence (`/SMask`) n'est jamais imprimée : elle n'est pas lue.
2. **Groupes** ([`page-model.ts`](../../src/lib/takeoff/vectors/page-model.ts)).
   - Un groupe est un calque quand la page en a, sinon une couleur avec son
     épaisseur et son tiret.
   - Couleur quasi blanche : luminosité ≥ 0,75 et saturation < 0,25, ou luminosité
     ≥ 0,93.
   - Couleur grise : saturation < 0,1.
   - Un groupe quasi blanc ou gris n'est jamais classé réseau par mot-clé.
   - Un trait quasi blanc n'est jamais mesuré, même dans un calque réseau.
   - Un calque masqué par la configuration par défaut du PDF (OFF) n'est pas lu : ni
     cote, ni légende, ni ligne de rappel, ni mesure, ni contour de pièce. Un tracé
     masqué par un niveau englobant (un calque ON dans un calque OFF, un OCMD d'un
     calque OFF) n'est pas imprimé : il n'est pas lu non plus.
3. **Échelle** ([`scale.ts`](../../src/lib/takeoff/vectors/scale.ts)), page par page.
   - On lit l'échelle du cartouche (« Échelle 1/50 »).
   - Une valeur séparée de son libellé (« Échelle » puis « 1/50 », « Format » puis « A3 »)
     est prise juste après lui sur sa ligne ou juste en dessous, dans le repère du texte :
     une page tournée (/Rotate 90, 180 ou 270) se lit comme dessinée.
   - On la contrôle par une cote : un nombre au-dessus d'une ligne dont les deux
     extrémités sont barrées.
     - L'unité est le mètre si le nombre a des décimales, le millimètre sinon.
     - La cote est incohérente au-delà de max(2 %, une demi-unité d'arrondi).
   - Une barre d'échelle graduée contrôle aussi l'échelle (règle d'échelle 3, TI-750).
     - Une barre, c'est au moins deux nombres le long d'une même ligne, chacun
       centré sur un trait qui la barre (à une demi-hauteur de texte près), dont
       un « 0 » : une cote n'imprime jamais 0. Ses graduations ne sont jamais
       lues comme des cotes de la barre entière.
     - Chaque graduation est une cote de son intervalle depuis le zéro :
       « 0 m – 4 m » vaut 4 m, mesurés entre ces deux traits.
     - L'intervalle est incohérent au-delà de 2 % : les graduations d'une barre
       sont exactes, sans unité d'arrondi.
     - Une graduation sans unité prend l'unité que la barre imprime (« 0 1 2 5 m »).
     - Un second zéro (texte extrait deux fois, « 0,00 » de part et d'autre de la
       ligne) ne contrôle rien : il n'est pas un intervalle.
     - Une barre dont les intervalles se contredisent, entre eux ou avec le
       cartouche, a une cote incohérente, tant que l'écart reste dans le rapport
       admis pour une cote (4 fois).
     - Une barre dont tous les intervalles sont invraisemblables (plus de 4 fois,
       ou moins du quart de leur valeur) n'est pas lue, comme un nombre près d'une
       hachure n'est pas une cote : la barre d'un détail au 1/1000 sous un cartouche
       au 1/100, une barre sans unité lue en millimètres. Ses nombres redeviennent
       des cotes possibles.
     - Une barre ne cache donc jamais une cote. Un nombre seul sur un trait, des
       cotes posées sur les traits d'une ligne sans « 0 » et les nombres d'une
       chaîne de cotes, centrés entre les traits, restent des cotes ordinaires.
   - Statut de la page :
     - **vérifiée** : au moins une cote cohérente (un intervalle de barre en est
       une), aucune incohérente ;
     - **par zone** (règle 5) : un détail titré dans un cadre rectangulaire fermé
       peut porter une échelle différente du cartouche. Chaque vue doit avoir sa
       propre échelle libellée et au moins une cote cohérente, toutes les cotes
       de cette vue devant s’accorder. Une vue sans cote ou dont une cote
       contredit le libellé ne produit aucune longueur. Si le même réseau est
       mesuré ailleurs sur la feuille, son sous-total reste en revue et ne
       remplace pas automatiquement une quantité de la feuille entière. Deux échelles sans
       cadre identifiable laissent la feuille ambiguë. La lecture conserve
       pour chaque vue son échelle, son cadre en points PDF et ses cotes.
       Les extrémités des axes sauvegardés sont en mètres à l’échelle de leur
       vue. Un tracé qui entre dans le cadre ou en ressort reste à reprendre :
       le lecteur permet de le repérer sur le PDF, et ses mètres sont exclus
       du total. Pour vérifier manuellement une seconde cote, le rectangle de
       contrôle doit rester entièrement dans une seule vue. Les contours des
       pièces restent en attente sur ces planches ;
     - **format** : aucune cote, et le format du cartouche est celui de la page ;
     - **calibrée** : la page a une calibration (`conventions.calibration` de la
       préparation confirmée, qui nomme ce plan et cette page : son fichier du jeu de
       plans, ou `upload:<SHA-256>` des octets lus pour un PDF téléversé directement ;
       au banc, `truth/groups/<id>.json`) ;
     - **non vérifiée** : pas d'échelle, échelle ambiguë, cote incohérente, ou aucune
       cote alors que le format diffère. La raison est donnée.
   - Une page sans échelle exploitable ne donne ni longueur ni surface. Si une
     seconde cote contredit une calibration, les propositions calculées à
     cette échelle restent visibles. Le chiffreur doit les revoir et justifier
     les quantités retenues. Les comptages restent possibles. Pour une zone,
     le contrôle utilise le contour conservé, y compris lorsqu’il est trop
     détaillé pour être affiché. Si la lecture ne permet pas de décider si une
     surface recouvre cette zone, le lecteur signale le contour manquant avant
     d’enregistrer la contradiction.
4. **Classement** ([`classify.ts`](../../src/lib/takeoff/vectors/classify.ts),
   [`vocabulary.ts`](../../src/lib/takeoff/vectors/vocabulary.ts),
   [`legend.ts`](../../src/lib/takeoff/vectors/legend.ts)). Mots-clés d'abord :
   - **calque** : son nom est découpé sur « _ », les espaces, « - » et « / ». Les codes
     génériques (EF, ECS, EU, EV, EP, VP, CHW…) donnent le réseau. S, A, D ou R donnent
     le départ ou le retour. TEXTE, COTE, MUR et CLOISON donnent les autres classes.
     MENUISERIE, PORTE ou FENÊTRE ne donnent pas de classe : ces calques ferment seulement
     les pièces remplies entre les murs (étape 6) ;
   - **légende** (règle version 5) : un code seul, éventuellement avec son sens
     (« CHW-S », « EG-R »), avec les tracés dessinés sur sa ligne avant le texte suivant
     de cette ligne (échantillon de 25 hauteurs de texte au plus), donne la couleur du
     réseau. Chaque partie du code est un code réseau ou un sens : « EU - PVC » est un
     libellé, pas une légende.
     - Le texte d'une ligne peut aussi nommer le réseau en toutes lettres (« Eau
       froide », « Retour eau glacée »), ou le décrire avant son code entre
       parenthèses (« Eau froide (EF) »). Le nom est comparé au texte entier, sans
       accents ni casse, sans apostrophes ni « d' », « de », « des », « l' », « les » ;
       le nom le plus long l'emporte (« eaux usées grasses » n'est pas « eaux usées »).
       Un mot en dehors du vocabulaire laisse la ligne sans attribution. « Eau chaude »
       seule est ambiguë entre le sanitaire et le chauffage. Un réseau à départ et
       retour prend « aller », « départ » ou « retour », avant ou après son nom.
     - Le code entre parenthèses est un code de légende. Une description qui ne nomme
       aucun réseau prend celui du code (« Alimentation (EF) »). Une description qui
       en nomme un doit nommer celui du code ; EU avec EV donne EUV, et un sens
       précise son réseau (« Eau glacée (EG-R) » donne CHW-R).
     - Noms reconnus, au singulier comme au pluriel pour « eau usée », « eau vanne »,
       « eau pluviale », « colonne sèche », « ventilation primaire », « robinet
       d'incendie armé » et « sprinkler » : eau froide, eau froide sanitaire, eau froide
       adoucie, eau adoucie, eau chaude sanitaire, bouclage (d')eau chaude (sanitaire),
       bouclage ECS, retour (d')eau chaude sanitaire, retour ECS, eaux usées, eaux
       vannes, eaux usées grasses, eaux grasses, eaux pluviales, colonne sèche,
       condensats, ventilation primaire, gaz, gaz naturel, robinet d'incendie armé,
       sprinkler, eau glacée, eau chaude de chauffage, chauffage, eau glycolée.
     - Un texte qui nomme deux réseaux (« Eau froide et eau chaude sanitaire », « Eau
       chaude sanitaire (EF) ») ne fait pas d'entrée : sa couleur reste « à revoir ».
     - L'échantillon peut aussi précéder le texte : il finit avant le début du texte,
       à 40 hauteurs au plus, après la fin du texte précédent de la ligne. Le cadre de
       l'entrée couvre l'échantillon et le texte.
     - Une légende est lue échantillons après les textes et échantillons avant, le
       long des deux axes. La lecture qui donne le plus d'entrées est retenue ; à
       égalité, celle des échantillons après, puis l'axe de la plupart des textes. Une
       légende « code, échantillon, description » se lit donc par ses codes.
     - Hors « code seul suivi de son échantillon », une ligne ne compte qu'à côté d'une
       autre ligne de la même lecture qui commence dans la même colonne (à une hauteur
       de texte près le long de la ligne, à 8 hauteurs au plus en travers). Un nom ou un
       code écrit après un court tronçon de tuyau du plan n'est pas une légende.
     - La légende se lit dans le sens de la feuille. Elle est lue le long des deux axes
       de la page, et l'axe qui donne le plus d'entrées est retenu (à égalité, celui de
       la plupart des textes). Une page tournée (/Rotate 90, 180 ou 270), ou dessinée
       tournée, se lit comme dessinée, et des libellés verticaux plus nombreux ne
       tournent pas une feuille droite. Un code écrit en travers de ce sens, le long
       d'un tuyau, est une étiquette du plan, pas une légende.
     - Une ligne ou sa description qui marque le réseau « existant », « conservé »
       ou « à déposer » laisse le style de son échantillon et les teintes qui le
       longent à revoir. Un libellé de remplacement qui contredit cette légende
       laisse la conduite en relecture. Un libellé qui vise ces traits ne chiffre
       pas un tuyau du projet voisin. Pour un libellé écrit le long des tracés,
       seuls les styles du réseau nommé ou d’une famille compatible se disputent
       ce libellé. Une teinte (10 à 85 % de blanc) ou une ombre
       (10 à 60 % de noir) sans entrée propre suit l'encre de base quand
       ses traits lui sont parallèles à 3° près et à 2,5 pt au plus sur le plan, hors
       échantillons. Leur projection doit couvrir le trajet, avec des joints de
       1 pt au plus et une tolérance de 2,5 pt à chaque bout. Un segment de 2,5 pt
       au plus peut fermer une bande si son milieu est proche de l'encre de base.
       Le lecteur réunit les segments alignés d’un même chemin avant de vérifier
       les joints. Les petits embouts proches sont admis jusqu’à 5 pt au total
       par chemin. Une teinte isolée reste à revoir.
       Une correspondance du document ou de l'utilisateur peut la qualifier
       explicitement (TI-754).
     - Quand plusieurs réseaux partagent une couleur, le motif de tirets du PDF
       départage les échantillons. L'épaisseur et le décalage de départ des tirets
       sont libres. Si le même motif représente plusieurs réseaux, EU et EU/EV
       donnent EUV. Pour les réseaux sans famille commune ou un motif absent de
       cette légende, les libellés des tronçons raccordés décident (TI-756) ;
   - **libellés** : une couleur sans légende prend le réseau de ses libellés. Il faut au
     moins 2 libellés, d'accord à 80 %, dont la ligne de rappel finit sur elle.
     Une conduite déjà identifiée peut recevoir les rappels de sa propre étiquette,
     même si une couleur voisine reste à classer.
     - Le lecteur suit tous les traits sombres qui partent du cadre du libellé. Un tracé
       dont l'extrémité tombe d'abord sur un trait de son propre style cède le libellé à un
       autre tracé qui finit aussi près, à 0,1 point près : ce sont les arêtes d'un symbole
       sombre posé contre le libellé, qui finissent sur ses autres arêtes aussi près que le
       vrai rappel sur son tuyau (TI-760). Plus proche que tout autre tracé, il garde le
       libellé, sans vote : un tracé plus lointain, souvent le trait d'un autre tuyau parti
       près du libellé, ne le reprend pas. Un rappel noir qui finit sur un tuyau sombre
       garde son libellé.
     - Le libellé vote aussi pour chaque couleur de la famille du trait atteint (même
       calque, teinte ou ombre) que l'extrémité touche aussi près, à 0,1 point près : le
       contour et le fond d'un tuyau sont dessinés l'un sur l'autre, et au coude les deux
       directions se touchent. Jamais pour une teinte pâle par ce biais : ce qu'une teinte
       claire désigne attend la réponse du client. Une teinte pâle où finit le rappel
       garde son vote, comme avant. Si un trait d'une autre famille est touché aussi
       près, seul le trait atteint vote.
     - Un rappel qui nomme un fluide hors nomenclature et son diamètre laisse le groupe
       en relecture. Le lecteur reconnaît « eau mitigée » et « E-M. ». Il conserve aussi
       un code en capitales suivi d’un séparateur, d’un matériau reconnu et d’un diamètre.
       Les teintes et contours parallèles du même tuyau, à 2,5 points de l’extrémité du
       rappel au plus, portent la même proposition. Une correspondance explicite du
       document ou de l’utilisateur permet d’imputer le fluide au réseau du devis avec
       le diamètre, la notation et le calorifuge du libellé. Un rappel au croisement de
       deux réseaux à distance indiscernable laisse le diamètre en relecture. Le lecteur
       rattache un rappel aux traits de son calque. Si deux conduites indépendantes
       utilisent le même style et que leurs rappels nomment des fluides différents,
       chaque composante suit son propre libellé. Une correspondance attribuant l’eau
       mitigée à l’ECS conserve ainsi l’EU et son diamètre sur une branche identifiée EU.
       Les composantes dont les rappels se contredisent restent en relecture.
     - Un tuyau est dessiné en bande, son contour dans une couleur et son fond dans une
       teinte de celle-ci, et une ligne de rappel peut finir sur le tuyau voisin. Une
       couleur dont les libellés sont d'accord à moins de 80 % prend quand même le réseau
       que nomme plus de la moitié d'entre eux (elle en a donc 3 au moins) si :
       - une couleur de sa famille (une teinte ou une ombre d'elle, ou la couleur dont
         elle est une teinte ou une ombre) a ce réseau par ses propres libellés, dont
         5 au moins le nomment ;
       - aucune couleur de la famille n'a un autre réseau par ses propres libellés : un
         même contour borderait alors des tuyaux de deux réseaux, il reste « à revoir » ;
       - les libellés de la couleur et de toute sa famille, comptés ensemble, sont
         d'accord à 80 % sur ce réseau.
     - Une autre épaisseur de la même couleur n'est pas une teinte. Une couleur qui n'a
       qu'un libellé, ou aucun, n'est jamais classée par sa famille. Les couleurs quasi
       blanches, grises ou sombres ne reçoivent aucun libellé.

   Vient ensuite le **classement des candidats**, pour les groupes restés sans classe
   (TI-704, conception mesurée le 12/11/2026, option A :
   [`group-decisions.ts`](../../src/lib/takeoff/vectors/group-decisions.ts),
   [`group-evidence.ts`](../../src/lib/takeoff/vectors/group-evidence.ts),
   [`group-rules.ts`](../../src/lib/takeoff/vectors/group-rules.ts),
   [`group-decisions-server.ts`](../../src/lib/takeoff/vectors/group-decisions-server.ts)) :
   - Candidats : les groupes d'une page non raster sans classe ni candidats de légende
     (une couleur partagée se tranche par les libellés), ni masqués (calque OFF), ni
     quasi blancs, d'au moins 0,1 % de la longueur visible de la page (hors quasi-blancs
     et calques masqués). Les plus longs d'abord, 360 au plus par page.
   - Ne sont jamais envoyés les groupes qui ne peuvent pas être un réseau (TI-704,
     [`candidate-filter.ts`](../../src/lib/takeoff/vectors/candidate-filter.ts)). Ils restent
     « à revoir », comptés avec leur raison :
     - gris : toutes leurs couleurs grises ou quasi blanches (fond, cadres, tableaux,
       motifs de calorifuge le long des tuyaux) ;
     - motif : un trait en motif (hachure), sans couleur à comparer à une légende ;
     - calque de cadre ou de cartouche, ou d'architecture (mobilier, calepinage,
       menuiseries), par les mots de son nom ;
     - échantillon de légende : tous ses traits visibles dans le cadre de la légende, ou
       le groupe entier en bande courte et fine à côté d'un texte qui n'est aucun morceau
       d'un libellé de tuyau, même coupé en plusieurs textes ou écrit sur plusieurs lignes
       (25 hauteurs de ce texte de long au plus, 1,5 d'épaisseur, à une hauteur au plus) ;
     - couleur de gaine d'air : un groupe de couleur (jamais un calque) dont chaque couleur
       est celle d'une ligne de légende aéraulique (« AN », « AS », « AR », « AEX »… seuls,
       en capitales, lus comme la légende des réseaux, au moins deux codes sur la page ;
       un échantillon tracé sur un calque de plusieurs couleurs n'est pas lu, sa couleur
       propre n'étant pas connue)
       ou une teinte de celle-ci (mêlée de blanc), et aucune liée à un réseau classé sur
       la page : sa couleur, sa teinte ou son ombre, ou la couleur dont il est la teinte
       (le contour d'un tuyau en bande dont le remplissage est classé). Une ombre d'une
       couleur d'air est gardée : le rouge foncé d'un tuyau de chauffage est une ombre du
       rouge d'une gaine d'extraction.
     - Un groupe gris n'est donc plus demandé comme mur. Les questions v2 ne proposent
       d'ailleurs plus « mur » ni « cloison » (« fond » les couvre) : Decisions ne ferme
       plus de pièce (voir Surfaces). Aucune des 89 réponses sur des groupes gris des runs
       du 5/11 n'était un mur à 0,8 ou plus.
     - Sur les 8 plans de développement : 61 candidats au lieu de 171, les 36 réseaux
       gardés (mesure du 12/11/2026, banc par mots-clés avec la vérité des groupes).
   - Preuves, calculées une fois par page sans rendu : les blocs de légende de tout texte
     (lignes « texte + échantillon court » alignées en colonne, avec un titre ou au moins
     4 couleurs distinctes, et les listes « CODE - description » d'un schéma), les codes
     du plan (la tête des libellés qui portent un diamètre, vue au moins deux fois). Par
     candidat : ses vraies couleurs (luminosité, saturation), épaisseur, tiret, calque,
     longueur, emprise, part dans une légende, les libellés reliés à ses traits par une
     ligne de rappel, les textes à 80 pt de ses traits, les lignes de légende de sa
     couleur, et les indices des règles.
   - **Règles d'abord**, sans modèle : la même couleur qu'un réseau de la lecture par
     mots-clés donne ce réseau (classe exacte). Seules comptent les couleurs ni grises ni
     quasi blanches, toutes celles d'un calque ; la couleur d'un calque réseau ne compte
     que s'il n'en a qu'une (les calques partagent les couleurs CAO standard). Sinon une
     bande le long d'un réseau (au moins la moitié de sa longueur parallèle à 3° près, à
     4 pt au plus, d'accord à 80 %) donne la famille (CHW le long d'un aller, d'un retour
     ou des deux : la bande ne montre pas le sens). Jamais sur un groupe gris ni sur un groupe dont toutes les couleurs sont
     pâles (luminosité au-dessus de 0,85, ou de 0,75 avec une saturation sous 0,45).
     Une règle de couleur, de bande ou de propagation, comme la classe d’un modèle, doit
     être compatible avec au moins 80 % des libellés dont les rappels aboutissent à cette
     bande, chacun compté une fois, comme pour le vote des libellés. Un rappel du tuyau
     voisin face à au moins quatre libellés concordants ne l’écarte pas. Un libellé
     contraire isolé, ou des libellés partagés entre deux réseaux, l’écartent. Une réponse
     explicite « hors liste » reste en relecture lors de la propagation.
     - Un groupe dont les rappels, à 8 pt au plus de leur extrémité, nomment un fluide hors
       nomenclature avec son diamètre reste « à revoir » avec sa proposition
       (« canalisation hors nomenclature : E-M. »). Aucune règle ne lui donne de réseau,
       Decisions n’est pas interrogé et la réponse du forfait est écartée. Si au moins 80 %
       de ses rappels nomment un réseau, le groupe n’est pas retenu. Pour ce contrôle, un
       rappel ne se rattache ni à ses propres traits ni à un groupe gris (rappels, flèches,
       points). Les indices envoyés aux modèles restent inchangés. Le 1er décembre 2026, sur
       la réserve, une bande le long de l’EU/EV avait donné sa famille aux deux traits de la
       conduite « E-M. » (TI-704).
     - Les décisions issues de ces règles portent la source « règles ».
   - Les autres candidats sont demandés à **Decisions** (`gpt-6-luna`), 20 par appel,
     10 appels par page au plus :
     - un message développeur fixe, puis le JSON de la page (glossaire des classes, codes
       du plan menant à chaque réseau, lignes de légende, calques, couleurs déjà classées)
       et les images des blocs de légende rendues avec leurs textes (6 au plus, détail
       « low ») ;
     - une question à choix par groupe, nommée par son alias (« groupe_01 »…), avec ses
       mots, son JSON et sa propre image en détail « low » ; un appel dont les images
       (légende comprise) dépasseraient 10 Mo en base64 est coupé en deux, les images de
       légende au-delà de 5 Mo ne partent pas, le JSON de la page reste sous 240 Kio
       (lignes de légende et calques réduits, `tronque` le dit) ;
     - l'image d'un groupe a 4 panneaux : A le plan réel sur 160 pt (l'échelle du
       tuyau, ses textes lisibles), B la même vue pâlie avec le groupe redessiné dans ses
       vraies couleurs et épaisseurs, C ses environs sur 800 pt, D la page entière ; C et
       D encadrent la fenêtre du panneau précédent ;
     - choix : les codes réseau (libellé et codes du plan qui y mènent), « gaine »,
       « fond », « cadre_texte », « symbole », « hors_liste » et « inconnu ». Jamais « en
       cas de doute, choisis autre ».
   - **Rendu une fois** ([`group-evidence-render-server.ts`](../../src/lib/takeoff/vectors/group-evidence-render-server.ts)) :
     un processus par page ouvre le PDF, analyse la page une seule fois en la dessinant
     pour le panneau D (pdfjs garde la boîte de chaque opérateur), puis ne dessine que les
     fenêtres demandées (les opérateurs hors fenêtre sont sautés), pour les seuls groupes
     interrogés. Sur la page la plus lourde du développement (16 Mo), une fenêtre de
     160 pt prend 80 ms au lieu de 870 ms pour la page redessinée, au pixel près ; l'essai
     redessinait la page pour chaque fenêtre (2,8 s par groupe). Le processus reçoit le
     PDF et analyse la page pendant que les preuves sont calculées ; il est arrêté sans
     dessin quand les règles ne laissent rien à demander. Son délai est de 60 s, plus
     1,5 s par image demandée, compté depuis son plan. Les panneaux sont ceux de l'essai, au pixel près : le
     modèle y est sensible (C découpé dans un dessin de la page, décalé de moins d'un
     pixel, déplaçait l'écart des réponses de jusqu'à 0,4 sur des non-réseaux). Une image
     intégrée au-delà de 8 Mpx est sautée et comptée, ce qui est peint après reste
     (TI-715).
   - **Latence** (TI-704, cible de 15 s par page pour les groupes) : sur un serveur, le
     processus de dessin part dès la fin de l'extraction, jamais pendant elle (leurs
     mémoires s'additionneraient : 1,3 Go et 1,8 Go sur la page la plus lourde du
     développement), reçoit le PDF avant la lecture par mots-clés et analyse la page
     pendant celle-ci. Chaque image est remise dès qu'elle est dessinée : un
     appel part dès que les siennes le sont, jamais après la dernière de la page. Les
     fenêtres A et C que deux groupes partagent (la même cellule de focus) sont dessinées
     une fois et gardées, au pixel près (22 groupes de la page la plus lourde n'en ont
     que 15, les fenêtres faisant environ 90 % du dessin d'un groupe). Le dessin, qui
     reste l'essentiel du temps d'un groupe, n'est pas réduit : plus petit, il changerait
     les images que le modèle a été mesuré à lire. En mode local seulement (forfait
     ChatGPT, sur le Mac du créateur), la page est partagée entre 3 processus au plus,
     chacun l'analysant puis dessinant sa part, les groupes d'une même fenêtre dans le
     même (un par 8 Go de mémoire, à côté d'un serveur de développement et d'un
     navigateur, deux cœurs laissés au métré), partis avec l'extraction (sur la page la
     plus lourde, environ 4,9 Go en tout avec 2 processus, 6,7 Go avec 3) ; et comme tous les candidats y sont demandés, le plan des images (blocs de
     légende, focus de chaque groupe, calculés par le même code) part avant le reste des
     preuves, calculé pendant le dessin. Un serveur n'a qu'un processus, sa mémoire n'en
     tenant qu'un à la fois.
   - Lecture d'une réponse : les probabilités des choix s'additionnent par classe
     (« gaine » et « symbole » donnent « autre », « cadre_texte » « texte ») ; la classe
     retenue est la plus probable, sa **confiance est l'écart p1 − p2** avec la suivante
     (arrondi au millième avant le seuil), jamais la probabilité de la réponse. Un réseau
     en tête sous le seuil dont la famille (CHW-S, CHW-R et CHW, quel que soit celui en
     tête) le passe donne le parent, à l'écart de la famille sur la meilleure classe
     hors d'elle. « inconnu » ne donne aucune classe ; « hors_liste »
     non plus, mais laisse une proposition (« canalisation hors nomenclature : E-M. »,
     le code qui ouvre ses libellés) pour que l'utilisateur fasse la correspondance.
   - Garde pâle : sur une page lue par couleurs, une réponse réseau sur un groupe pâle
     est écartée.
   - **Seuil** : une classe Decisions est retenue à un écart de 0,5 ou plus
     (`DECISIONS_ACCEPTED_MARGIN`, provisoire jusqu'à la passe de réserve). Mesuré sur
     les plans de développement : toutes les réponses au-dessus de 0,5 étaient justes,
     aucun faux réseau ; environ 55 % justes en dessous. En dessous, c'est une
     proposition affichée avec sa confiance : ni mesurée, ni comptée dans le badge.
   - Enfin la **propagation** : un candidat encore ouvert dont chaque couleur (ni grise,
     ni quasi blanche) est celle de candidats retenus prend leur réseau quand ils en
     donnent un seul, jusqu'à stabilité ; jamais sur un groupe gris ou pâle.
   - Le plafond de jetons est consulté avant chaque appel. Un refus, le premier appel en
     échec ou indisponible, ou une erreur avant l'envoi arrêtent les appels, sans
     nouvel essai : les groupes restants restent « à revoir », les classes des règles et
     leur propagation restent.
   - Sans module de dessin, ou sans les images de la légende, aucun appel n'est fait pour
     la page. Une image de groupe qui ne peut pas être dessinée arrête la page à son
     appel : aucun à partir de lui, les réponses des appels déjà partis restent ; la
     raison est gardée, les classes des règles restent. Un arrêt (plafond, appel en
     échec, contrôle du métré) arrête aussi le dessin.
   - Une réponse ne s'applique qu'à un groupe encore sans classe. Elle ne fait jamais un
     réseau d'un groupe quasi blanc, gris ou masqué.
   - Mesuré sur les 8 plans de développement (61 candidats, 36 réseaux), essai du
     12/11/2026 : 29 réseaux au niveau parent [0,65 ; 0,90], 18 exacts, aucun non-réseau
     classé, 19 candidats à revoir ; avant, 0 sur 36. Au banc du produit (même jour, bande
     donnant la famille, dernier run) : 29 au parent, 15 exacts [0,27 ; 0,58], aucun
     non-réseau classé, 21 candidats à revoir.

   Les correspondances de l'utilisateur (au banc, celles de `truth/groups`) passent
   enfin devant toute autre classe.

   Le badge « Détection X % » vaut la longueur classée divisée par la longueur des
   tracés de la page hors quasi-blancs.
5. **Mesure** ([`measure.ts`](../../src/lib/takeoff/vectors/measure.ts)).
   - Un raccord rassemble les tronçons d'un même réseau. Si un retour en tirets
     rejoint un départ en trait plein de la même couleur, et que la légende
     distingue ces styles, chaque réseau garde sa propre longueur et son DN.
     Quand plusieurs réseaux partagent aussi le motif, un libellé concordant
     attribue sa composante raccordée. Des libellés incompatibles la laissent
     à revoir.
   - Un tuyau est dessiné en bande : deux contours et des teintes. La mesure prend son
     axe :
     - traits parallèles (à 0,5° près) qui se chevauchent le long du tuyau, regroupés
       tant qu'ils sont à moins de 2,5 pt l'un de l'autre, dans une bande de 7 pt au
       plus : un trait parallèle ailleurs sur la feuille ne coupe jamais une bande ;
     - intervalles fusionnés au-delà des trous de 1 pt au plus ;
     - un tuyau exporté en polygone rempli puis tracé sur son bord (TI-751) : le
       remplissage n'est pas un trait, rien ne relie donc ses deux rives. Seul un
       contour fermé tracé sur son propre remplissage est lu ainsi : la même
       peinture le remplit et le trace, ou un remplissage seul imprimé avant lui a
       la même emprise, à 0,05 pt près. Une boucle étroite de tuyau tracée d'un seul
       trait fermé, sans remplissage, a la même forme et garde ses traits. Les bords
       d'un contour rempli qui se font face à travers son intérieur, parallèles, à
       7 pt au plus l'un de l'autre et côte à côte sur deux fois cette distance au
       moins, sont les deux rives d'une seule bande, même à plus de 2,5 pt. La bande
       finit à mi-chemin de ses deux rives là où elles s'arrêtent ensemble (bout
       carré, coude à onglet jusqu'à l'angle droit) : là où son axe finit ou tourne.
       Les bords qui ferment le contour tombent alors en travers du bout de la
       bande, où la mesure écarte un tronçon de 14 pt au plus comme un embout. Un
       trait du même réseau couché entre les deux rives et le long d'elles (l'axe
       ou l'âme du tuyau) appartient à la bande, à toute distance des rives. Comme
       toute bande, elle prend aussi les traits du réseau couchés le long d'elle
       juste hors de ses rives (un bord retracé, une seconde ligne de contour, une
       teinte) : à 2,5 pt au plus d'une rive ou d'un trait déjà pris, le tout dans
       7 pt de large, sauf un trait qu'une autre bande contient ou qu'une autre
       bande sépare d'elle. Une bande dont la largeur tient dans celle d'une autre,
       à 0,05 pt près, et qui la recouvre ou la touche en long est le même tuyau :
       un contour tracé deux fois, un contour dont les deux rives sont coupées à
       des endroits différents, un contour de calorifuge autour de son tuyau, les
       deux tronçons d'une réduction (chacun garde sa largeur pour le diamètre).
       Deux contours dont les largeurs ne se recouvrent qu'en partie restent deux
       tuyaux. Si un contour contient entre ses rives deux tuyaux ou plus (deux
       contours dont aucun ne tient dans l'autre, ou des traits à plus de 2,5 pt
       de ces contours et l'un de l'autre), c'est un fourreau : ses bords
       redeviennent des traits ordinaires, que les tuyaux voisins prennent comme
       tout trait le long d'eux. Restent aussi deux tuyaux : deux bords qui se
       font face par l'extérieur du contour, ou avec un autre de ses bords entre
       eux en un point quelconque de leur recouvrement (l'aller et le retour d'une
       bande repliée, les deux jambes d'un H reliées par une traverse), et deux
       traits simples à plus de 2,5 pt l'un de l'autre sans trait entre eux. Un
       contour plus large qu'une bande, plus court que deux fois sa largeur (un
       carré) ou de plus de 400 arêtes garde ses traits. Limites : les bords du
       demi-tour d'une bande repliée comptent comme du tuyau (une épingle aux
       branches à 6 pt d'axe en axe lit 617 pt pour un axe de 611) ; un coude plus
       aigu que l'angle droit n'est pas coupé (un virage de 135° d'une bande de
       3 pt lit 407 pt pour 400) ; un té ou une croix dessinés d'un seul polygone
       perdent une demi-largeur de bande par branche, la branche s'arrêtant au
       bord de la barre (498 pt lus pour 500) ; les bords qui ferment un fourreau
       restent de courts tronçons, comme avant.
       Voir [les bandes en contour fermé](../../src/lib/takeoff/vectors/pipe-outlines.ts).
     - Sur un tuyau calorifugé, deux paires de traits symétriques imprimées autour
       du même axe peuvent décrire ses parois et son enveloppe. Le lecteur vérifie
       les quatre rives à une même coupe, leur parallélisme, leur style et leurs
       extrémités, y compris au coude. Deux libellés qui désignent des rives
       distinctes protègent les deux conduites. La portée d’une flèche est celle
       du lecteur (8 pt), et une cible à égale distance de deux conduites reste ambiguë.
       Un libellé sans flèche peut désigner la paroi ou l’enveloppe imprimée la
       plus proche, à une distance maximale de 2,5 hauteurs de texte et un angle maximal de 10°.
       Une rive partagée laisse le diamètre à vérifier. Quand deux flèches d’un même
       libellé désignent des rives propres, le lecteur vérifie le raccord aux axes,
       y compris au piquage. Une branche peut s’arrêter à la paroi du tube porteur.
       Le contact avec le seul calorifuge laisse le raccord à relire.
       Deux conduites disjointes ou un simple croisement
       gardent leur diamètre à relire.
       Au coude, la flèche peut viser le coin extérieur où se rejoignent les deux rives
       imprimées de la même gaine. La longueur suit les deux branches de l’axe.
       La largeur du tube sert à reconnaître les raccordements. Son enveloppe
       peut toucher une conduite voisine sans lui transmettre son diamètre. Une
       flèche peut viser une rive réellement imprimée, même si elle est éloignée
       de l’axe. Si deux gaines partagent cette rive, le diamètre demande une
       relecture. Lorsque les cinq traits ont la
       même plume, un coude à onglet commun ou un piquage relié à un tel axe
       de même section justifie le regroupement. La mesure conserve chaque
       prolongement au-delà du recouvrement et détecte les changements de
       diamètre sur les parois intérieures. Si une flèche « existant conservé »
       atteint un seul trait du profil, le lecteur présente un seul axe et signale
       la portée à relire. Un profil ambigu suit les règles ordinaires de regroupement des traits.
       [Reconnaissance des cinq traits](../../src/lib/takeoff/vectors/pipe-insulation.ts).
     - une paire de rives en tirets qui encadre un axe du même tuyau compte une
       seule fois sur leur longueur commune. Les prolongements comptent sur leur
       propre axe. Les calques distincts et les flèches qui désignent deux
       conduites de caractéristiques différentes préservent leurs deux longueurs.
       Voir [le regroupement des traits](../../src/lib/takeoff/vectors/pipe-strokes.ts).
     - une croix de deux traits égaux entourée de son cercle complet marque une
       terminaison. Le lecteur retire son encre et conserve le tuyau qui la traverse ;
     - sur une évacuation à deux branches, deux symboles de terminaison et les
       faces distinctes d’un raccord à changement de calibre bornent les axes
       mesurés. Un axe et une lèvre de tube doivent arriver sur la collerette de
       l’entrée latérale. Les coudes courts demandent un appui sur l’encre.
       Les fragments hors de ces faces restent consultables à part et exclus de
       la sélection automatique. Un rapprochement ambigu conserve la lecture
       ordinaire pour contrôle ;
     - un tuyau en trait interrompu exporté tiret par tiret (TI-752) : chaque tiret
       est un tronçon, et ses blancs, plus longs que 1 pt, sortent de la longueur et
       arrêtent le DN au tiret qui porte le libellé. Au moins trois tronçons de 20 pt
       au plus, chacun d'une seule plume, de la même plume (couleur, épaisseur,
       calque) et du même réseau, alignés bout à bout à 0,5 pt près, séparés par des
       blancs de plus de 1 pt et de 10 pt au plus, égaux au premier à 20 % près (ou
       0,5 pt), et dont les tirets font en moyenne au moins 1,5 fois les blancs, sont
       un seul tuyau : il va du début du premier tiret à la fin du dernier, blancs
       compris, et le DN d'un libellé posé sur un tiret vaut pour tous. Tous ses
       tirets tiennent à 0,5 pt près sur la droite qui va du début du premier à la
       fin du dernier, et le tuyau suit cette droite : là où la file de tirets s'en
       écarte (une courbe), le tuyau finit et la suite en commence un autre. Les
       tirets n'ont pas à être égaux : un trait mixte (un long tiret, un point) est réuni
       aussi. Un blanc qui rompt le pas finit le tuyau : ce qui suit en est un autre.
       Ne s'y joignent pas : deux traits isolés, des traits plus longs qu'un tiret,
       les cordes d'une courbe, des marques de deux plumes, des tirets aussi longs que
       leurs blancs (le bord d'une zone), des tirets d'un autre réseau ou d'un autre
       calque ; un trait de fond n'est jamais mesuré. Une suite de tirets reste en
       tirets, sans faire un tuyau de plus, quand elle longe sur la moitié de sa
       longueur au moins un trait de son réseau (ou de son parent ou membre, ou de la
       même couleur partagée par plusieurs réseaux) : une autre suite à 7 pt au plus
       (les deux rives en tirets d'une bande) ; un tronçon de plus de 20 pt dont elle
       est à 2,5 pt au plus au-delà de la demi-largeur, l'écart où une bande prend un
       trait (son axe, sa teinte, une rive que la bande n'a pas prise) ; ou un tronçon
       de plus de 20 pt à 7 pt au plus au-delà de sa demi-largeur, quand un troisième
       trait du réseau longe, à 7 pt au plus, ce tronçon de l'autre côté ou la suite
       de l'autre côté (les rives en tirets d'un calorifuge de part et d'autre du
       tuyau, l'axe entre les deux bords d'un tuyau) ; ce troisième trait ne compte
       que là où il longe les deux, aux deux bouts de la partie que les trois
       partagent, et seule cette partie compte pour la moitié de la longueur : un
       trait qui commence après le dernier tiret, ou qui s'écarte en biais, ne retient
       pas un retour en tirets, qui reste un tuyau. Seule à côté d'un tuyau, plus
       loin, elle est un tuyau : un retour en tirets le long de son départ l'est aussi
       quand une couleur partagée (ECS et CS) ne les distingue que par leurs libellés.
       Limites : un angle qui tombe dans un blanc arrête le tuyau et le DN, et le
       blanc est perdu (un L de 20 et 10 tirets lit 265,5 pt en DN 22 puis 130,5 pt
       sans DN pour un axe de 400,5) ; une jambe de deux tirets (une baïonnette)
       n'est pas réunie et le DN ne passe pas au-delà (130,5 pt sans DN après une
       baïonnette de 22,5 pt) ; un tuyau du même réseau qui touche un tiret en son
       milieu le fait écarter comme un embout : le tuyau est coupé là, ce tiret et
       ses deux blancs sont perdus et la partie au-delà reste sans DN (103,5 pt en
       DN 22, puis 144 pt sans DN, pour 265,5) ; des tirets de plus de 20 pt ou des
       blancs de plus de 10 pt sur la feuille (7 mm et 3,5 mm sur le papier) ne sont
       pas réunis (ni les tirets de 12,7 mm du trait interrompu ordinaire des outils
       de dessin, ni ceux d'un trait d'axe), et deux segments bout à bout dont les
       tirets d'extrémité se touchent font un tiret deux fois plus long, qui peut
       passer 20 pt (deux segments en tirets de 12 pt lisent 120 pt en DN 22, un
       tiret de 24 pt et 120 pt sans DN pour un axe de 276) ; des tirets en courbe
       serrée ne sont pas réunis (un quart de cercle de 150 pt de rayon lit 153 pt pour
       235,6) ; sur une courbe douce, ils sont réunis par morceaux droits dont les
       tirets tiennent à 0,5 pt de leur corde, et le blanc entre deux morceaux est
       perdu (40 tirets sur un cercle de 1000 pt de rayon lisent 8 tronçons de 63 pt,
       503,9 pt pour un axe de 535,5) ; des rives de calorifuge en tirets plus loin de
       l'axe que la largeur d'une bande sont réunies et comptées (à 8 pt de part et
       d'autre d'un tuyau de 300 pt, 885 pt lus, contre 696 avant TI-752) ; une ligne
       de tirets inclinée de quelques degrés sur la direction de sa classe peut ne pas
       être réunie (à 2,8° parmi des traits de la même plume de 0 à 2,4°, 179,8 pt
       lus pour 265,5) ; un tuyau en tirets le long d'un tuyau de son réseau ou de sa
       couleur reste en tirets dès qu'un troisième trait de ce réseau longe l'un ou
       l'autre de l'autre côté, à 7 pt au plus, sur la moitié de sa longueur (un
       retour entre son départ et un autre tuyau rouge, à 5 pt de chacun, lit 180 pt
       pour 265,5) ; deux tuyaux en tirets du même réseau ou d'une même couleur
       partagée, à 7 pt au plus l'un de l'autre, restent tous deux en tirets (à 5 pt,
       20 tirets chacun, libellés DN 22 et DN 16 : 9 pt lus dans chaque DN, 342 pt sans
       DN ; à 8 pt, 265,5 pt dans chacun), de même qu'un tuyau caché en tirets entre
       les rives en tirets de son calorifuge (à 4 pt de part et d'autre : 9 pt en
       DN 22, 531 pt sans DN) ; un contour en tirets tracé de la plume d'un tuyau
       (un appareil caché, une zone) où finit un tuyau de ce réseau a ses côtés
       réunis, et le DN du tuyau en fait tout le tour, comme d'un contour plein de
       cette plume (un rectangle de 130,5 × 63 pt au bout d'un tuyau de 300 pt en
       DN 22 : 687 pt lus en DN 22, contre 327 pt sans la règle) ; de deux rives en
       tirets d'une même bande dont l'une couvre moins de la moitié de l'autre, la
       plus longue est comptée comme un tuyau (20 et 9 tirets à 4 pt : 346,5 pt lus
       pour 265,5).
       Voir [les tirets dessinés un par un](../../src/lib/takeoff/vectors/pipe-dashes.ts).
     - si deux contours s’écartent durablement de chaque côté d’un raccord,
       la mesure s’arrête à la face du changement de diamètre. Un coude ou un
       té ne suffit pas à transmettre le diamètre à la sortie du raccord.
       Deux diamètres concurrents sur la même section et une flèche ambiguë
       demandent une relecture. Le diamètre chiffré provient d’une inscription.
       Voir [la détection des changements de largeur](../../src/lib/takeoff/vectors/pipe-profile.ts).
     - un tuyau dont les traits tombent dans un réseau parent et un de ses membres
       (ses contours lus comme un départ par ses libellés, sa teinte comme son parent
       par la légende) ne compte qu'une fois, au membre. La partie d'un tronçon du
       parent qui longe un tronçon du membre, parallèle (à 3° près), est retirée du
       parent quand son axe, aux deux bouts de leur recouvrement, reste à moins de la
       demi-largeur de la bande du membre ou de 1 pt de son axe (la plus grande des
       deux). Le reste du tronçon, au-delà de 1 pt, reste au parent. Deux tuyaux tracés
       chacun d'un seul trait à 1,5 pt l'un de l'autre restent deux tuyaux.
       Limite : un libellé qui ne nomme que le parent (« HW … DN 35 ») posé sur un tel
       tuyau ne s'y rattache plus, puisqu'un libellé du parent ne va jamais sur un
       tronçon du membre. Le tuyau reste alors « à revoir », ou ce libellé va au plus
       proche autre tronçon du parent à sa portée.
   - Les embouts et les manchons posés en travers d'une bande de leur réseau ne comptent
     pas. Le tuyau court d'un autre réseau qui la croise compte.
   - Ne sont pas mesurés : les échantillons de la légende et les cadres de détail. Un
     cadre de détail est un rectangle sombre fermé, ses quatre coins tracés, d'au moins
     70 pt de côté, qui n'est pas lui-même un tracé de réseau, et qui contient des réseaux
     mais presque pas de fond de plan (ses propres bords ne comptent pas). Un mur ouvert
     en U n'est pas un cadre.
   - Les morceaux d'un libellé sur une même ligne de base (pdfjs le coupe aux
     changements de police) sont réunis, même légèrement inclinés : un texte éloigné de
     cette ligne n'arrête jamais la recherche de la suite. Un libellé à cheval sur deux
     directions voisines, ou de part et d'autre de ±π (page tournée), est réuni quel que
     soit l'ordre de lecture. La ligne suivante d'un libellé incliné (« DN 40 » aligné à
     droite sous son réseau) lui est rattachée de même.
   - Le DN, le matériau et le calorifuge viennent du libellé :
     - par sa ligne de rappel, dont l'extrémité tombe à moins de 8 pt de l'axe. Elle part
       du libellé : un mur qui passe sous le libellé sans s'y arrêter n'en est pas une ;
     - sinon par sa position : le tuyau parallèle le plus proche.
   - La taille garde la notation que le libellé imprime (TI-683, D7) : « Ø 110 » et
     « DN 110 » sont deux tailles. Un diamètre extérieur garde sa décimale (« Ø 42,4 »),
     et « ⌀ » ou « ∅ » se lisent comme « Ø ». La notation suit la taille quand elle est propagée,
     sépare les totaux (« DN 100 » et « Ø 100 » d'un même réseau ne s'additionnent pas)
     et s'écrit dans la désignation de la ligne et de son calorifuge. Un tronçon dont
     deux libellés ne diffèrent que par la notation est coupé entre eux comme pour deux DN.
   - Un tronçon dont deux libellés diffèrent (DN, matériau ou calorifuge, à une
     réduction) est coupé entre eux : à la fin de trait la plus proche du milieu des
     deux libellés, ou à ce milieu si aucun trait ne finit entre eux. Un tuyau exporté
     en nombreux morceaux est donc coupé lui aussi.
   - Des libellés à moins de 7 pt l'un de l'autre le long du tuyau (l'un au-dessus et
     l'autre en dessous par exemple) sont au même endroit : le tronçon n'est jamais
     coupé entre eux. S'ils diffèrent, le morceau qui les porte garde un DN vide
     (« à revoir ») et aucun DN ne lui est donné ; un DN propagé le traverse vers les
     tronçons suivants. Le tronçon reste coupé entre cet endroit et un libellé clair
     plus loin, qui garde sa section.
   - Ces valeurs passent aux tronçons raccordés, du plus proche au plus loin (en
     nombre de raccords) :
     - du même réseau ;
     - d'un réseau parent à un de ses membres et inversement : EU/EV avec EU ou EV,
       CHW, HW, GLY, HRC et CW avec leur départ ou leur retour (les familles du score) ;
     - jamais entre deux membres (EU et EV, un départ et un retour sont deux tuyaux),
       même par un tronçon de leur parent, ni vers un autre réseau.
   - Un DN porte le réseau que son libellé nomme : « EU - PVC DN 40 » sur un tronçon
     EU/EV passe aux tronçons EU, jamais aux EV. Des libellés d'accord sur un tronçon
     qui nomment plusieurs réseaux d'une famille (« EU » et « EU/EV », ou « EU » et
     « EV ») portent leur parent, quel que soit leur ordre de lecture. De deux libellés
     aussi proches d'un tronçon, celui de son propre réseau l'emporte.
   - Chaque réseau porté fait son propre chemin : un tronçon qu'un DN d'un autre réseau
     a atteint le premier, ou qui porte son propre libellé, garde son DN, mais laisse
     passer celui-ci vers les tronçons qu'il peut atteindre (le DN d'un EU/EV jusqu'à un
     EV, au-delà d'un tronçon EU/EV qu'un DN EU plus proche a atteint ou que libelle
     « EU »).
   - Un tronçon qui n'est rattaché à aucun libellé garde un DN vide (« à revoir »).
   - Les recherches de voisinage (libellés, raccords, embouts) trouvent tout tracé, même
     un long tuyau en diagonale d'une feuille A0.
   - Longueur réelle = longueur sur la feuille (mm) × dénominateur de l'échelle.
6. **Surfaces** ([`surfaces.ts`](../../src/lib/takeoff/vectors/surfaces.ts)).
   - La mesure est l'aire du plus petit polygone fermé autour de la surface imprimée
     d'une pièce, × échelle².
   - La géométrie reste la mesure indépendante. Une surface imprimée explicitement
     en sol net peut relever la quantité chiffrée à la valeur supérieure, sous les
     [contrôles de base et d'écart par ligne](quantites-reference-metre.md). Elle
     ne constitue jamais un repli lorsque la mesure manque : une pièce
     sans polygone fermé ni remplissage valable entre les murs (ci-dessous) n'a pas
     d'aire mesurée. Elle est comptée au rapport.
   - Un polygone est fermé par son tracé (h, s, re) ou revient à son premier point, à
     moins de 0,5 pt, sans fermeture explicite. Un contour laissé ouvert (une porte, un
     côté manquant) ne délimite aucune pièce.
   - Une pièce par contour : un polygone qui contient aussi le libellé d'une autre pièce
     (l'enveloppe d'un bâtiment, le cadre de la feuille) n'est pas le contour de la pièce.
   - Un contour sur un calque masqué n'est pas imprimé : il ne délimite aucune pièce.
   - Une pièce sans polygone fermé est remplie entre les murs
     ([`fill.ts`](../../src/lib/takeoff/vectors/fill.ts)) : beaucoup de plans dessinent
     les murs en traits séparés, sans contour fermé autour des pièces.
     - Barrières : les traits des groupes classés mur ou cloison (toute source que la
       lecture retient), et ceux des calques de menuiseries ou d'ouvertures (MENUISERIE,
       PORTE, DOOR, FENÊTRE, WINDOW, au singulier ou au pluriel) : leurs portes et
       fenêtres ferment les baies des murs. Un tel calque le reste quelle que soit la
       classe que Decisions lui propose. Jamais un calque masqué ni un trait quasi
       blanc. Une page sans groupe mur ou cloison n'est pas remplie (une page lue par
       couleurs n'en a que par correspondance ; les questions v2 de Decisions ne proposent
       plus de mur).
     - Portes : un arc de 60 à 120°, de 0,50 à 1,60 m de rayon, dont les points sont à
       égale distance d'un centre (la paumelle), seul autour de ce centre (deux copies
       d'un même arc tracé deux fois n'en font qu'un : mêmes bouts et même milieu ; les
       deux moitiés d'un cercle sont deux arcs), avec un trait qui finit à la
       paumelle (le vantail, un tableau de mur : à moins de 1 pt, ou 5 % du rayon), est
       le battant d'une porte. Il ne fait pas barrière ; ses deux rayons, oui : le
       vantail et la ligne d'ouverture, de la paumelle à l'autre bout de l'arc, le long
       du mur. Le quart de disque du battant reste ainsi à la pièce où la porte s'ouvre.
       Une porte tracée d'un seul trait (paumelle, bout du vantail, arc, autre bout :
       une polyligne exportée) se lit de même. Un arc sans rien à son centre (un angle
       de mur arrondi) reste une barrière. Un cercle d'au plus 1 m de rayon (poteau,
       appareil, aire de rotation) ne fait pas barrière.
     - Grille de cellules de 3,5 cm sur le terrain (au plus 8,4 millions par page, soit
       une feuille A0 à 1 pt ; au-delà de 10 cm par cellule, la page n'est pas remplie).
       Chaque pièce se remplit depuis le centre de sa surface imprimée, ou la cellule libre
       la plus proche à moins de deux hauteurs de texte.
     - Sont de la pièce : les formes fermées intérieures (mobilier, appareils dessinés
       sur un calque de murs) jusqu'à 4 m² chacune, sauf si elles portent la surface
       d'une autre pièce, et les poches fermées derrière une menuiserie qui la borde
       (le battant d'une fenêtre dessiné vers l'intérieur), jusqu'à 4 m² chacune. Une
       poche est prise entière : si une partie atteint la surface imprimée d'une autre
       pièce, le bord de la grille ou 4 m², ce n'en est pas une (jamais ce qui reste de
       la pièce voisine derrière une cloison vitrée). Une poche que bordent les
       menuiseries de deux pièces (une niche entre elles), ou posée sur le sol d'une
       autre pièce, n'est à aucune des deux.
     - Aire : les cellules, plus une demi-cellule le long de chaque bord entre la pièce et
       un trait (un trait passe n'importe où dans ses cellules).
     - Rejetés, comptés au rapport avec leur raison, jamais mesurés : un remplissage qui
       sort des murs (bord de la grille), qui contient la surface imprimée d'une autre pièce
       (une pièce par contour), qui couvre 90 % de la largeur ou de la hauteur de la feuille
       (le long du cadre), ou dont l'aire dépasse 1,5 fois la surface imprimée ou en est
       sous les deux tiers.
     - La surface imprimée ne remplace pas une mesure absente. Son éventuel emploi
       pour relever la quantité chiffrée conserve la géométrie et la référence
       séparément, sous le contrat de TI-680 décrit ci-dessus.
     - Le contour du remplissage (au plus 2 000 points, en coordonnées de page) est la
       géométrie de la pièce, comme un polygone ; l'item dit « remplissage entre murs ».
       Il fait le tour de la pièce et de ses poches (reliées par les cellules de
       menuiserie entre elles), une demi-cellule plus loin, sur les traits, comme l'aire
       les compte : il entoure l'aire mesurée. Il n'a pas de trou : une forme fermée de
       plus de 4 m² laissée hors de l'aire (une gaine) reste à l'intérieur du contour.
   - Le nom de pièce imprimé au-dessus de sa surface se lit dans le repère du texte : une
     page tournée (/Rotate 90) se lit comme dessinée.
   - Dans le métré, chaque pièce mesurée donne un item en m² (l'aire du polygone) et sa
     géométrie : le polygone en mètres depuis le coin haut gauche de la page. Un polygone
     de plus de 2 000 points garde son aire sans son contour, jamais une forme coupée.
7. **Page raster.** Quand des images couvrent au moins 90 % de la page, ses vecteurs
   ne mesurent pas ses réseaux. La lecture niveau C reste la source.
8. **Géométrie enregistrée.** Un item de réseau ou de calorifuge porte tous ses axes.
   Au-delà de 4 000 axes, la longueur devient plusieurs items de même désignation, de
   4 000 axes au plus chacun ; leurs quantités s'additionnent à la longueur mesurée.
   Les items d'un métré restent dans ce que sa revue lit (5 000 géométries, 200 000
   axes ou côtés de polygone) : une page qui dépasserait garde sa lecture sans ses items,
   et la raison est journalisée. Une page garde au plus les 300 pièces de sa lecture.
9. **Confiance des lignes** (TI-749, [`doubts.ts`](../../src/lib/takeoff/vectors/doubts.ts)).
   Chaque total porte ses doutes : diamètre ou matériau non lu, réseau en partie sans
   diamètre, longueur faite de morceaux, tronçons jumeaux, couleur partagée non attribuée,
   et d'autres que la règle ne retient pas. Une longueur et son calorifuge valent 0,9 sans
   doute retenu, 0,5 avec ; une pièce vaut 0,9. Les doutes s'enregistrent sur la ligne
   (`metadata.confidence`). La règle, ses seuils et le compte du banc sont dans
   [les règles fixes du métré](regles-metre.md), section « Confiance élevée fondée sur les
   erreurs observées ».

## Decisions dans le métré

Le worker lit par défaut les plans d’un métré de niveau C.
`MERGEONE_TAKEOFF_VECTORS=0` désactive cette lecture. Avec
`MERGEONE_TAKEOFF_DECISIONS=1`, il classe en plus les groupes restés sans classe. Seul le
forfait ChatGPT local exécute désormais les métrés : le worker les fait classer par le
forfait du créateur (TI-704 option B, plus bas), jamais par Decisions. Le classement par
Decisions décrit ici reste dans
[`worker-server.ts`](../../src/lib/takeoff/vectors/worker-server.ts), sans appelant en
production depuis le retrait du fournisseur serveur.

- Chaque page est lue par mots-clés, ses groupes sont classés (règles, Decisions,
  propagation), puis la page est relue avec les réponses.
- Les appels d'une page partent 8 à la fois au plus, dans leur ordre
  (`GROUP_DECISIONS_CONCURRENCY`), chacun dès que ses images sont dessinées (TI-704) ; le
  dessin de la page a commencé à la fin de son extraction. Le premier appel de la page
  part seul. Le contrôle du métré et le plafond de jetons passent avant
  chaque départ : un appel ne part à côté d'autres que si le plafond tient chacun d'eux,
  chacun compté pour 1,25 fois le plus gros appel déjà vu
  (`GROUP_DECISIONS_BATCH_RESERVE_MARGIN`). Le premier arrêt dans l'ordre des appels décide :
  aucun appel ne part ensuite, ceux déjà partis finissent et les réponses de ceux
  d'après l'arrêt ne sont pas appliquées. La page obtient les mêmes réponses que si
  les appels étaient partis un par un, quel que soit l'ordre où ils reviennent.
  Son résumé compte tous les appels envoyés et leurs jetons, ceux encore en cours à
  l'arrêt compris ; sa latence est le temps passé dans les appels, pas leur somme.
- Plafonds par défaut, modifiables par Thanh :
  - 10 appels de 20 groupes au plus par document et par traitement, sur l'ensemble de
    ses pages (`TAKEOFF_VECTOR_DECISIONS_LIMITS`), et par page même quand des images
    trop lourdes coupent un appel en deux. Au-delà, les groupes restent « à revoir »,
    comptés dans `left_out`, et la page le dit (arrêt « call_limit ») ;
  - un plafond de jetons par traitement, consulté avant chaque appel
    (`TAKEOFF_VECTOR_DECISIONS_MAX_TOKENS`, 400 000 au départ, à recaler sur la passe
    réelle).
- Plusieurs cas arrêtent Decisions pour le reste du traitement, sans nouvel essai :
  - le premier appel en échec ou indisponible ;
  - une erreur avant l'envoi ;
  - le plafond de jetons ;
  - un serveur sans module de dessin.

  Les pages suivantes gardent leur lecture par mots-clés et les classes des règles (même
  couleur, bande, propagation : ni appel ni dessin), leurs autres groupes « à revoir »,
  et disent pourquoi. Une page dont les images n'ont pas pu être dessinées n'arrête que
  cette page.
- Une erreur de Decisions ne fait jamais échouer la page ni le métré. Seul le contrôle
  du métré avant chaque appel l'arrête, comme pour tout appel de fournisseur : le bail
  de traitement, le tenant actif.
- La page enregistrée garde la classe, la source et la confiance de chaque groupe, et la
  proposition d'un groupe laissé « à revoir » (« hors_liste »). Sur
  ses 400 groupes, les groupes classés passent avant les plus longs, pour que les groupes
  de chaque item mesuré restent lisibles.
- Elle garde aussi le nombre de groupes à revoir, compté sur toute la page : les groupes
  visibles (ni masqués, ni quasi blancs), sans candidats de légende, d'au moins 0,1 % de
  la longueur visible, sans classe ou proposés par Decisions sous son seuil.
- Elle garde enfin un résumé Decisions facultatif : versions du prompt et des règles
  (`rules_version`), groupes écartés par le filtre avec leur raison (`filtered`), groupes
  classés par les règles (`ruled` : même couleur, bande, propagation), appels (et en
  échec), réponses, jetons, latence et arrêt. Ni contexte ni image. Les résumés d'avant
  gardent leurs appels dédiés.
- Les lectures d'avant restent valides, sans migration. Une lecture enregistrée avec ces
  champs ne se relit plus avec le code d'avant : pas de retour arrière après le
  déploiement.
- Un item ne nomme parmi ses groupes que ceux qu'il mesure, jamais une proposition sous
  le seuil.
- La revue du métré montre la source de chaque réseau : mots-clés, légende, libellés,
  règles, ou « Decisions 80 % » à la plus faible confiance (écart p1 − p2) de ses groupes. La source est lue sur les
  groupes que l'item nomme, 64 au plus, ceux de Decisions d'abord. La revue montre aussi
  ce qu'a fait Decisions sur la page, la raison d'un arrêt et le nombre de groupes à
  revoir.
- Sans ces options, aucun appel n'est fait : les groupes sans mot-clé restent « à
  revoir ».

### Mode local : le forfait ChatGPT (option B, TI-704)

Un métré lancé avec le forfait ChatGPT local (fournisseur `chatgpt_local`, sur le Mac de
son créateur, là où le forfait est actif : en développement, ou avec
`MERGEONE_CHATGPT_LOCAL=1` hors production, Vercel et CI) lit ses groupes avec le forfait
de son créateur au lieu de Decisions, avec la lecture vectorielle activée (par défaut, ou `MERGEONE_TAKEOFF_VECTORS=1`,
`MERGEONE_TAKEOFF_DECISIONS=1`). Aucune clé serveur, aucune dépense API : le chemin local
que le produit utilise déjà ([`group-local-model.ts`](../../src/lib/takeoff/vectors/group-local-model.ts),
[`group-local-model-server.ts`](../../src/lib/takeoff/vectors/group-local-model-server.ts)).

- Pour les nouveaux jobs, les groupes utilisent le modèle et l’effort du
  profil figés à l’admission, comme la lecture détaillée. Un effort automatique
  est omis de l’appel. Les plafonds de requêtes sont communs.
- Pour les historiques dont le profil n’a pas été figé, le modèle et l’effort mesurés restent `gpt-6.1-sol` et `low`, vérifiés une fois par
  métré dans les modèles du compte. Un compte qui ne les propose pas n'envoie aucune
  demande (arrêt « local_model_unavailable »). Une lecture de la liste qui échoue sans
  réponse du compte (coupure réseau, liste illisible) est refaite une fois, comme le
  renouvellement du jeton qui n'a pas joint OpenAI ; la réponse du compte (modèle absent,
  limite, accès ou renouvellement refusé) est définitive.
- Le profil du métré est figé comme pour le niveau C : avant chaque demande, et avant la
  première lecture du forfait (son jeton et sa liste de modèles), le compte, le modèle
  choisi et l'effort doivent rester ceux du lancement, l'appartenance du créateur au
  tenant est vérifiée (ses images partent vers son forfait), puis le contrôle du métré
  (tenant actif, bail).
- Mêmes candidats, mêmes preuves et mêmes images que Decisions (dessinées une fois par
  page, par 3 processus au plus sur le Mac du créateur, voir Latence ci-dessus), mais
  **aucune règle ne décide avant le modèle** : la même couleur et la bande
  vont dans la preuve comme indices. La bande appliquée avant le modèle faisait perdre le
  sens (32 → 21 exacts).
- 8 groupes par demande (moins quand leurs images passent 10 Mo), les images des blocs de
  légende d'abord, puis celle de chaque groupe dans l'ordre de la liste, en pleine
  définition ; 4 demandes à la fois au plus, chacune dès que ses images sont dessinées,
  le contrôle du métré avant chacune. Les
  candidats d'une page sont demandés dans la limite de 25 demandes par page (200 groupes,
  qui bornent les images d'un dessin) et de 40 par document (`TAKEOFF_VECTOR_LOCAL_LIMITS`) ;
  au-delà, les groupes restants suivent les règles. Aucun plafond par métré : le quota du
  forfait du créateur l'arrête.
- Le modèle écrit sa classe et sa probabilité : un réseau compte **à partir de 0,8**
  (`LOCAL_MODEL_ACCEPTED_PROBABILITY`, source « ChatGPT local »). « inconnu » et
  « hors_liste » ne donnent aucune classe, « hors_liste » avec sa proposition ; la garde
  pâle comme pour Decisions. La réponse se lit groupe par groupe : une probabilité hors de
  [0 ; 1] n'invalide que son groupe.
- Une demande en échec, et un groupe que la réponse oublie ou donne deux fois, laissent
  leurs groupes aux règles (même couleur, bande : source « règles »). La limite du forfait
  ou son débit (429), un accès refusé ou expiré, un autre compte choisi en cours de route
  arrêtent les demandes du métré ; les pages suivantes gardent les classes des règles.
- La page enregistrée dit `takeoff-vector-groups-v2-local` ; la revue écrit « ChatGPT
  local : N demandes » et la probabilité la plus basse d'un réseau. Les jetons sont ceux du
  forfait, comptés dans le résumé, hors du plafond de jetons Decisions.
- Une proposition sous sa probabilité retenue n'est pas une classe : ni mesurée, ni ligne
  de bâti pour le recalage des règles (TI-664), comme une proposition de Decisions sous
  son écart.
- Ordre de déploiement : les arrêts `local_quota`, `local_access` et
  `local_model_unavailable` sont nouveaux dans le schéma strict de la page enregistrée.
  Une version déployée plus ancienne refuse une page qui en porte un (lecture
  vectorielle du métré en erreur, recalcul des règles sans l'échelle de la page). Un
  métré local à lecture vectorielle sur la base partagée attend donc que cette version
  soit déployée.
- Mesuré sur les 8 plans de développement : dans l'essai du 12/11/2026, 32 des 36 réseaux
  exacts [0,75 ; 0,96], aucun non-réseau classé. Au banc du produit (13/11/2026), deux runs
  aux demandes identiques (mêmes jetons) : **30 à 32 exacts**, autant au parent, précision
  100 %, aucun non-réseau classé, 7 à 9 des 61 candidats à revoir, 10 demandes et environ
  141 300 jetons du forfait. Les réponses du forfait ne sont donc pas tout à fait stables
  d'un run à l'autre : deux réseaux d'un plan ont reçu une autre réponse au second.
- Latence : chaque demande prend environ 10 s (jusqu'à 16 s), et les 3 à 4 demandes d'une
  page chargée partent ensemble, chacune dès que ses images sont dessinées. Avant le
  dessin au fil de l'eau (TI-704), la page la plus lente prenait 29,7 à 33,6 s, dont 20,6 à
  24,1 s pour ses groupes (dessin d'environ 13 s, puis les demandes). Mesuré le 13/11/2026 au banc, à une charge de
  2,7 à 4 sur le Mac mini, sur les mêmes demandes octet pour octet : 13,4 à 15,0 s pour les
  groupes des deux pages les plus lentes (22,2 à 24,1 s avant), 18,1 à 18,7 s pour la page
  entière ; les demandes en font l'essentiel. Le score par groupe varie d'un run à l'autre
  autant avant qu'après (27 à 32 exacts, aucun non-réseau classé) : c'est le forfait qui
  répond autrement. La colonne « Latence » du score par groupe additionne les demandes.
- Decisions (option A), même jour : 7,6 à 8,5 s pour les groupes de la page la plus lente
  (8,5 à 13,8 s avant, selon la latence de l'appel), 12,0 à 12,9 s pour la page entière ;
  29 réseaux sur 36 au parent, aucun non-réseau classé, les mêmes jetons.
- Au banc : `--group-model local` (avec `TAKEOFF_BENCH_CHATGPT_OWNER`, lancé depuis le
  dossier du magasin ChatGPT local et `TSX_TSCONFIG_PATH`), sans `--max-decisions-tokens`,
  avec la même limite de demandes par document que le worker.

## Decisions au banc

Sans option, le banc vectoriel ne lit que les mots-clés et n'appelle aucun modèle.
Avec `--max-decisions-tokens <n>`, il classe les groupes restants par Decisions, sous ce
plafond de jetons pour tout le run :

- il faut `TAKEOFF_BENCH_CHATGPT_OWNER` (le tenant des appels), et, injectés seuls,
  `MERGEONE_OPENAI_DECISIONS=1` et `OPENAI_DECISIONS_API_KEY`. La clé n'est jamais
  enregistrée ;
- chaque page est lue par mots-clés, classée, puis relue avec les réponses ;
- si Decisions est indisponible, aucune page n'est lue. Un appel en échec ou un refus du
  plafond arrête le run : il est incomplet, les pages suivantes ne sont pas lues, et le
  script sort avec le code 2 ;
- le rapport donne, par document, les appels, les jetons, les latences p50 / p95 des
  appels et des dessins (l'analyse de la page, puis chaque image), les classes des
  règles, de Decisions au seuil, sous le seuil et à revoir, le plafond et l'arrêt ;
  `report.json` garde la réponse de chaque groupe (alias, groupe, classe, confiance,
  statut, appel ou règle, proposition).
  Ses règles (`rules.vector.decisions.concurrency`) disent combien d'appels partaient
  à la fois : la durée d'une page n'est comparable qu'à concurrence égale.

Avec ou sans Decisions, `report.json` garde pour chaque page les candidats de la lecture
par mots-clés : les groupes envoyés, et ceux écartés avec leur raison.

Le score au devis ne juge pas la classe des groupes : sur les plans de développement,
même une classe parfaite de chaque candidat ne gagne aucune clé. `--group-truth <dossier>`
(TI-704) note donc chaque groupe contre une vérité privée, hors du jeu
([`group-score.ts`](../../src/lib/takeoff/bench/group-score.ts)) :

- le dossier contient des fichiers `<id du document>.json` au schéma de `truth/groups`,
  vérifiés comme eux. Il est refusé dans le jeu : là, le banc le lirait comme les
  correspondances de l'utilisateur et l'empreinte du jeu changerait. Il n'est jamais
  appliqué ; le rapport garde l'empreinte de ses fichiers, jamais leur contenu ;
- par document et au total : réseaux trouvés avec la classe exacte et au niveau parent
  (HW pour HW-S), réseaux proposés sous le seuil, réseaux répondus « autre », non-réseaux pris
  pour un réseau, groupes laissés « à revoir » (sans classe, ou réponse Decisions sous
  le seuil), candidats retenus et écartés (un réseau écarté est perdu pour Decisions),
  précision des réseaux classés. Un groupe d'une page en échec, ou d'un document qu'une
  passe n'a pas atteint, est « non lu » ;
- par tranche de confiance des réponses Decisions : propositions de réseau, exactes, au
  niveau parent, sur des non-réseaux, et précision ;
- la barrière « aucune classe réseau fausse » (version 2) : les classes réseau que la
  mesure prend sur un non-réseau, ou dans une autre famille que la vérité ;
- le coût du run sur toutes ses pages : appels, jetons et latence par page.

Un groupe dont la classe repose sur une convention provisoire se note à part : voir
« Attentes en convention provisoire » dans la section suivante.

## Labo : écran Vecteurs et « classe de calque »

Le labo métré (`/dashboard/admin/takeoff/lab/vectors`, [guide](../testing/takeoff-lab.md))
montre la lecture d'une page d'un document du labo, sans rien écrire dans la base ni dans
le dataset :

- la page est extraite et lue par mots-clés, comme au banc. Chaque groupe de tracés (un
  calque, sinon une couleur) a sa classe, sa source (mots-clés, légende, libellés,
  Decisions…), sa confiance, la devinette des mots-clés seuls, sa longueur et ses
  segments. Le plan montre les groupes cochés ; Alt-clic sur une case n'affiche que ce
  groupe. Au plus 20 000 segments par page sont dessinés, les plus longs groupes d'abord ;
  un groupe coupé le dit ;
- « Classer avec Decisions » lance la tâche « classe de calque » : un appel
  `classifyVectorGroups` sur la page, sous le plafond `TAKEOFF_LAB_DECISIONS_MAX_TOKENS`
  demandé avant chaque appel. Les images sont rendues par le serveur. Le premier appel en
  échec arrête l'essai, sans relance. L'essai enregistre la somme des jetons, chaque
  réponse normalisée et un élément par groupe classé (par les règles ou par Decisions),
  jugé dans les verdicts comme toute réponse ;
- la page est relue avec les réponses de cet essai : un réseau Decisions n'est mesuré qu'à
  un écart de 0,5 ou plus, une classe des règles toujours ; un groupe « hors_liste » reste
  « à revoir » avec sa proposition ;
- la version du prompt est `takeoff-vector-groups-v2+<sha256>` du modèle des questions
  (message développeur, mots et choix, alias « groupe_NN ») : deux documents gardent la
  même version ;
- « Copier la sélection » donne le JSON `truth/groups` des groupes cochés (`{ page, group,
  class }`) : une personne écrit la vérité hors du labo.

## Score au banc

Le banc note les items vectoriels avec le scoreur du niveau C (TI-660).

Depuis la version 3 du score, un item EU ou EV compte sur une clé EUV, et un départ ou
un retour sur sa clé confondue (CHW, HW, GLY, HRC, CW). Cela ne vaut que si le
périmètre chiffre le parent et jamais le membre, dans ce matériau. Un item qui hésite
entre deux membres d'un même parent se lit comme ce parent. RECS ne compte jamais
sur ECS.

Depuis la version 4, un tel item garde les contrôles de ses autres attributs : un DN
inconnu ou deux DN le laissent illisible, comme tout item.

La comparaison avec la baseline niveau C ne totalise que les périmètres notés par les
deux runs à chaque passe. Une page raster que la baseline n'a pas lue fait échouer la
page : son périmètre n'est pas noté. La baseline a lu une page quand un de ses appels
réussis la couvre et qu'aucun appel en échec ne la couvre. Une baseline lancée sur une
partie des pages (`--pages`, `--pages-from`) doit en plus compter la page parmi ses
pages lues : lues dans un même appel, les pages 1 et 3 ne disent rien de la page 2. Un
rapport de tri dont les pages gardées ne montent pas strictement (désordre, doublon, page
au-delà du document) est refusé : un appel n'est rendu que par sa première et sa dernière
page.

Un item de la baseline appartient à sa page (`source_page`). Sans elle (le champ est
facultatif), il appartient à la page que ses appels ont lue (`item_chunks`), parmi les
pages lues : il n'est jamais recopié sur chaque page raster. Si ses appels ont lu
plusieurs pages, on ne sait pas de laquelle il vient : ces pages ne sont pas lues,
plutôt que de lui en donner une.

**Tranches vecteur et raster** (TI-678, décision Q8 du 5 nov.). Elles sont ajoutées
après lecture des résultats de la réserve v1 et le rapport le dit. Le chiffre global,
calculé comme avant, reste le chiffre de tête.

- Un plan est dans la tranche de ses pages dans le run vectoriel : « vecteur » si aucune
  n'est raster, « raster » si toutes le sont. Un plan aux pages mêlées, ou dont les
  passes ne s'accordent pas, n'est dans aucune tranche et le rapport le nomme. Un plan
  dont une page a échoué n'est pas noté : il est déjà hors des totaux.
- Par tranche, longueurs et surfaces à part, sur les mêmes plans que les totaux :
  - la **couverture**, part des clés notées qui ont été lues, dans ou hors tolérance ;
  - l'**erreur médiane des clés lues**, sans les clés manquées ; rien si aucune n'est lue ;
  - les clés dans la tolérance.
- Par tranche encore, un seul chiffre pour tous les types de clés : les **erreurs
  silencieuses**, clés à haute confiance en erreur, quand le run a classé ses lignes.
- **Abstention.** Une page raster est confiée à un humain. Sur la tranche raster, la
  lecture vectorielle ne lit donc rien : ses clés sont comptées, jamais réussies. Les
  lignes que le run y recopie de la baseline sont la lecture de la baseline, montrée à
  côté.
- **Intervalle par plan.** Le rapport donne le plan le plus bas et le plus haut de la
  tranche, chaque plan étant la médiane de ses passes. Une tranche d'un seul plan n'a
  pas d'intervalle.
- Le critère des longueurs (part strictement plus haute, erreur strictement plus basse,
  une clé manquée comptant 100 %) est aussi calculé sur la tranche vecteur. Il n'a pas
  de verdict sur une abstention.

**Comptages** (TI-676). La comparaison et les tranches ont une colonne des comptages
pour chaque run, à côté des longueurs et des surfaces. C'est une mesure, sans verdict :
aucun autre chiffre du rapport n'en dépend, et le score ne change pas.

- Les clés comptées sont les clés de comptage notées : unité « u » (u, pce, pièce),
  observables, non ambiguës. Une clé chiffrée « ens » reste hors score.
- Pour chaque clé, quatre états :
  - lue : au moins un item est rattaché à la clé ;
  - exacte : lue, et exacte au score (u exact) ;
  - à ±1 : lue, à une unité près de la vérité, les exactes comprises ;
  - manquée : aucun item. Une clé attendue à 0 qu'aucun item ne lit est manquée ici,
    même si le score la dit juste.
- En trop : les clés de comptage lues que la vérité n'a pas. Une clé lue avec un autre
  DN compte ici, et sa clé de la vérité compte comme manquée. Les lignes illisibles n'y
  sont pas : leur clé n'est pas connue.
- Chaque chiffre est la médiane des passes. Les totaux portent sur les mêmes plans que
  les longueurs. Sur la tranche raster, la lecture vectorielle s'abstient.
- `report.md` imprime des nombres de clés, jamais une quantité du devis ni d'une lecture.
- Sur les 8 plans de développement (13/11/2026), 28 clés sont notées. Les vecteurs en
  lisent 0. La baseline niveau C en trouve 1 exacte et en donne 5 en trop.

**Longueurs jugées à la mesure au trait** (TI-662, décision du 11 nov.). Un devis peut
compter plus de tuyau que le plan n'en trace : chutes vers les appareils, majorations,
arrondi de chaque tronçon. Une lecture qui suit le dessin reste alors en dessous du
devis, même quand elle lit juste. Le jugement est ajouté après lecture des résultats de
la réserve v1, et le rapport le dit. Les chiffres jugés au devis ne changent pas.

- **La mesure.** Une personne mesure le plan à la main, le long de l'axe du tuyau
  dessiné, en plan seulement, sans chute, sans majoration et sans arrondi. La consigne
  est de mesurer sans regarder les quantités du devis ni la lecture ; le banc ne peut
  pas le vérifier. Les clés à mesurer viennent de la vérité, donc du devis : la mesure
  dit combien le plan trace de chaque ligne du devis, pas ce que le plan trace en plus.
- **Le fichier.** `truth/measured/<id>.json` du jeu privé porte une ligne par longueur
  notée du plan (zone, niveau, réseau, matériau, diamètre), avec sa longueur en mètres.
  Une ligne que la personne n'a pas pu suivre sur le plan reste sans longueur (`null`),
  jamais à 0 : sa clé reste jugée au devis.
- **Le contrôle.** `takeoff:bench:check` construit les clés comme le score. Il refuse :
  - une mesure qui ne porte pas le nom de son plan, ou d'un plan sans binaire, que le
    banc ne lit jamais ;
  - une ligne qui n'est pas une longueur notée du plan : faute de frappe, comptage,
    calorifuge au m², ligne hors score (non observable, observable en partie, ambiguë) ;
  - une mesure qui oublie une longueur notée du plan : le jugement porterait sinon sur
    les clés que quelqu'un a choisi de mesurer ;
  - la mesure d'un plan dont la vérité couvre plusieurs plans (voir plus bas).
- **Le jugement.** La longueur lue par chaque run est comparée à la mesure au lieu du
  devis, à 10 % de la mesure. Une clé manquée compte 100 %. Seules les clés mesurées
  sont comptées, des deux côtés, et le rapport les rapporte aux longueurs notées des
  plans jugés. Le critère des longueurs y est calculé comme ailleurs.
- **Plans jugés.** Seuls les plans de la tranche vecteur, notés par les deux runs à
  chaque passe. Sur un plan raster ou mixte, le run vectoriel porte les lignes de la
  baseline : les juger compterait la lecture de la baseline comme celle des vecteurs.
  Un plan mesuré qui n'est pas jugé est nommé dans le rapport, avec sa raison : vérité
  de plusieurs plans, plan non noté par les deux runs à chaque passe ou non lancé, plan
  raster ou mixte, aucune longueur mesurée.
- **Vérité de plusieurs plans.** Une mesure est celle d'un plan, et se juge sur la
  vérité de ce plan seul. Une vérité de niveau ou de lot a des clés qu'un plan ne trace
  qu'en partie, ou pas du tout : elle reste jugée au devis.
- **Écart du devis.** Le rapport donne la médiane de (devis − mesure) / mesure sur les
  clés mesurées : c'est ce que le jugement au devis demande à une lecture au-delà du
  dessin. Il est négatif quand le devis compte moins que le dessin.
- **Trace.** `report.json` garde, par plan jugé et par clé, le devis, la mesure et la
  lecture de chaque run à chaque passe, ainsi que les longueurs notées restées sans
  mesure. `report.md` n'imprime que des parts et des écarts, jamais une quantité.

**Attentes en convention provisoire** (TI-748, décision D48 du journal ; score v6,
score par groupe v2). Une partie de la vérité repose sur des conventions que le client
n'a pas encore validées : l'eau mitigée « E-M. » rattachée à l'ECS, les branches HRW
pâles rattachées à HRC, WTS et WTR hors des réseaux à métrer. Une réponse qui contredit
seulement une telle attente n'est pas une faute de lecture.

- **Le statut.** Chaque ligne de `truth/<id>.json` et chaque groupe de `truth/groups`
  (ou du dossier `--group-truth`) peut porter un champ `validation` facultatif, avec
  `status` et `labeled_by` :
  - `à valider` : étiqueté, pas encore validé ;
  - `validé` : `validated_by` l'a validé le `validated_on` ;
  - `convention provisoire` : `convention` dit la convention en une phrase, `awaits`
    où elle attend sa décision (« TI-702, point 5 »), et `admits` les réponses qu'elle
    admet. Ce sont l'attente elle-même (la classe du groupe, la quantité de la ligne),
    l'abstention « à revoir », et au plus une autre lecture en débat : une classe, ou
    la quantité de la ligne sous cette lecture.

  `takeoff:bench:check` refuse un statut incomplet, une liste qui oublie l'attente ou
  l'abstention, une seconde autre lecture et une classe inconnue. Il refuse aussi une
  autre lecture que le score ne distingue pas de l'attente : une classe de la même
  famille de réseau, ou une quantité dans la tolérance de celle de la ligne. Il compte
  les statuts. Un fichier sans statut reste valide et se note comme avant.
- **Les groupes.** Une réponse admise sort de tous les chiffres du score par groupe :
  réseaux, trouvés, à revoir, tranches de confiance et barrière. Elle se compte à part,
  par document et par point en attente, en trois cases :
  - conforme à la classe provisoire (un réseau au niveau de la famille) ;
  - abstention : sans classe, « hors liste », ou proposition sous le seuil ;
  - autre lecture.

  Toute autre réponse est jugée comme pour tout groupe, un groupe non lu compris. Une
  famille fausse sous toutes les lectures reste dans la barrière : en P1, l'EU ou
  l'EUV acceptés sur la conduite « E-M. » restent des fautes, quelle que soit la
  réponse du client.
- **Les clés.** Une clé dont une ligne est en convention provisoire est hors score
  (raison `provisional`) quand la lecture donne une réponse admise. Ses items ne sont
  ni appariés ni faux positifs. Trois réponses sont admises :
  - la quantité provisoire, dans la tolérance ;
  - l'autre lecture : la somme de la clé avec la quantité de chaque ligne sous cette
    lecture, lue par au moins un item ;
  - l'abstention : rien n'est lu, et rien ne peut être la clé. Aucun groupe n'est
    apparié à la clé, et aucun item illisible ne peut l'être, même sous l'autre
    lecture.

  Une clé lue hors tolérance sous toutes les lectures reste hors tolérance. Une clé
  manquée reste manquée quand un groupe d'un autre réseau, d'un autre DN ou d'une
  autre unité lui est apparié, ou quand un item illisible peut l'être. Les compteurs
  `provisional` du rapport donnent les clés concernées, chaque réponse admise et les
  non admises, notées comme les autres.
- **Les comparaisons.** La comparaison avec la référence niveau C, les tranches, les
  comptages et le jugement à la mesure laissent de côté toute clé en convention
  provisoire, des deux côtés et à chaque passe. Une telle clé sort du score là où sa
  réponse est admise et reste notée ailleurs : sans cela, deux côtés ou deux passes ne
  compteraient pas les mêmes clés. Le score de chaque run garde ses réponses non
  admises.
- **Portée.** La règle vaut pour les campagnes déclarées après sa fusion. P1 et Q2
  gardent leur déclaration et leurs rapports publiés ne sont pas recalculés. L'attente
  redevient une ligne ordinaire quand le client valide la convention. Elle est
  corrigée s'il la refuse. Dans `report.md`, le score par groupe imprime des nombres
  et le point en attente, jamais la convention ni une classe. Le tableau des clés
  garde le libellé habituel de chaque clé, suivi de sa réponse.

## Règles fixes (L5)

Les règles fixes qui lisent cette lecture (DN × réseau, doublons Z1/Z2 et recalage,
aires, pièces, quantités à saisir) sont décrites dans [regles-metre.md](regles-metre.md).

## Banc de comptage par repères

Le banc compare des méthodes sur les mêmes plans fictifs. Chaque occurrence
installée y a une position de référence. Les symboles de légende et de détail
sont des zones négatives, même s'ils ressemblent à des occurrences installées.

Depuis la racine du dépôt, avec les dépendances installées et la version de
Node de `.nvmrc` :

```sh
mkdir -p outputs
mise exec node@$(cat .nvmrc) -- node --conditions=react-server --import tsx \
  scripts/run-takeoff-count-pins-bench.ts --methods label,all-deterministic \
  > outputs/count-pins-receipt.json
```

Sans `--methods`, le reçu compare les libellés, les répétitions sans attribution,
un ou deux exemples par famille et par page, le rattachement aux conduites avec
ou sans exemples et les fusions. `tile-replay` joue des réponses de tuiles
écrites pour les fictions. `fusion-with-replay` les combine avec la lecture
déterministe. Le programme fonctionne hors ligne et le reçu indique zéro
appel et zéro revue humaine. `--help` liste les méthodes et `--seed` permet
de choisir la graine (676 par défaut). Le reçu identifie le commit, l'état
du worktree, Node, PDF.js, la configuration et les empreintes des PDF et
annotations. Le CLI vérifie le checkout qui contient son script, avec tous
les fichiers non suivis et sans les variables Git héritées. L'option
`--allow-dirty` autorise une mesure de travail et inscrit
`reproducible: false` dans son reçu. Voir le [code du banc](../../src/lib/takeoff/bench/count-pins/).

Tout repère dans une zone négative, bord compris, compte comme faux positif
et est exclu de l'appariement. Chaque côté de la zone est élargi de
`1e-6` point pour absorber l'arrondi de projection. Le score forme le plus
grand nombre de paires à une distance maximale de 4 points, puis minimise
leur distance totale sans tolérance d'arrondi sur la somme. À égalité,
aucun crédit typé pour une paire qui ne figure pas dans tous les appariements
optimaux. Une paire doit appartenir au même plan, à la même génération
d'octets et à la même page originale. Les positions sont mesurées
à l'échelle 1, origine en haut à gauche de la CropBox visible après rotation
et prise en compte de UserUnit. Le score juge ensuite chaque paire sur
trois axes :

- **Dessin** — un repère au bon endroit.
- **Poste** — le bon identifiant dans la liste. La liste fictive a une seule
  entrée par famille. Un lecteur qui ne fournit que la famille doit s'abstenir
  si plusieurs postes restent compatibles.
- **Poste et DN** — le bon poste et le diamètre nominal lorsqu'il est requis.

Un mauvais poste ou DN émis peut créer à la fois un faux positif et un faux
négatif. Une abstention sur l'attribut retire la prédiction du dénominateur de
sa précision et réduit son rappel. Une précision sans prédiction est
indéfinie. Deux DN intervertis peuvent donner deux quantités exactes et
aucun repère correctement typé. Le reçu indique les quantités par poste sur
la totalité d'un dossier et les scores spatiaux par page, dossier, poste,
support et densité. Par famille, y compris sur la ligne sans attribution,
chaque chiffre de dessin est le moins favorable à la méthode parmi tous les
appariements optimaux : les vrais positifs sont le plus petit nombre
d'occurrences de la famille appariées, les faux positifs le plus grand nombre
de ses repères laissés sans paire. Ces chiffres sont exacts même à égalité
entre appariements optimaux, comme les décomptes par page. Les repères de
famille inconnue qui peuvent
rester sans paire figurent sur la ligne sans attribution. Ils rendent la
précision indéterminée pour les familles à portée ou pour toutes les
familles en l'absence de référence proche.

Pour le score hors exemples, chaque repère est attribué à la vérité terrain
la plus proche dans le rayon. En cas d'égalité, l'exemple fourni prime.
Pour un exemple fourni, un seul écho est écarté du score hors exemples.
Chaque écho supplémentaire compte comme doublon et faux positif sur les
trois axes, indépendamment de sa famille ou de son DN.
Les repères les plus proches d'une occurrence indépendante suivent
l'appariement habituel. Le reçu compte les exemples fournis et les échos
en double. Le temps de préparation des exemples n'est pas mesuré.

Les scans sans calque sont des abstentions pour les méthodes vectorielles.
Leurs occurrences restent dans le dénominateur du rappel. Une portée de
quantité incomplètement lue laisse l'exactitude indéterminée pour tous ses
postes, y compris ceux sans occurrence attendue. Chaque enregistrement de
tuile doit correspondre au plan, à la génération et à la page originale. Le
rejeu attribue un seul propriétaire à chaque centre dans le recouvrement.
Une réponse absente, invalide ou tronquée laisse la page non évaluée pour le
rejeu et pour sa fusion. Le reçu donne la couverture et les scores des pages
évaluées et des pages communes. Sur les pages que les deux lecteurs ont
terminées, il indique les accords à 4 points pour le même poste et le même DN
émis, ainsi que les positions propres à chaque lecteur. Quand un groupe
contient une paire sans DN émis, `agreement: "poste-only"` indique un accord
sur le poste seul. Les plans vides, les
légendes, les détails et les doublons restent visibles dans le reçu.

Le worker réutilise les lecteurs déterministes du banc sans exemple fourni, le
découpage par tuiles, la restitution de leurs coordonnées et la fusion. Les cadres
de légende et de schéma reconnus, et les premières lignes d’échantillons sous un
titre « Légende » ou « Détail type », sont exclus des propositions. Sur un scan,
le lecteur par tuiles reçoit la même consigne. Un détail dessiné sans titre ni
cadre identifiable peut encore être proposé. Le membre peut le retirer avec le
motif « Légende ou détail ».

Pour qualifier une famille sur des documents réels, il faut des dossiers
indépendants réservés et des zones intégralement vérifiées par un métreur,
y compris des zones vides. L'exactitude d'un poste entier exige la vérification
de toute sa portée. Les totaux de référence seuls ne permettent pas de
mesurer la précision ou le rappel des repères. L'accord de deux lecteurs
ne remplace pas une vérification indépendante.

## Compter à partir d'une légende vectorielle

`npm run takeoff:count-symbols -- --pdf plan.pdf --examples legende.json`
lit une page avec les petites formes remplies et les traits existants. Le
fichier de légende indique `page` (numéro à partir de 1), puis `legend_boxes`
(code d'organe et rectangle `[x0, y0, x1, y1]` en points, depuis le coin
supérieur gauche). `legend_regions` peut exclure d'autres panneaux. Les
exemplaires de légende sont exclus des quantités. Deux familles compatibles
avec un même symbole sont signalées comme ambiguës pour validation. Le motif
`interacting_fill_contours` indique que des contours d’une même opération de
remplissage se recouvrent ou partagent un côté et que la silhouette d’origine
ne peut pas être confirmée. Pour un contour qui se croise, la règle de
remplissage fait partie de la forme comparée.

La méthode s'essaie sur la vanne d'arrêt, le compteur, le circulateur, le
siphon de sol, le tampon de visite et le regard de visite. Elle conserve
les propositions sous forme de coordonnées et de comptages à vérifier. Les
longueurs continuent à être mesurées à partir des tracés. Le compteur
vectoriel s’abstient sur les pages raster.

Pour comparer les quantités au métré de référence, passer
`--symbol-examples <json>` au banc `--pipeline vector`. Le fichier contient
un objet qui associe l’identifiant d’un plan du manifeste à la liste de ses
exemples par page. Les comptages alimentent les lignes en unité du rapport
et la comparaison par tranche. Ni le code ni le rapport ne retiennent une
proposition ambiguë comme quantité, et aucune ligne n’est présélectionnée
dans le chiffrage. Le rapport enregistre l’empreinte des exemples.
Si la lecture des symboles échoue, les familles demandées sur la page sont
hors score là où cette page peut contribuer. Les longueurs et les autres
familles restent évaluées.

Le banc accepte un manifeste portant `reserve_version: 2` si les PDF de
réserve déclarent `reserve_stratum` et comprennent au moins cinq plans
`raster` et un plan `vector`. Le contrôle vérifie les pages avec le même
classement que le banc, refuse les copies et exige une longueur de référence
exploitable sur chaque plan réservé. Les empreintes des fichiers et leurs métrés
au trait sont fixés avant l'exécution. Les résultats d'un jeu synthétique
caractérisent les cas qu'il contient.

## Plans fictifs à vérité calculée

Le dépôt porte un jeu de développement de dix planches de plomberie fictives
([guide](../testing/takeoff-fictional-plans.md), TI-747). Chaque longueur
attendue y sort du générateur : la somme des segments d'axe, prise avant le
rendu du PDF. Chaque planche reprend les conduites d'une planche témoin que la
lecture rend au centimètre et change une seule chose : barre d'échelle graduée,
conduite en contour et remplissage, tirets, deux échelles, réseau hors liste,
leurres, légende à échantillon avant le libellé, bouclage de la même teinte,
calques. Une longueur fausse y nomme donc sa cause.

- Le jeu se lit au banc comme tout autre :
  `npm run takeoff:bench -- --pipeline vector --dataset docs/test-fixtures/takeoff-fictional-plans --docs all --out <run>`.
- Les cas que la lecture réussit sont gardés par
  [`reading.test.ts`](../../src/lib/takeoff/bench/fictional-plans/reading.test.ts).
  Les cas en échec ont chacun leur ticket, listé dans le guide.
- Il sert au développement. Un rejugement à l'aveugle prend un tirage neuf du
  même générateur, avec une graine gardée hors du dépôt.
