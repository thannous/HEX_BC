# Mesure à la main sur le plan

Le métré automatique peut laisser un poste sans quantité (« Incertain », « Non
trouvé »). Le chiffreur mesure alors lui-même, sur la copie exacte du plan que la
lecture a scellée, ce qui manque. Sans lecture (analyses en échec), il mesure
sur la copie que la préparation confirmée nomme, avec son empreinte et les pages
comptées à la confirmation. L'outil sert les postes dont l'unité attendue est une
longueur métrique (m, ml, cm, mm ou km), mesurés en longueurs, et les postes en
m², mesurés en surfaces (« Un poste en m² », plus bas). Un poste en « Ft » est un
forfait, pas des pieds : il n'a pas l'outil. Les pièces se comptent déjà par les
repères (« Ajouter un repère »).

## Les outils

On les trouve à trois endroits, chacun nommé en toutes lettres :

- dans le panneau « Poste sélectionné » d'un poste sans quantité retenue, le bloc « Mesurer à
  la main » nomme les deux gestes du poste, une phrase chacun, et les lance ;
- dans la barre d'outils du plan, l'ensemble « Mesure à la main », à part du zoom :
  « Tracer », « Suivre un trait » (« Remplir » sur un poste en m²), « Mesures »
  (l'icône seule sur un téléphone) ;
- dans le panneau « Mesures à la main », une page encore sans tracé montre les
  mêmes deux gestes.
- [« Tracer puis choisir »](tracer-puis-choisir.md) : tracer puis choisir le poste.
- « Couleur du réseau », sous les outils du poste : dire quelle couleur du plan
  dessine son réseau (plus bas).
- [« Forme »](formes-sur-le-plan.md) : un cercle, un losange ou un rectangle qui repère
  ce qu'il reste à mesurer ou à créer comme poste.

Lorsque le tracé ou un autre outil du plan n'est pas utilisable sur le poste ou la copie affichée (unité incompatible, poste pas encore lu sur ce plan et plan non confirmé dans la préparation, lecture antérieure, métré envoyé en devis, rôle en lecture seule, plan indisponible ou page illisible), l'icône reste visible et grisée dans la colonne de gauche ou la barre d'outils : sa raison apparaît dans son infobulle au survol ou au focus clavier, et s'affiche à l'écran au clic ou au toucher sur bureau comme sur tablette.

Les gestes :

- **Tracer une longueur** (touche L) : chaque tape pose un point ; la valeur du
  tracé en cours suit la pointe. Toucher le dernier point, « Terminer » ou Entrée
  l'enregistre (deux points au moins) ; « Annuler le dernier point », Ctrl ou ⌘ + Z
  ou Retour arrière reprend le dernier point ; Échap annule le tracé, puis quitte
  l'outil. Quand « Accrocher aux traits du plan » est coché, un point s'accroche au
  trait imprimé le plus proche, à 6 pixels d'écran, et un repère dit où : un carré
  sur une extrémité, un anneau sur un embranchement, un losange sur un angle, un
  point sur le trait ; la carte de l'outil le dit aussi en mots.
- **Suivre un trait du plan** (touche U) : une tape sur un trait imprimé le
  sélectionne : en tirets dans la couleur de l'outil, le trait imprimé visible
  entre eux, sa valeur dite. Une seconde tape dessus, ou « Prendre ce parcours », le prend. Une
  tape plus loin sur le même réseau sélectionne le chemin entre les deux tapes ;
  « Autre chemin » montre les autres chemins proches. Quand plusieurs traits sont
  sous la tape, « Trait suivant » (ou Tab) passe au suivant. Sur un tuyau dessiné
  par ses deux bords, l'axe est pris d'office et « Prendre le bord » donne le bord.
  « Tous les traits de ce style » sélectionne chaque parcours dessiné avec le même
  stylo : leur nombre et leur total sont dits avant de les prendre, chacun comme un
  tracé à lui, et un seul « Annuler » les retire tous. Un parcours déjà pris pour
  ce poste sur la page n'est pas repris : « Ce parcours est déjà mesuré pour ce
  poste. », et son tracé est montré. Un autre poste peut le prendre. Un parcours,
  un axe ou un chemin de plus de 1 000 sommets est simplifié pour tenir dans un
  tracé, sans perdre plus de 1 % de sa longueur. Quand aucune simplification n'y
  parvient (un zigzag de petits traits), il n'est ni sélectionné, ni raccourci, ni
  coupé : « Ce trait est trop détaillé pour être suivi d’un clic : tracez
  par-dessus. » « Tous les traits de ce style » le laisse de côté et dit combien.
- **Mesures à la main** ouvre le panneau : l'échelle de la page, les tracés du
  poste sur la page, les autres pages qui en portent, le total du poste sur ce
  plan et « Retenir ».

Un tracé enregistré se choisit d'une tape sur le plan (outil éteint) : sa valeur
et « Retirer » s'affichent à côté. Retirer un tracé demande confirmation ; le
message qui suit offre « Rétablir ».

## Couleur, épaisseur et type de trait

Un clic droit sur « Tracer », « Suivre un trait » ou « Remplir » (appui long sur
tablette, Maj + F10 au clavier) ouvre le trait de cet outil : couleur (bleu par
défaut, orange, rouge, vert, marine), épaisseur (fine, moyenne, épaisse), type
(continu, tirets, pointillés) et « Rétablir le trait par défaut ». Chaque outil a
le sien ; celui de « Tracer » vaut pour « Tracer puis choisir ». Il s'applique aux
tracés déjà posés comme aux nouveaux, selon l'outil qui les a produits. C'est une
préférence d'affichage du membre sur cet appareil : rien n'est enregistré sur le
tracé, chaque membre voit son propre réglage.

## Postes compatibles

En tête de la « Liste des postes », « Postes compatibles » range les postes
chargés où va ce que l'on pointe (trait suivi, tracé en cours, libellé
touché), d'après les libellés voisins, la désignation puis les
sections du poste. Un poste est proposé si réseau, diamètre ou matériau concorde
et si aucun critère lu des deux côtés ne diffère : réseau (EU n'est pas EV),
diamètre (DN et Ø d'un tube), matériau, unité (un trait va en m), niveau et
zone, chacun à part.

Chaque poste dit pourquoi (« EU Ø100 · PVC · ml ») et s'ouvre par son
bouton sur la même page avec le même trait (son bord s'il est choisi) ou le
tracé en cours, sans rien prendre ; un chemin ou un style se resélectionne dans
le poste. Le premier est présélectionné (O) s'il est seul ou devance le
suivant, et si deux critères concordent : réseau, diamètre, matériau. Le choix
reste jusqu'à « Effacer » ; une page illisible le dit.

## Un poste en m²

Mêmes règles, avec ces différences :

- **Tracer une surface** (touche L) tient la place de « Tracer une longueur » :
  chaque tape pose un point du contour. Une tape sur le premier point ou sur le
  dernier, « Terminer » ou Entrée ferme le contour et l'enregistre, à partir de
  trois points. La valeur en m² suit la pointe dès qu'il y a une surface à lire.
- Un contour qui se croise ou sans aire n'est pas envoyé : l'écran dit la phrase
  du contrat et garde le tracé en cours, pour reprendre le dernier point.
- « Suivre un trait du plan » n'est pas offert : un parcours n'est pas une surface.
  « Remplir une zone » (plus bas) le remplace.
- Une surface enregistrée se choisit d'une tape sur son bord, avec la tolérance
  d'une longueur, ou sur l'étiquette de sa valeur. Son intérieur ne prend aucune
  tape : un repère, un symbole imprimé ou un glissé du plan y répondent comme
  sans surface.
- Au clavier, Espace là où un point est déjà posé suit la règle d'une tape sur ce
  point (fermer, finir, ou la phrase des trois points) et ne pose rien ; cela vaut
  aussi pour une longueur.
- Si l'unité du poste change de mesure pendant un tracé, le tracé en cours est
  abandonné et l'outil s'éteint.
- Le total et « Retenir » se lisent en m². Une saisie en mètres ne correspond
  jamais à un total en m², à chiffre égal.
- L'échelle du cartouche qu'aucune cote ne contrôle vaut pour une surface, pas
  pour une longueur (règle du métré vectoriel) : une même page peut demander
  « Poser l'échelle » à un poste en m et pas à un poste en m².

L'unité d'un poste peut changer en revue, et la route des tracés accepte les deux
sortes pour tout poste. Un tracé qui n'est pas de la mesure actuelle du poste
reste sur le plan et dans la liste avec sa valeur, marqué « hors total » ; il se
retire, n'entre pas dans le total, ne bloque pas « Retenir », et le total dit
combien il en laisse de côté.

### Remplir une zone

**Remplir une zone** (touche Z, postes en m²) prend d'un clic la pièce fermée que
les traits vectoriels de la page dessinent autour du point touché.

- Le clic n'enregistre rien : la zone s'affiche en tirets sur le plan, sa surface
  et « Vérifiez le contour sur le plan… » sur la carte. « Enregistrer la zone » ou
  Entrée l'enregistre comme surface prise sur le dessin ; « Annuler » ou Échap la
  laisse.
- Une pièce ouverte par une porte n'est pas refusée : sa zone déborde dans la zone
  fermée voisine, et l'aperçu le montre avant tout enregistrement. Le chiffreur
  l'annule et trace la pièce à la main.
- Quand le dessin ne ferme aucune zone autour du clic, la carte donne la phrase du
  moteur et propose « Tracer une surface ».
- Une zone que le poste mesure déjà sur la page s'affiche sans s'enregistrer, la
  raison dite : même contour, clic dans une de ses surfaces, ou recouvrement
  (« Cette zone recouvre une surface déjà mesurée pour ce poste. »). Il y a
  recouvrement quand une surface a en commun avec la zone 10 % de la plus petite
  des deux aires, ou quand plusieurs surfaces ensemble couvrent 10 % de la zone.
  Une part commune d'au plus 6 points de page d'épaisseur moyenne (2 mm de
  papier, 21 cm au 1/100), comme la bande qu'un voisin tracé quelques points
  au-delà du mur laisse le long d'un bord, ne compte pas, sauf si elle tient plus
  de la moitié de sa surface (une gaine dans la pièce) ou de la zone : un couloir
  ou un placard étroit se remplit à côté d'une pièce mesurée. Retirer ou rétablir
  une surface dessous s'annonce ; celle d'un autre membre, enregistrée
  entre-temps, la bloque à la relecture.
- Sur une page dont les traits ne se lisent pas (trop chargée, sans trait),
  l'outil est grisé, la raison dans son infobulle, « Mesurer à la main » et
  « Obtenir la quantité » ; par Z, la carte la dit et propose « Tracer une
  surface ». Cela se sait une fois la page lue ; allumé ou demandé avant
  l'échelle, l'outil s'éteint en le disant.
- Sur une page encore sans tracé, l'aperçu dit « surface lue à l'enregistrement »
  au lieu d'une valeur (« L'échelle ») ; « Poser l'échelle d'abord » reste offert.
- Une zone annulée après une coupure réseau emporte son « Réessayer » ; la page
  relue montre la zone si elle a été écrite.

## Souris, stylet et doigt

- Souris : un clic pose, le déplacement montre l'aperçu, un glissé déplace le plan.
- Stylet (Apple Pencil) : appuyer, glisser pour viser, lever pose le point là où
  il se lève ; le survol du stylet montre l'aperçu là où l'appareil le signale.
  Pendant que le stylet sert, un doigt déplace le plan, deux doigts zooment, et la
  paume posée à côté du stylet est ignorée.
- Doigt, sans stylet : une tape pose, un glissé déplace le plan. Sous 8 pixels un
  doigt tape, au-delà il glisse (4 pixels pour la souris et le stylet). Une fois un
  stylet vu, les doigts ne font plus que naviguer.

Le plan ne bouge pas quand un outil s'allume ou qu'une carte apparaît, même quand
un panneau se replie. La carte de l'outil tient sur une ligne quand la place le
permet : un état court et ses commandes ; la consigne longue ne reste que jusqu'au
premier point, et « Quitter l'outil » n'y paraît que quand rien n'est en cours
(comme Échap : d'abord annuler, puis quitter ; l'outil enfoncé de la barre le
quitte aussi). Ce que la carte ou un panneau couvre se dégage en faisant glisser
le plan, sans limite. Les mots des outils de la barre s'effacent devant leurs
icônes quand la barre manque de place. Une tape n'est jamais perdue sans un mot :
faite pendant la lecture des traits de la page, elle est prise dès la fin de la
lecture ; faite pendant un enregistrement, la carte dit d'attendre, comme pour
Retour arrière, Échap et « Retirer ». Une fois le stylet vu, la première tape du
doigt dit qu'il ne fait que déplacer le plan. Une prise qui s'arrête en route (page
pleine, refus, réseau) dit combien de parcours sont pris sur combien et pourquoi :
le reste reste sélectionné, non mesuré. Arrêtée par le réseau, elle offre
« Réessayer », qui renvoie le lot perdu tel quel ; une fois écrit, la prise finit
comme si elle était passée d'un coup jusque-là : total relu, « Annuler » pour tout
ce qu'elle a écrit, et les lots jamais envoyés restent sélectionnés, non mesurés.
Un outil ne reste jamais allumé après une lecture des tracés en échec.

Au clavier, les flèches déplacent un pointeur sur le plan
(Maj : 10 points), Espace pose un point, sélectionne le trait ou cherche la zone,
Entrée termine, prend la sélection ou enregistre la zone ; la boîte « Raccourcis »
liste toutes les touches. Au stylet ou au doigt, les commandes visibles près de la
barre d'outils suffisent ; elles restent en « Plan seul ».

Un outil à la main éteint le pointage des repères, et l'inverse. Un tracé en
cours, une cote pointée et un message appartiennent à leur page : tourner la page
les abandonne. Un enregistrement dont la réponse s'est perdue part avec eux : la
page est alors relue et montre s'il a été écrit. Quand l'outil s'éteint de
lui-même (lecture de la page en échec, poste envoyé par un autre membre), le
tracé ou la zone en cours partent avec lui. Si la réponse d'un enregistrement se perd,
« Terminer » renvoie le même tracé, que le serveur ne pose pas deux fois.

## L'échelle

La valeur d'un tracé n'est jamais stockée : le serveur la déduit à chaque lecture
de ses points, de la taille de la page et de l'échelle permise (règles du métré
vectoriel). La page garde sa propre échelle quand une lecture de ces mêmes octets
la prouve. Sinon, le tracé se dessine, son étiquette dit « Sans échelle » et le
panneau propose « Poser l'échelle ». Sur une page dont l'échelle est connue
inutilisable, demander un outil commence par poser l'échelle ; « Tracer sans
échelle » le refuse pour la page. Sur une page encore sans tracé, dont l'échelle
propre ne se lit qu'avec le premier, la carte propose « Poser l'échelle d'abord ». Le chiffreur pointe les deux extrémités d'une
cote imprimée, puis saisit sa longueur réelle (m, cm ou mm). Une cote de moins de
1 cm sur la feuille ou une échelle invraisemblable est refusée avec sa phrase.
Une échelle posée à la main ne vaut que pour sa page, et le total dit quand il
additionne des échelles différentes. L'étiquette d'une valeur nomme son échelle
quand ce n'est pas celle, contrôlée, de la page : « échelle posée », « échelle du
cartouche », « échelle de zone ». « À la main » nomme seulement un tracé posé
point par point. Retirer l'échelle posée demande confirmation, car les valeurs
qui en dépendent repassent « Sans échelle ».

## Ce que « Retenir » écrit

« Retenir 20,50 m pour ce poste » ouvre la saisie existante (« Saisir une
quantité »). La quantité est le total à deux décimales dans l'unité du poste ;
la portée est ce plan ; la catégorie est « Calcul documenté » ; la note est
rédigée par l'outil, par exemple « Mesuré à la main sur le plan : 3 tracés,
page 1, échelle posée à la main (1/50). ». Le membre peut tout changer, et rien
n'est envoyé avant sa confirmation. La saisie reste la sienne : elle n'est jamais
présentée comme une proposition d'agent.

Le bouton n'existe que si la saisie est offerte pour ce poste sur ce plan, si
chaque tracé du poste sur ce plan a une valeur (sinon : « 1 tracé sans échelle :
posez l'échelle de sa page avant de retenir. ») et si le total n'est pas nul.
Sinon, le panneau en donne la raison. Un poste déjà mesuré sur ce plan affiche
« les tracés la localisent, ils ne s'y ajoutent pas ». Quand le plan porte déjà
une saisie, le panneau la compare au total. Si les deux diffèrent, « Remplacer la
saisie » repasse par la même saisie, qui annonce le remplacement. Une saisie de
plan ne se retire pas depuis le détail. Seule une saisie de toute l'affaire se
rattache à un plan ou se retire.

« Retenir cette longueur » passe par la même saisie pour une longueur de la
lecture vectorielle. Le bouton n'apparaît que si la réponse du plan, incertaine
et complète, ne porte qu'une longueur : une seule conduite assortie au réseau
(ou sous-réseau), à la matière et au diamètre du poste, sur une page, et
qu'aucun autre poste du plan ne réclame. Sa conduite est surlignée sur le plan
avant tout geste ; le bouton l'amène en vue puis ouvre la saisie avec la
longueur, « Calcul documenté » et une note qui cite son étiquette et sa page.
Deux longueurs ou plus, un tracé partagé, une ligne exclue ou corrigée depuis,
ou des tracés à la main du poste sur ce plan : rien en un geste. Une longueur
sous le seuil de confiance ou dont la ligne porte un doute est montrée avec ses
doutes, sans le bouton.

## Couleur du réseau

Sur une page dont la légende ne se lit pas (couleurs en toutes lettres ou en
numéros CAO, une couleur pour plusieurs réseaux) et dont les conduites ne
portent pas d'étiquette, la lecture ne rend aucune longueur. Le métreur dit
alors « ce bleu est l'EF », page par page.

- **Où** : « Poste sélectionné » d'un poste en longueur, aux conditions de
  « Retenir cette longueur », quand la lecture n'a mesuré aucune longueur pour
  le poste. Ingénieur de l'affaire ou administrateur seulement.
- **Geste et aperçu** : choisir le réseau, « Toucher une couleur », toucher un
  trait du plan ; son stylo (couleur, épaisseur, tireté, ou calque) est associé.
  Le serveur relit la page scellée avec les associations gardées et celle-ci,
  surligne le réseau et donne sa longueur. « Annuler » ne garde rien.
- **Retenir** garde l'association si la relecture rend la même longueur, puis
  ouvre la saisie du poste (portée ce plan, « Calcul documenté », note disant
  qu'un membre a associé la couleur). Rien ne part au devis sans sa
  confirmation ; la longueur y arrive comme toute saisie, avec son auteur.
- **Gardée** dans l'entreprise active, avec qui et quand (« saisi par vous » ou
  « par un membre », jamais un nom), pour cette page du fichier. « Retirer » la
  marque retirée sans l'effacer ; une saisie confirmée ne change pas. Une
  couleur, un réseau par page ; 40 associations par page au plus. Ni la lecture
  enregistrée, ni ses lignes, ni une autre page ne changent.
- **Nouvelle lecture** du même fichier : la page est lue avec ses associations ;
  la longueur arrive en lecture vectorielle, avec le doute « associée par un
  membre », et ne se retient que par une saisie ; le panneau reste, pour
  retirer. Un nouvel indice repart sans.

Limites : une page à la fois (additionner les pages dans la saisie) ; longueur
de tout le réseau de la page, tous diamètres confondus ; un réseau noir ou gris
se trace à la main.

## Bande commune entre deux feuilles

Un niveau dessiné sur deux feuilles qui se recouvrent (Z1, Z2) compterait deux
fois leur partie commune. « Déclarer une bande commune » la fait tracer
(rectangle ou polygone), nommer les deux feuilles et dire laquelle la compte ;
l'autre feuille la place à son tour, avec son propre contour.

Sur la feuille qui ne la compte pas :

- la part d'une longueur dans la bande, ou d'une surface dans une bande
  convexe, sort du total, une seule fois si des bandes se chevauchent ; le tracé
  reste entier ;
- une surface touchée par une bande à angle rentrant bloque « Retenir » ;
- la note de « Retenir » garde toujours le montant exclu (« 12,40 m exclus :
  bande commune comptée sur Z1 ») ;
- « Retirer ces repères » retire comme doublons les repères du poste dans la
  bande ;
- une longueur de la lecture automatique qui la traverse est signalée ;
  « Retenir cette longueur » s'ouvre sur la longueur hors bande.

Les bandes restent dans ce navigateur, pour l'affaire : rien en base ni au devis
hors de la saisie confirmée et de sa note.

## Mesurer ce plan à la main

Un plan qu'aucune analyse n'a lu peut être ouvert à la mesure à la main, sans
lecture : « Mesurer ce plan à la main », dans le détail d'un poste montré sur la
copie du dossier et dans « Préparer le métré », à part de « Lancer le métré ».
La confirmation nomme le plan et ses pages et dit « Aucune lecture automatique,
aucun coût. ». Le plan devient une analyse « Mesure à la main » : chaque poste de
la liste y est « À mesurer à la main », jamais « introuvable », et repères,
tracés, « Retenir », revue et envoi s'y appliquent comme après une lecture.

Un plan pas encore confirmé se confirme dans cette section par « Confirmer sans
lancer » : la même vérification des octets, sans forfait, paiement ni lecture.
« Lancer le métré » reconfirme ensuite avec son forfait.

Le serveur n'ouvre que la copie et les octets que la préparation confirmée
nomme, avec ses pages ; il compte les pages dans les octets. Sous le verrou du
dossier, il revérifie que la copie est toujours la courante. Sont refusés, une
phrase par cause : drapeau éteint pour la société, membre qui n'est ni
administrateur ni ingénieur de l'affaire, plan non confirmé tel quel, pages ou
copie changées depuis, plan déjà analysé (l'écran mène à son analyse), affaire
sans liste de postes, lecture en cours. Une seule analyse à la main par copie ;
un nouvel indice ne la déplace pas ; elle ne compte pas comme lancement et « Lancer le
métré » reste possible. Une lecture ultérieure du plan publie ses
réponses et dit quand la mesure à la main qu'elle remplace a été faite
(`replaces_manual_at`) ; une quantité retenue reste et l'emporte, sans être
réécrite.

## Droits et figement

Tout lecteur de l'affaire voit les tracés. Seul un opérateur du métré de
l'affaire trace, retire ou pose l'échelle ; les autres lisent la raison dans le
panneau. Une fois le plan envoyé au devis pour ce poste, les tracés ne changent
plus. L'échelle à la main d'une page qui porte un tracé d'un poste envoyé ne se
pose, ne se remplace ni ne se retire plus, quel que soit le poste montré : « Un
poste mesuré sur cette page est parti au devis : son échelle ne change plus. »

Les tracés, leurs valeurs et l'échelle à la main sont la mesure du chiffreur. Ils
ne vont ni au lecteur de plans, ni à l'assistant, ni à WebMCP, ni dans un prompt.

## Un tracé sur un tracé déjà retenu

Avant d'enregistrer un tracé (« Terminer », « Enregistrer la zone », « Prendre »,
« Rétablir »), l'écran le compare aux tracés déjà retenus sur la page, de tous
les postes, et aux autres parcours de la même prise. Le serveur refait la même
comparaison à la réception. La base refuse aussi le recouvrement des surfaces du
même poste au moment d’enregistrer la commande.

- Deux longueurs se recouvrent quand l'une court à moins de 0,5 mm de papier de
  l'autre sur au moins 10 mm de papier d'affilée (50 cm au 1/50, 1 m au 1/100).
  Deux tuyaux dessinés côte à côte (EF et ECS) ne se recouvrent pas : 5 cm au
  1/50 font 1 mm de papier. Un croisement, un piquage, deux tracés mis bout à
  bout ne se recouvrent pas non plus. La comparaison se fait sur le papier : une
  page sans échelle se compare aussi.
- Deux surfaces se recouvrent selon la règle de « Remplir une zone » (10 % de la
  plus petite des deux aires, une bande de 6 points le long d'un mur laissée de
  côté).
- Une longueur ne se compare jamais à une surface.
- Le tracé n'est pas enregistré tout de suite : la carte nomme chaque poste
  recouvert (« Ce poste » pour le sien) et ce qu'il partage (en m ou en m²), et
  le plan montre en couleur d'avertissement la partie commune et les tracés
  recouverts. Trois choix :
  - **Retenir quand même** : pour un autre poste, une raison est demandée
    (« Réseau différent superposé », « Autre lot », « Compté deux fois exprès ») ;
  - **Retirer la partie commune** : le tracé est coupé là où l'autre s'arrête et
    seules les parties qu'aucun tracé ne mesure sont enregistrées (un tracé par
    partie restante) ; offert quand il reste quelque chose et qu'une surface ne
    se retrouve pas trouée ;
  - **Annuler** (ou Échap) : rien n'est enregistré, le tracé en cours reste.
- Une surface sur une surface déjà mesurée pour son propre poste est refusée,
  même « quand même », qu'elle soit prise au dessin ou tracée à la main : « Cette
  zone recouvre une surface déjà mesurée pour ce poste. » Le contour tracé reste
  à modifier. Le refus se juge sur les seules surfaces du poste ; celles d'un
  autre poste dessous n'ajoutent qu'à l'avertissement.
- Les parties gardées par « Retirer la partie commune » sont comparées de
  nouveau : un tracé qui revient sur lui-même laisse des parties l'une sur
  l'autre, et l'avertissement le dit avant tout envoi.
- Une page dont les tracés et le nouveau dépassent 20 000 points n'est pas
  comparée : le tracé est refusé comme la page le refuserait de toute façon.
- La raison choisie part avec le tracé et s'écrit dans le journal du serveur
  (`takeoff.plan_traces.overlap_kept`). Elle n'est pas encore gardée dans le
  journal des tracés de la base.
- Si un autre membre retient entre-temps un tracé dessous, rien n'est enregistré,
  la carte le dit, et « Terminer » de nouveau montre l'avertissement.

## Limites connues

- « Postes compatibles » : postes chargés, poste en mètres ; ni libellé sur une
  longue ligne de rappel, ni calque masqué, ni repère ; un seul trait reporté ;
  rien sur une page à l'échelle à poser.
- Sans lecture, une préparation modifiée non reconfirmée ou une nouvelle copie du
  plan suspend les nouveaux tracés ; ceux posés restent. L'échelle s'y pose à la
  main.
- Le filtre « État » du tableau compte les postes à mesurer à la main parmi
  « Incertain ».
- Surfaces : m² seulement (ni cm², mm², ha, km², ft²). Pas de déduction (trémie).
  Deux postes peuvent compter la même surface « quand même ».
- Le recouvrement de deux longueurs n'est pas vu sous 10 mm de papier commun, ni
  au-delà de 0,5 mm d'écart : deux tracés à main levée du même tuyau sans
  l'accroche peuvent s'écarter davantage et compter deux fois. Au 1/100, deux
  tuyaux à 5 cm (0,5 mm de papier) l'un de l'autre se recouvrent. Les deux bords
  d'un même tuyau, pris chacun par un poste, ne se recouvrent pas.
- La reprise sur une nouvelle révision classe « à revoir » les surfaces qui
  recouvrent leur poste. Les autres tracés reportables restent disponibles.
- « Remplir une zone » ne distingue pas une porte ouverte d'un mur (l'aperçu montre
  la fuite) ; une pièce ouverte sur l'extérieur est en général refusée. Un écart
  entre murs de plus d'un demi-point de papier plus la demi-épaisseur du trait
  n'est pas comblé ; hachures et cotes en travers d'une pièce la coupent ; l'arc d'une
  porte ferme la pièce à cet arc ; aucun filtre de calque ni de style.
