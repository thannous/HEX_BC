# TI-685 — compatibilité réseau × matériau et acceptation technique

La reconnaissance d’un diamètre ne suffit pas à autoriser l’emploi du matériau.

Le texte gaz de référence est l’[arrêté du 23 février 2018, art. 10.1.2](https://www.legifrance.gouv.fr/loda/id/JORFTEXT000036667631).
Les hypothèses pour le gaz ERP, le cuivre enterré, les systèmes RIA et le PE
d’évacuation EN 1519 demandent leur propre validation.

Le motif de dérogation et sa justification doivent rester internes lors de
l’édition d’un document client.

Le recalcul d’un job non appliqué doit invalider une justification ou un
override attaché aux anciennes clés de règle ; un job appliqué reste figé.

## Inox d'évacuation : table provisoire

La [documentation Blücher EuroPipe v24](https://www.blucher.fr/dfsmedia/0533dbba17714b1ab581ab07a4cbb521/642018-source/638785985830000000/blucher-europipe-catalogue-v24.pdf)
fonde la série d’évacuation NF EN 1124. L’équivalence DN90 → Ø82 reste à
recouper auprès d’un second fabricant. La table provisoire justifie une revue
technique de l’inox en évacuation avant acceptation. Les condensats peuvent
être relevés ou gravitaires, d’où l’examen des deux familles de séries.

Avant publication de l’application, appliquer la
[migration des décisions réseau et matériau](../../supabase/migrations/20261107123425_takeoff_network_material_decisions.sql)
sur la cible, car les lectures utilisent sa nouvelle colonne.
