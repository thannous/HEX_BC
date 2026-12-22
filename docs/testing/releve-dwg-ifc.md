# Relever un DWG, un DXF ou un IFC

Un DWG ou un IFC nomme ses objets et ses réseaux. MergeOne en tire les objets par famille, les réseaux, les diamètres et les longueurs, avec un verdict sur le fichier (`src/lib/cad/survey.ts`).

1. Dans le dossier, agrandir le plan ou la maquette. Le verdict vient avant les quantités.
2. Dans un poste, **Importer un relevé CAO ou BIM**, puis choisir le fichier sous **Source**. Les réseaux gardés pour un IFC ([reseaux-ifc.md](reseaux-ifc.md)) valent aussi ici. Un fichier lu en partie ne propose aucune ligne.

## Ce que montrent les essais

Les fichiers essayés sont publics mais sans droit de réutilisation : ni dans Git, ni en capture.

- DWG exportés de Revit : la longueur lue par les deux bords et celle des axes diffèrent d’environ 1 %.
- Une maquette de plomberie dont 34 % des tuyaux ont une longueur écrite : 95 % en ont une après lecture, et 84 à 89 % ont un diamètre là où aucun n’était lu.
- Une maquette où presque chaque tuyau portait son propre nom : ses types sont regroupés, 98 % ont leur DN.

## Limites

- Un plan ne donne ni raccords ni verticales. Une gaine n’a que sa largeur vue de dessus.
- Un plan éclaté, ou dont les calques ne nomment aucun réseau, ne donne que son tracé brut.
- La comparaison avec un métré fait à la main reste à faire.
