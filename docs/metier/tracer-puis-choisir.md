# Tracer puis choisir

Outil de l'ensemble « Mesure à la main » de la barre du plan, sur le détail de
n'importe quel poste, quelle que soit son unité : on trace d'abord une longueur
ou une surface, on choisit ensuite le poste qui la reçoit. Les règles des tracés
sont celles de [Mesure à la main](mesure-a-la-main.md).

## Le geste

- Les gestes de « Tracer » : accroche, « Annuler le dernier point » (Ctrl/⌘ + Z),
  Échap, souris, stylet ou doigt. Avant le premier point, la carte propose
  « Longueur » ou « Surface » (par défaut la mesure du poste affiché).
- La page et son échelle sont lues avant le premier point : sans échelle
  utilisable, « Poser l'échelle » vient d'abord ; si elle ne peut être posée,
  l'outil reste éteint et dit pourquoi.
- « Terminer » ou Entrée ouvre la fenêtre. Rien n'est enregistré avant le choix.

## La fenêtre

- Les postes de la liste de l'affaire dont l'unité sert la mesure (mètres, m²),
  non trouvés compris, hors postes envoyés sur ce plan. En tête, ceux que
  « Postes compatibles » classe d'après les libellés imprimés le long du tracé ;
  ensuite l'ordre de la liste.
- « Ajouter » pose le tracé. « Ajouter et retenir » écrit aussi la saisie du
  poste sur ce plan, comme « Retenir » : total de ses tracés sur cette copie,
  moins les bandes communes, en « Calcul documenté ». Le total est annoncé
  avant le geste et revérifié à l'écriture, avec la saisie vue : si un tracé,
  une échelle ou une bande l'a changé, rien n'est retenu et la fenêtre propose
  le nouveau total ; une saisie écrite entre-temps demande « Remplacer la saisie
  de X par Y ? ». Là où « Retenir » refuserait, « Ajouter » reste seul.
- « Créer un poste… » propose le libellé imprimé près du tracé et l'unité de la
  mesure, une fois les droits relus (« Relire l'analyse » si la lecture échoue).
  Sur un plan dont l'analyse publiée courante prend le poste, il y reçoit une
  réponse manuelle, incertaine et sans quantité : elle vient de ses tracés
  retenus ou d'une saisie. Sinon il rejoint la liste seulement.
- « Effacer », Échap ou la fermeture n'écrivent rien ; « Rétablir », sur la carte
  du tracé, le ramène quelques secondes.
- Un poste créé dont le tracé ou la saisie échoue reste créé, une seule fois :
  « Réessayer » le retrouve par son intention. Fermée, la fenêtre laisse « Poste
  créé, tracé non rattaché » et « Rétablir » reprend le rattachement.

## Outil grisé

Sa raison s'affiche au survol, au focus et au toucher : plan ni lu ni confirmé
dans la préparation, lecture antérieure, poste masqué ou illisible, métré envoyé
en devis, rôle en lecture seule, plan indisponible, page illisible, tracés en
cours de lecture. L'unité du poste n'en est jamais une. Pour un poste dont
l'unité n'est ni une longueur ni une surface, les tracés du plan ne sont lus
qu'au premier appui sur l'outil.

## Proposer un tracé de conduite

Sur le détail d’un poste, ouvrez **Actions → Proposer un tracé de conduite**, ou
demandez à l’assistant « Trace les conduites EF DN25 sur cette page ». Le lecteur
cherche sur la page les libellés de diamètre reliés par un renvoi à une conduite
colorée du PDF vectoriel. Une liste permet de choisir le tronçon. Un clic sur
chaque repère agrandit l’inscription d’origine. Si le diamètre imprimé diffère du
diamètre demandé, la proposition affiche les deux.

**Appliquer au plan** ouvre le choix du poste qui recevra le tracé.
**Retenir au métré** affiche le total à confirmer pour le poste et le plan.
La longueur en plan utilise l’échelle du lecteur. Une page sans échelle permet
d’appliquer le tracé et demande un étalonnage avant de retenir la quantité.
Un scan, des renvois ambigus ou une page avec un périmètre validé restent du
ressort des outils de métré existants.

Pour retrouver les preuves, sélectionnez le tracé enregistré dans **Mesures à
la main**, puis ouvrez **Actions → Proposer un tracé de conduite → Revoir les
preuves du tracé sélectionné**. Le lecteur recherche à nouveau la géométrie
sur la même copie du PDF.

Le pilote utilise `NEXT_PUBLIC_MERGEONE_PIPE_PROPOSALS=1`. Le lancement sur
Supabase local l’active par défaut. L’outil WebMCP `proposer_trace_conduite`
accepte un DN et, facultativement, un réseau. La recherche et les extraits du
plan restent dans le navigateur.