- « Remplir une zone » laisse compter deux fois ce que le recouvrement ne retient
  pas : une part commune d'au plus 6 points d'épaisseur moyenne (la bande le long
  d'un bord, un peu plus profonde sur une zone courte), une part commune sous
  les 10 %. Une bande soudée à une vraie part de la pièce l'amincit en moyenne et
  peut l'empêcher de compter : une surface qui couvre le bout d'un couloir et
  déborde sur son mur tout du long laisse le couloir se remplir. À l'inverse, une
  surface étroite (moins de 12 points de large) tracée à plus de moitié dans la
  zone la bloque. « Tracer une surface » suit la même règle : refusée sur une
  surface du poste, elle avertit sur celle d'un autre poste (voir « Un tracé sur
  un tracé déjà retenu »).
- Un repère ou un symbole posé sur le bord d'une surface, ou sous l'étiquette de
  sa valeur, est couvert par elle, comme sous le trait d'une longueur.
- Pas encore de complément à un poste déjà mesuré sur le plan.
- Deux tuyaux parallèles d'un même stylo, dessinés d'un trait chacun, peuvent se
  lire comme les deux bords d'un seul : « Prendre le bord » ou le tracé à la main
  les reprend. L'axe d'une branche s'arrête à son ouverture dans le principal ;
  une bride dessinée en travers d'un tuyau à deux bords fait retomber sur le bord.
