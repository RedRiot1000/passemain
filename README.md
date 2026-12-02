# PasseMain

Un PC que tout un groupe d'amis peut piloter à distance, **un seul à la fois**.
Le PC partagé lance `PasseMain.exe` ; les amis ouvrent un lien dans leur navigateur, voient l'écran en direct, prennent la main, puis la rendent.

- **Télécharger** : [PasseMain.zip](https://github.com/RedRiot1000/passemain/releases/latest/download/PasseMain.zip) (Windows 10 / 11), dézipper, lancer `PasseMain.exe`.
- **Mode d'emploi** : `MODE-D-EMPLOI.html`, dans le dossier dézippé.
- **Mises à jour** : automatiques à chaque lancement.

## Comment c'est fait

| Dossier | Rôle |
|---|---|
| `main.js`, `host/` | Appli hôte (Electron) : capture d'écran, diffusion WebRTC, qui a la main |
| `web/` | Page des joueurs |
| `helper/` | Envoi du clavier et de la souris à Windows (C#) |
| `updater.js` | Mise à jour automatique depuis les versions publiées ici |
| `telephone/` | Relais de réveil à distance (vieux téléphone Android, Termux) |
| `docs/` | Page « Réveiller le PC » |

Fabriquer : `npm install` puis `.\build.ps1` (il faut `cloudflared.exe` dans `bin/`). Tester sans fenêtre : `npm run selftest`.

Celui qui a la main contrôle tout le PC partagé : ne donnez le lien qu'à des gens de confiance.
