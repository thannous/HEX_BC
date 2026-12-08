# Mesure à la main sur le plan

Le métré automatique peut laisser un poste sans quantité (« Incertain », « Non
trouvé »). Le chiffreur mesure alors lui-même, sur la copie exacte du plan que la
lecture a scellée, ce qui manque. Cette première livraison sert les postes dont
l'unité attendue est une longueur métrique (m, ml, cm, mm ou km). Un poste en
« Ft » est un forfait, pas des pieds : il n'a pas l'outil. Les pièces se comptent
déjà par les repères (« Ajouter un repère »).

## Les outils

Dans le détail d'un poste, la barre d'outils du plan offre, après les repères :

- **Tracer une longueur** (touche L) : chaque clic ou chaque tape pose un point ;
  la valeur du tracé en cours suit la pointe. « Terminer », Entrée ou une double
  tape l'enregistre (deux points au moins) ; « Retirer le dernier point » ou Retour
  arrière retire le dernier point ; Échap annule le tracé, puis quitte l'outil.
  Un point s'accroche au trait imprimé le plus proche, à 6 pixels d'écran, quand
  « Accrocher aux traits du plan » est coché.
- **Suivre un trait du plan** (touche S) : une tape sur un trait imprimé prend son
  parcours, d'un embranchement à l'autre, et l'enregistre aussitôt. « Annuler »
  le retire. À la souris, le parcours s'affiche avant le clic. Un parcours déjà
  pris pour ce poste sur la page n'est pas repris : « Ce parcours est déjà mesuré
  pour ce poste. », et son tracé est montré. Un autre poste peut le prendre.
- **Mesures à la main** ouvre le panneau : l'échelle de la page, les tracés du
  poste sur la page, les autres pages qui en portent, le total du poste sur ce
  plan et « Retenir ».

Au clavier, les flèches déplacent un pointeur sur le plan (Maj : 10 points),
Espace pose un point ou prend le trait. Au stylet ou au doigt, les commandes
visibles près de la barre d'outils suffisent ; elles restent en « Plan seul ».

Un outil à la main éteint le pointage des repères, et l'inverse. Un tracé en
cours, une cote pointée et un message appartiennent à leur page : tourner la page
les abandonne. Si la réponse d'un enregistrement se perd, « Terminer » renvoie
le même tracé, que le serveur ne pose pas deux fois.

## L'échelle

La valeur d'un tracé n'est jamais stockée : le serveur la déduit à chaque lecture
de ses points, de la taille de la page et de l'échelle permise (règles du métré
vectoriel). La page garde sa propre échelle quand une lecture de ces mêmes octets
la prouve. Sinon, le tracé se dessine, son étiquette dit « Sans échelle » et le
panneau propose « Poser l'échelle ». Le chiffreur pointe les deux extrémités d'une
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

## Droits et figement

Tout lecteur de l'affaire voit les tracés. Seul un opérateur du métré de
l'affaire trace, retire ou pose l'échelle ; les autres lisent la raison dans le
panneau. Une fois le plan envoyé au devis pour ce poste, les tracés ne changent
plus. L'échelle à la main d'une page qui porte un tracé d'un poste envoyé ne se
pose, ne se remplace ni ne se retire plus, quel que soit le poste montré : « Un
poste mesuré sur cette page est parti au devis : son échelle ne change plus. »

Les tracés, leurs valeurs et l'échelle à la main sont la mesure du chiffreur. Ils
ne vont ni au lecteur de plans, ni à l'assistant, ni à WebMCP, ni dans un prompt.

## Limites connues

- Pas encore d'outil de surface.
- Pas encore de complément à un poste déjà mesuré sur le plan.
- Un tuyau dessiné par ses deux bords donne un bord, pas l'axe.
- Une page sans tracé ne donne son échelle propre qu'avec son premier tracé ou une
  échelle posée : la valeur du tout premier tracé en cours ne s'affiche qu'après son
  enregistrement.
