# Proposer un tracé de conduite

Dans le détail d’un poste, ouvrez **Actions → Proposer un tracé de conduite** ou demandez « Trace la conduite EF DN20 sur cette feuille ». Chaque **Repère** cadre l’inscription du PDF vectoriel. Essayez aussi « Montre-moi le deuxième repère ». **Revenir au tronçon** montre ses deux extrémités. Si le DN imprimé diffère du DN demandé, **Garder l’écart à vérifier** conserve la réserve dans ce navigateur pour le poste et la page.

Avec **Délimiter entre A et B**, pointez le départ et l’arrivée. Choisissez la branche si plusieurs chemins justifiés les relient. Sur un scan ou une conduite sans renvoi lisible, utilisez la mesure manuelle.

**Appliquer au plan** ouvre le choix du poste. **Étalonner ici** permet de pointer une cote imprimée et d’indiquer sa longueur. **Retenir au métré** affiche le total à confirmer pour le poste et la copie. Le tracé appliqué compte une seule fois, même après réouverture. Pour revoir ses preuves, sélectionnez-le dans **Mesures à la main**, puis choisissez **Revoir les preuves du tracé sélectionné** dans la proposition.

Sur un tracé appliqué et étalonné, **Préparer le chiffrage** calcule les barres à acheter et la chute théorique à partir du conditionnement fournisseur. La pose et le calorifuge indiqué reprennent le linéaire en plan. Vérifiez séparément les remontées, l’épaisseur du calorifuge et les prix.

Le pilote `NEXT_PUBLIC_MERGEONE_PIPE_PROPOSALS=1` est actif en développement local. WebMCP expose `proposer_trace_conduite`, `lire_trace_conduite` et `examiner_trace_conduite`. Le dialogue reçoit les caractéristiques du tronçon. Les extraits et coordonnées restent dans le lecteur.
