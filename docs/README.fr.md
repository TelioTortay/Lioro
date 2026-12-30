# Lioro (documentation en français)

[English README](../README.md)

Lecteur de show audio pour la régie : une liste de morceaux, des **cues** posées sur la waveform, et un **timecode** qui suit la lecture à l'image près, envoyé en **LTC** sur une carte son, en **Art-Net Timecode** sur le réseau et/ou en **MTC**. Lioro peut aussi **suivre un timecode reçu** (Follow TC). Sous macOS (Apple Silicon) et Windows.

## Fonctions

- **Show** (`.lioro`, ouvert par double-clic, avec sa propre icône) : morceaux dans l'ordre, chacun avec son média, son **timecode de départ** (par défaut 01:00:00:00, 02:00:00:00…), sa **cadence** (24, 25, 29.97 DF, 30), ou les deux lus dans un **LTC enregistré** (un canal du média, ou un **fichier LTC séparé**, jamais joués), un **pré-roll** (timecode envoyé avant le début du média, audio muet), une **vidéo liée** facultative et un **tempo**. Enregistrement automatique ; un show sans nom est conservé dans les données de l'app.
- **Cues** : ajoutées en lecture avec les boutons du haut ou les touches **1 à 9**, nommées à la volée. Sur la timeline : sélection, déplacement à la souris (calé sur l'image, ou sur les temps du morceau), fondu affiché. Dans la liste : temps (en TC), type, nom et fondu modifiables d'un clic. Grand affichage « Standby » de la prochaine cue, avec compte à rebours et barre de fondu. Annuler / rétablir.
- **Types de cue** (⌘T) : nom, couleur, forme du repère (page web), masqué, verrouillé, compte à rebours, message OSC envoyé au passage de la cue.
- **Sortie audio** : jusqu'à **3 interfaces** ; chaque canal reçoit le morceau (gauche, droite, mono), le **LTC**, un **clic** calé sur le tempo, ou rien. 44,1 / 48 / 96 kHz ; WASAPI, ASIO ou DirectSound sous Windows, CoreAudio sur Mac. Volumes OUT et LTC dans la barre du bas.
- **Timecode en sortie** : LTC (SMPTE 12M, biphase), Art-Net (OpCode 0x9700, Stream ID Art-Net 4, interface réseau et destination au choix, broadcast par défaut) et MTC (quarter frames, full frame). En pause : arrêté ou figé. Décalage de sortie en images.
- **Timecode en entrée** : Art-Net, MTC ou LTC (entrée audio). Le timecode reçu s'affiche en deuxième tête de lecture ; avec **Follow TC**, la lecture le suit (lancement, recalage, pause). Le morceau n'est jamais choisi d'après le timecode.
- **Commandes** : entrée **OSC** (`/lioro/play`, `/lioro/track <n>`, `/lioro/follow`…) et **MIDI** par apprentissage ; **sortie OSC** au passage des cues. **Setlist** : enchaînement du morceau suivant après un blanc.
- **Fichiers** : import de cues en **CSV**, avec les colonnes en français ou en anglais (morceaux créés au besoin, fichiers audio retrouvés par leur nom) ; export de la liste des cues en PDF ou CSV ; « Rassembler » le show et ses médias ; médias déplacés retrouvés.
- **Vidéo liée** (muette, en vignette sous les morceaux, agrandie au centre d'un clic) : calée sur la lecture, sans saccade après un déplacement. Outils de calage : waveform du son de la vidéo superposée à celle du morceau, **calage automatique** d'après ce son, décalage à l'image près (boutons, poignée à glisser, ou Alt + glisser sur la timeline).
- **Page web** en lecture seule pour les téléphones, tablettes et autres postes : cues filtrées par type, timecode, prochaine cue, **séquence des actions à venir** (barres sur une échelle de temps qui défile), waveform. Chaque type de cue y a son propre segment : des cues lancées ensemble restent toutes visibles. Même disposition que l’app sur grand écran.
- **Langues** : français et anglais, dans l'app (Réglages › Langue, automatique par défaut) et sur la page web (langue de chaque appareil, modifiable sur place).
- Formats : WAV, AIFF, MP3, FLAC, M4A/AAC, OGG ; vidéo MP4, MOV, WebM.

## Fonctionnement (pour le développement)

- **Trois processus** : l'interface (Preact), le processus principal (fichiers, menus, cache) et un **processus audio** isolé (`utilityProcess`, `src/audio/`). Le processus audio remplit les buffers des interfaces (module natif `audify` = RtAudio), envoie l'Art-Net et l'OSC des cues, reçoit l'Art-Net et le LTC entrants, et fait le suivi du timecode (Follow TC) : rien de ce que fait l'interface (décodage, dessin, sauvegarde) ne peut le retarder. S'il s'arrête, il est relancé.
- **Médias** : décodés une fois par le navigateur (`decodeAudioData`, rééchantillonné au taux du moteur), mis en cache en PCM float32 (`<données>/Lioro/cache`, 4 Go au plus, les moins utilisés partent). Le morceau en cours est décodé d'abord, les autres en arrière-plan.
- **Vidéo** : un `<video>` muet suit la position du moteur (`src/shared/videosync.ts`). Un déplacement se fait en avance de la durée d'un seek (mesurée), la vidéo démarre quand l'audio l'atteint, puis l'écart (mesuré sur les images affichées, `requestVideoFrameCallback`) est rattrapé par la vitesse (±8 %). Le son de la vidéo est décodé à 24 kHz pour sa waveform seulement (en cache) ; le calage automatique corrèle les attaques et l'enveloppe de volume des deux sons (`src/shared/align.ts`).
- **Horloge** : la première interface audio active fait foi. Chaque buffer est rendu pour son heure de sortie (file d'attente et latence de l'interface comprises) ; le transport suit la position réellement jouée. Le LTC est calculé **échantillon par échantillon à partir de la position de lecture** : chaque trame commence exactement au début de son image, dans le même buffer que l'audio. L'Art-Net est lu sur la même horloge, donc aligné sur ce qu'on entend.
- **Langues** : tous les textes sont dans `src/shared/i18n/` (`fr.ts`, langue de référence, et `en.ts`). Pour en ajouter une : copier `en.ts`, le traduire, puis l'inscrire dans `LANGS` et `DICTS` (`index.ts`) ; un texte manquant empêche la compilation. Le moteur audio et les serveurs n'envoient que des messages codés (`messages.ts`).
- Autotests (`npm test`) : aller-retour TC (dont drop-frame), LTC généré puis **décodé** à 24 / 25 / 29.97 / 30 i/s (en bloc et en continu), audio à la bonne position, pré-roll, dérive de 200 ppm de l'horloge de la carte et rappels en retard sans saut, Art-Net (envoi et réception), MTC (envoi, lecture, planification), suivi du timecode reçu, OSC, tempo et clic, types de cue et fondus, calage de la vidéo sur la lecture (seeks lents simulés) et calage automatique sur son son, import / export CSV, rassemblement des médias, langues (textes complets, choix automatique, exports relus d'une langue à l'autre).

```sh
npm install
npm start            # build + app
npm test             # autotests du moteur
npm run icon         # régénère build/icon.* (app) et build/lioro.* (fichiers de show)
npm run dist:mac:dmg # sur un Mac : app Mac (electron-builder)
npm run dist:win     # sous Windows : installateur
```

`LIORO_APPDATA=<dossier>` : dossier de données séparé (essais). `LIORO_SNAPSHOT=<fichier.png>` : capture de la fenêtre après le démarrage, puis fermeture (essais).
