# Formes sur le plan

Outil « Forme » de la barre du plan (touche F), sur le détail de n'importe quel
poste, quelle que soit son unité : un cercle, un losange ou un rectangle posé sur
le plan repère ce qu'il reste à mesurer ou à créer comme poste. Une forme n'est
pas une quantité : sur un poste compté à l'unité, elle compte par un repère du
poste (« Compter une forme »), jamais par elle-même.

## Poser une forme

- Un clic droit sur « Forme » (appui long sur tablette, Maj + F10 au clavier)
  choisit la forme, puis la couleur, l'épaisseur et le type de trait, comme pour
  les tracés de [Mesure à la main](mesure-a-la-main.md). Ce choix reste au membre
  sur cet appareil, à part de celui des tracés : orange, trait moyen par défaut.
  La carte de l'outil propose aussi « Cercle », « Losange », « Rectangle ».
- On glisse d'un coin à l'autre ; un cercle reste rond sur le papier. Une tape,
  ou un glisser trop court, pose une forme d'environ deux centimètres de papier
  là où elle tombe.
- Au clavier, les flèches déplacent la cible (Maj : 10 points), Entrée ou Espace
  pose la forme, Échap quitte l'outil. Dès que le stylet a servi, le doigt
  déplace le plan, comme pour les tracés.
- L'outil reste allumé après une pose ; la carte dit « Forme posée, à
  rattacher » avec « Annuler », « Rattacher… » et « Nommer ».
- Un seul outil tient le plan : allumer « Forme » éteint un tracé, la pose d'un
  repère, le rectangle de la recherche ou « Symboles identiques », et inversement.

## Ce que chaque poste voit

- Une forme posée est « à rattacher » : sans poste, elle se voit en tirets
  depuis tous les postes de ce plan.
- Une forme rattachée ne se voit que sur son poste, dans le type de trait
  choisi. Celle d'un poste supprimé de la liste, ou absent de sa dernière
  révision (DPGF), redevient « à rattacher » et ne peut plus y être rattachée.
- Les formes vivent sur la copie exacte du plan des tracés (lecture scellée ou
  préparation confirmée), page par page, 300 au plus par page. Sur un plan cadré
  par un périmètre, elles attendent que le PDF affiché soit vérifié, puis se
  posent sur toute la page : elles repèrent sans mesurer.

## Choisir une forme

- Outil éteint, une tape sur le contour ou le libellé d'une forme la
  sélectionne ; l'intérieur laisse passer la tape vers ce qu'il entoure. Au
  clavier, Tab atteint chaque forme par son libellé.
- Sa carte dit sa nature et son poste ou « À rattacher », change son libellé
  (une ligne de 80 caractères au plus, facultatif) et propose « Rattacher… »
  (« Changer de poste… » et « Détacher » une fois rattachée) et « Retirer », puis
  « Rétablir ».
- Une forme rattachée à un poste dont le plan a été envoyé au devis ne change
  plus.

## Rattacher une forme

- « Rattacher la forme » liste les postes de la liste, toutes unités, le poste
  affiché en tête, sauf ceux dont la quantité sur ce plan a été envoyée au devis,
  avec ou sans formes ; « Rechercher un poste » filtre sur la désignation et les
  chapitres.
- « Créer un poste… » propose le libellé de la forme, une unité comptée (u, pce,
  ens, lot), m ou m², puis rattache la forme. Le poste est créé comme par
  « [Tracer puis choisir](tracer-puis-choisir.md) » : lu sur ce plan quand son
  analyse publiée le prend, sinon dans la liste seulement ; une seule fois, même
  si le rattachement échoue (« Réessayer » le reprend).
- Un refus s'affiche dans la fenêtre ; « Annuler » sur la carte ramène la forme à
  son poste précédent.

## Compter une forme

- Une forme rattachée au poste affiché, compté à l'unité, ajoute un repère du
  poste au centre de la forme, non enregistré : on l'enregistre avec les autres
  repères (« Repères du poste »). Près d'un repère retenu, la question « même
  objet ou distinct ? » vient d'abord.
- « Compter cette forme » fait de même pour une forme déjà rattachée ; une forme
  dont le cadre contient un repère retenu du poste est dite « Comptée ». Un
  repère proposé dans le cadre renvoie à « Repères du poste » ; sur une page dont
  les repères ne sont pas tous lus, la forme ne se compte pas d'ici.
- Le repère n'est ajouté que si le membre est resté sur le même poste et la même
  page pendant le rattachement, et si la forme relue est toujours rattachée à ce
  poste.
- Retirer ou détacher la forme ne retire pas son repère.

## Outil grisé

Sa raison s'affiche au survol, au focus et au toucher : celles de « [Tracer puis
choisir](tracer-puis-choisir.md) », le rôle en lecture seule (opérateur du métré
de l'affaire requis), l'affaire archivée, le module Métré désactivé pour
l'entreprise, le PDF d'un plan cadré non vérifié, une page affichée autre que
celle où les formes ont été posées, une géométrie de page inconnue. Après une
lecture échouée, un appui sur « Forme » relit les formes.

Chaque geste est une commande, sous la révision de la page, l'une après l'autre
dans l'ordre des gestes : une page changée entre-temps par quelqu'un d'autre est
relue et le geste rejoué une fois, sauf si la forme visée a changé (le geste est
alors abandonné). Une réponse perdue renvoie la même commande, qui ne pose rien
deux fois. Changer de page efface la carte : « Annuler » ou « Rétablir » ne
s'applique qu'à la page où le geste a été fait.
