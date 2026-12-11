# Labo métré (TI-661)

Le labo compare des configurations de lecture sur de vrais plans avec des
verdicts humains. Un recadrage n’est pas noté : la vérité porte sur le
document entier.

## Lancer le labo

Réserver un dossier de sortie privé, hors du jeu de données. Reporter ce chemin dans `TAKEOFF_LAB_OUTPUT_DIR`, configurer
`TAKEOFF_LAB_DATASET_DIR` sur le dataset L0, puis lancer `npm run dev:chatgpt`.
Pour un appel Decisions autorisé, injecter uniquement
`OPENAI_DECISIONS_API_KEY` et activer `MERGEONE_OPENAI_DECISIONS`.

## Clé API OpenAI

La clé API est choisie explicitement pour chaque configuration. Le compte du
membre paie la requête ; lancer l’essai autorise aussi la transmission du plan
à OpenAI pour compter l’entrée. Une consommation à confirmer reste à
rapprocher de l’usage du compte.
