<div align="center">

<img src="../build/icon.png" width="128" alt="Icône de Lioro">

# Lioro

**Le lecteur de show audio qui garde les cues et le timecode calés sur la musique.**

[![Dernière version](https://img.shields.io/github/v/release/TelioTortay/Lioro?label=version&color=5b45f5)](https://github.com/TelioTortay/Lioro/releases/latest)
[![Licence : GPL v3](https://img.shields.io/badge/licence-GPL_v3-5b45f5)](../LICENSE)

macOS (Apple Silicon), Windows et Linux · en français et en anglais

[Télécharger](https://github.com/TelioTortay/Lioro/releases) · [English](../README.md) · [Signaler un problème](https://github.com/TelioTortay/Lioro/issues)

</div>

![Lioro en lecture : les morceaux à gauche, la waveform et les cues au centre, la liste des cues à droite](images/fr/lioro.png)

On charge ses morceaux, on pose ses cues sur la waveform, on lance. Lioro envoie le timecode à la console lumière, au serveur vidéo ou à tout ce qui l'écoute, et toute l'équipe voit ce qui arrive.

## Ce qu'il sait faire

### Les cues

- Une touche de `1` à `9` pendant la lecture : la cue est posée. On la nomme, et on continue.
- Chaque type de cue a sa ligne sur la timeline : lumière, vidéo, pyro, choré, automation, ou les vôtres.
- Les cues se déplacent à la souris. Elles se calent sur l'image, ou sur le temps si le morceau a un tempo.
- La prochaine cue reste toujours à l'écran, avec son compte à rebours et la durée de son fondu.
- La liste s'importe en CSV, et s'exporte en CSV ou en PDF.

### Le timecode

- En sortie : du **LTC** sur le canal audio de votre choix, de l'**Art-Net Timecode** et du **MTC**, ensemble si besoin.
- En entrée : LTC, Art-Net ou MTC. Avec **Follow TC**, la lecture suit le timecode reçu.
- 24, 25, 29,97 drop-frame et 30 i/s. Chaque morceau a son propre timecode de départ.
- Votre fichier a déjà du LTC sur un canal ? Lioro y lit le timecode de départ et la cadence.

### Le son

![Réglages de la sortie audio : le morceau sur un canal, le LTC sur l'autre](images/fr/sortie-audio.png)

- Jusqu'à trois interfaces audio à la fois. Sur chaque canal : le morceau, le LTC, un clic, ou rien.
- CoreAudio sur Mac ; WASAPI, ASIO ou DirectSound sous Windows ; PipeWire, PulseAudio ou ALSA sous Linux.
- Lit les fichiers WAV, AIFF, MP3, FLAC, M4A/AAC et OGG.

### Une page web pour l'équipe

On active la page web, et tous ceux qui sont sur le réseau suivent le show depuis un téléphone, une tablette ou un autre ordinateur. Il n'y a rien à installer. La page est en lecture seule, donc personne n'arrêtera le show par accident. Chacun choisit les types de cue qui le concernent.

![La page web sur téléphone : liste des cues, actions à venir, waveform](images/fr/page-web.png)

### Et aussi

- Une vidéo muette liée au morceau, qui reste calée sur la lecture. Lioro peut la caler tout seul en comparant les deux bandes-son.
- Le pilotage en OSC et en MIDI, et un message OSC au choix au passage d'une cue.
- L'enchaînement des morceaux, avec un blanc entre chaque.
- « Rassembler », pour réunir le show et tous ses médias dans un seul dossier.

## Installation

Les versions prêtes à l'emploi sont sur la [page des releases](https://github.com/TelioTortay/Lioro/releases).

- **Mac** : Apple Silicon, macOS 13 ou plus récent. Ouvrez le `.dmg` et glissez Lioro dans Applications.
- **Windows** : version 64 bits. Lancez l'installateur. Il n'est pas encore signé, donc SmartScreen peut afficher un avertissement : cliquez sur « Informations complémentaires », puis « Exécuter quand même ».
- **Linux** : 64 bits, avec le paquet qui convient à votre distribution.
  - Flatpak, partout où [Flathub](https://flathub.org/fr/setup) est configuré (Bazzite, SteamOS, Silverblue…) : `flatpak install --user ./Lioro-*.flatpak`
  - Debian 13, Ubuntu 24.04 ou plus récent : `sudo apt install ./Lioro-*.deb`
  - Fedora : `sudo dnf install ./Lioro-*.rpm`
  - Sans rien installer : rendez l'`.AppImage` exécutable et lancez-la.

Si la page est vide, la première version publique n'est pas encore sortie. En attendant, on peut [lancer Lioro depuis les sources](#lancer-lioro-depuis-les-sources).

### Le son sous Linux

Lioro a deux pilotes, dans Réglages › Sortie audio :

- **PipeWire / PulseAudio (partagé)**, par défaut : toutes les sorties du système, en même temps que vos autres logiciels. Avec PipeWire, chaque canal sort tel quel : le LTC ne se retrouve jamais dans la musique. Il faut pour cela `pipewire-alsa` et `pw-dump`, que les paquets amènent avec eux. Sans eux, Lioro passe par PulseAudio, en stéréo seulement.
- **ALSA (direct)** : tous les canaux de l'interface, pour Lioro seul. Si elle est « utilisée par un autre logiciel », c'est le serveur de son du système qui la tient : désactivez le profil de cette interface dans vos réglages audio.

## Avant de l'emmener sur un show

Essayez-le d'abord avec votre matériel, comme n'importe quel nouvel outil. Si quelque chose cloche, [ouvrez un ticket](https://github.com/TelioTortay/Lioro/issues).

## Piloter Lioro en OSC

Activez l'entrée OSC dans Réglages › Commandes, puis envoyez :

| Adresse | Effet |
|---|---|
| `/lioro/play`, `/lioro/pause`, `/lioro/toggle`, `/lioro/stop` | Lecture, pause, bascule, arrêt |
| `/lioro/start` | Retour au début du morceau |
| `/lioro/track <n>` | Aller au morceau *n* |
| `/lioro/next`, `/lioro/prev` | Morceau suivant ou précédent |
| `/lioro/cue/next`, `/lioro/cue/prev` | Cue suivante ou précédente |
| `/lioro/seek <secondes>` | Aller à un endroit du morceau |
| `/lioro/follow`, `/lioro/follow/on`, `/lioro/follow/off` | Follow TC |

Les mêmes actions s'attribuent en MIDI : cliquez sur « Apprendre », puis appuyez sur le bouton de votre contrôleur.

## Lancer Lioro depuis les sources

Il faut [Node.js](https://nodejs.org/fr) 24 ou plus récent.

```sh
git clone https://github.com/TelioTortay/Lioro.git
cd Lioro
npm install
npm start
```

| Commande | Effet |
|---|---|
| `npm test` | Lance les tests automatiques |
| `npm run stress` | Malmène le moteur avec des entrées aléatoires |
| `npm run typecheck` | Vérifie les types |
| `npm run dist:win` | Construit l'installateur Windows |
| `npm run dist:linux` | Construit le `.deb`, le `.rpm`, le `.flatpak` et l'`.AppImage` (il faut `rpmbuild`, `flatpak-builder` et le dépôt Flathub) |
| `npm run dist:mac:dmg` | Construit l'app Mac, sans notarisation |

Lioro est écrit en TypeScript, avec Electron et Preact. Le moteur audio tourne dans son propre processus : si l'interface rame, le son continue. Le LTC est écrit dans le même buffer que la musique, échantillon par échantillon. C'est ce qui les garde ensemble.

Un show est un simple fichier JSON, et [son format est documenté](format-lioro.fr.md) : vous pouvez en générer avec vos propres outils. Les bugs, les idées et les pull requests sont les bienvenus, en français comme en anglais.

## Et l'IA dans tout ça ?

L'essentiel du code de Lioro a été écrit avec Claude, l'assistant d'Anthropic. C'est moi qui décide de ce que fait l'app, de son allure et de son comportement en régie, et je l'essaie moi-même.

Le timecode est couvert par des tests automatiques : le LTC généré, par exemple, est redécodé et vérifié à toutes les cadences. Ils sont dans [`src/tools/selftest.ts`](../src/tools/selftest.ts) si vous voulez y jeter un œil. Et si quelque chose vous paraît bizarre, ouvrez un ticket.

## Licence

Lioro est un logiciel libre, sous [GNU GPL v3](../LICENSE). Copyright © 2026 Télio Tortay.

Il s'appuie sur le travail d'autres personnes : [Electron](https://github.com/electron/electron), [audify](https://github.com/almoghamdani/audify), [RtAudio](https://github.com/thestk/rtaudio), [Opus](https://opus-codec.org), l'[ASIO SDK de Steinberg](https://www.steinberg.net/developers/), [node-bindings](https://github.com/TooTallNate/node-bindings), [file-uri-to-path](https://github.com/TooTallNate/file-uri-to-path), [Preact](https://github.com/preactjs/preact) et la police [Archivo](https://github.com/Omnibus-Type/Archivo). Leurs licences sont dans [THIRD_PARTY_LICENSES.md](../THIRD_PARTY_LICENSES.md).

ASIO est une marque et un logiciel de Steinberg Media Technologies GmbH.