- Une page sans tracé ne donne son échelle propre qu'avec son premier tracé ou une
  échelle posée : la valeur du tout premier tracé en cours ne s'affiche qu'après son
  enregistrement.
- Les outils de sélection (chemin, style, axe) n'ont été essayés que sur des plans
  fictifs : le trait seul et le tracé à la main restent toujours possibles.
- « Déjà mesuré » reconnaît un parcours couvert en entier par des tracés suivis du
  poste sur la page (le même parcours, un chemin pris à travers lui, un parcours
  plus long), dans un sens ou dans l'autre. Un parcours couvert en partie n'est pas
  « déjà mesuré » : il avertit (voir « Un tracé sur un tracé déjà retenu »).
  Il ne reconnaît pas non plus les bords d'un tuyau dont l'axe est déjà pris :
  prendre un bord après l'axe compte le tuyau deux fois. « Tous les traits de ce
  style » n'est pas offert depuis un axe, qui prendrait les deux bords.
- Un chemin part du trait sous la première tape, pas du trait choisi par « Trait
  suivant » ; depuis un axe pointé entre deux bords écartés de plus que la tolérance
  de la tape, la seconde tape répond « Aucun trait sous le premier point » :
  « Prendre le bord », ou une tape sur un bord, permet de repartir.
- Une paume posée avant le stylet déplace le plan tant que le stylet ne s'est pas
  encore levé une fois.
- Pendant la lecture des traits d'une page, seule la dernière tape est gardée.
- Un trait n'est suivi que dans la page et dans le cadre (BBox) de chaque
  formulaire du PDF qui le dessine ; un cadre tourné d'un angle quelconque compte
  pour le rectangle qui l'englobe. Un autre chemin de découpe (W n) n'est pas
  appliqué : un trait qu'il cache peut encore être sélectionné.
- Un trait trop détaillé pour tenir en 1 000 sommets à 1 % de sa longueur près
  ne se suit pas d'un clic, ni seul, ni dans un chemin, ni par son style : il se
  trace à la main. « Autre chemin » ne propose pas un chemin qui passe par lui.
- Deux murs parallèles d'un même stylo, jusqu'à 36 points d'écart, peuvent se lire
  comme un tuyau à deux bords.
- La valeur d'un tracé suit l'échelle d'une lecture ultérieure de la page, même
  après l'envoi du plan au devis.
