# Lire un métré depuis un agent du poste

L’écran de revue du métré propose **Exploiter les tracés**, puis **Exporter le métré pour un agent du poste**. Le fichier `.mergeone.json` contient les quantités retenues, les tracés et la référence de la feuille. Les quantitatifs de commande et les contrôles de murs utilisent le même format.

Depuis une copie installée de MergeOne, déclarez le serveur local dans Codex en indiquant le chemin absolu du script et de chaque export à ouvrir.

```sh
codex mcp add mergeone -- node /chemin/mergeone/tools/mcp/mergeone.mjs --file /chemin/metre-p1.mergeone.json
```

Claude Desktop accepte la même commande dans sa configuration.

```json
{
  "mcpServers": {
    "mergeone": {
      "command": "node",
      "args": ["/chemin/mergeone/tools/mcp/mergeone.mjs", "--file", "/chemin/metre-p1.mergeone.json"]
    }
  }
}
```

L’agent appelle `mergeone_list` puis `mergeone_read`. Le serveur lit les fichiers indiqués au lancement. L’agent traite les données métier de ces fichiers selon les réglages de son application.

Pour lire la feuille actuellement affichée, l’argument `--file` est facultatif. Appelez `mergeone_pair`, puis ouvrez **Agent du poste** dans MergeOne. Saisissez le code et choisissez le dossier de session que le serveur a indiqué. Sur macOS, **⌘⇧G** permet de saisir son chemin dans le sélecteur. Le navigateur doit prendre en charge le choix d’un dossier local.

Chaque code lie un seul onglet. Une fois l’écran autorisé, `mergeone_page_tools` donne les outils de lecture disponibles et `mergeone_call_page_tool` appelle l’outil choisi. Le changement de feuille, la fermeture de la liaison ou l’expiration au bout de 30 minutes interrompt cet accès. Appelez de nouveau `mergeone_pair` pour autoriser une autre feuille. [Transport stdio du protocole MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
