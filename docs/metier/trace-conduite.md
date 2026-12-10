# Proposer un tracé de conduite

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
