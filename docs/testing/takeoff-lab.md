# Labo métré (TI-661)

Le labo compare des configurations de lecture sur de vrais plans avec des
verdicts humains. Un recadrage n’est pas noté : la vérité porte sur le
document entier.

## Lancer le labo

Réserver une sortie Storage Guard pour les essais, hors du dataset L0 :

```sh
python3 /Users/timax/Projects/infra-ops/storage-guard/storage_guard.py begin \
  --repo mergeone --run takeoff-lab-<AAAAMMJJ> --kind source --expected-bytes <n>
```

Reporter le `run_path` dans `TAKEOFF_LAB_OUTPUT_DIR`, configurer
`TAKEOFF_LAB_DATASET_DIR` sur le dataset L0, puis lancer `npm run dev:chatgpt`.
Pour un appel Decisions autorisé, injecter uniquement
`OPENAI_DECISIONS_API_KEY` et activer `MERGEONE_OPENAI_DECISIONS`.

Toutes les routes doivent vérifier l’identité locale, le rôle administrateur
et, pour les écritures, l’origine avant tout accès ou dépense.

## Clé API OpenAI

La clé API est choisie explicitement pour chaque configuration. Le compte du
membre paie la requête ; lancer l’essai autorise aussi la transmission du plan
à OpenAI pour compter l’entrée. Une consommation à confirmer reste à
rapprocher de l’usage du compte.

Le comptage et la génération doivent utiliser le même texte, uniquement une
fois par configuration préparée, et un refus de lancement doit rester hors
cache.

Les fixtures de recette vérifient le câblage avec un fournisseur et un
Trousseau simulés.
