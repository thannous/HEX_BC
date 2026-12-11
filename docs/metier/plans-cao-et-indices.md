# Échanger des plans et des métrés avec le bureau d’études

- Dans le dossier, ouvrir le DXF ou le DWG converti et choisir une présentation. **Ajouter toutes les présentations en PDF** crée une page par onglet dans l’ordre du dessin. Une fenêtre dont la projection est incompatible est signalée à la lecture.
- Dans la préparation du métré, **Échelles des feuilles** lit le rapport de chaque feuille et le pré-remplit. Vérifier les feuilles « À vérifier » ou « À saisir » et les dessins à plusieurs échelles avant de les retenir.
- Dans le lecteur de métré, **Exporter le métré de la feuille (DXF)** restitue les tracés retenus et les déductions sur des calques en mètres. L’origine est le coin inférieur gauche de la feuille calibrée. Utiliser ce repère pour les positionner dans GstarCAD ou AutoCAD.
- Pour un nouvel indice PDF issu de Dalux, ouvrir **Comparer les indices** ou **Comparer les versions Dalux** dans le dossier. Choisir les pages correspondantes, vérifier leur superposition et confirmer le calage pour préparer le report des contributions des zones inchangées. Le bilan donne accès au poste source des tracés à revoir et permet de télécharger le plan annoté ou de verser une copie au dossier.

## Comparer deux jeux de plans

Dans **Dossier → Plans**, ouvrir **Comparer les jeux de plans** et sélectionner le devis accepté, son jeu de référence et le jeu révisé. Confirmer que les indices de référence ont servi au chiffrage. Pour un envoi partiel, une feuille sans correspondance reste à rapprocher.

Superposer les pages PDF et choisir **Proposer un calage** si le dessin a été décalé. Examiner les deux repères et les zones d’ajout ou de retrait, puis choisir **Confirmer le calage proposé**. Si la proposition est incertaine ou si la feuille a pivoté, utiliser **Recaler sur deux repères** et pointer les mêmes points sur les deux indices. Confirmer les pages et le calage avant de relever la quantité révisée d’un poste ou d’un ouvrage du devis. Un nouveau poste peut être relevé sur une feuille révisée seule et reste à chiffrer. Pour le corriger, ouvrir **Modifier** sur sa ligne.

Retenir ou écarter chaque écart, puis enregistrer la comparaison. Le solde HT utilise les prix unitaires du devis accepté, avant ses remises globales. Il couvre les postes retenus et chiffrés. L’export Excel rassemble les postes retenus, leurs pages justificatives et l’état du rapprochement des jeux.

## Exploiter les métrés

Dans **Dossier → Outils des plans**, assembler deux à quatre feuilles pour suivre un réseau au raccord, séparer un PDF mixte en pièces identifiées ou rapprocher les hachures de cloisons de la légende. La reconstitution d’un PDF vérifie l’empreinte de l’original.

Dans la revue du métré, **Exploiter les tracés** ouvre la vue 3D à partir des hauteurs renseignées, les quantitatifs de commande et les variantes de prix. Pour modifier un devis en brouillon, sélectionner le tracé et le poste destinataire, vérifier la simulation du total HT, puis confirmer l’affectation. Le rapprochement des portes avec la nomenclature et la quincaillerie est accessible depuis le comptage des symboles. Un agent installé sur le poste peut aussi relire un export ou une feuille autorisée. [Configurer l’agent du poste](agent-du-poste.md)

## Transmettre les liaisons verticales

Depuis **Liaisons verticales → Exporter**, transmettez le plan PDF avec ses repères sur l’indice lié, le synoptique A3 des colonnes et la nomenclature Excel par verticale, gaine et niveau. Le calque DXF des verticales nommées reste une suite. [Contenu et limites des livrables](regles-metre.md#exporter-les-liaisons-verticales)
