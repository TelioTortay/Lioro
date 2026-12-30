# Format de fichier `.lioro` (version 1)

[English](format-lioro.md)

Ce document décrit le fichier de show de **Lioro**, un lecteur de show audio pour la régie de spectacle. Il permet
de produire un show complet (morceaux, types de cue, cues) sans passer par l'application.

## En bref

- Un fichier `.lioro` est un **document JSON** encodé en **UTF-8**, avec l'extension `.lioro`. L'indentation ne compte pas.
- Il décrit **un show** : des **types de cue**, et une liste de **morceaux** qui portent chacun leurs **cues**.
- Une cue est placée **en secondes depuis le début du média** du morceau. Son timecode est calculé par Lioro
  à partir du timecode de départ du morceau.
- Lioro **complète et corrige** le fichier à l'ouverture : un champ absent prend sa valeur par défaut, une
  valeur invalide est remplacée. Il vaut quand même mieux écrire tous les champs.

## Structure générale

```json
{
  "version": 1,
  "name": "Nom du show",
  "cueTypes": [ /* CueType */ ],
  "tracks": [ /* Track */ ],
  "currentTrackId": "id d'un morceau, ou null"
}
```

| Champ | Type | Règle |
|---|---|---|
| `version` | nombre | Toujours `1`. |
| `name` | texte | Nom du show. Par défaut : `"Show"`. |
| `cueTypes` | tableau de CueType | Les types de cue. **S'il est absent ou vide, Lioro met les 6 types par défaut** (voir plus bas). |
| `tracks` | tableau de Track | Les morceaux, dans l'ordre de la liste. Un morceau sans `id` (texte) est ignoré. |
| `currentTrackId` | texte ou `null` | Morceau sélectionné à l'ouverture. Un id inconnu ou `null` donne le premier morceau. |

## Type de cue (`CueType`)

```json
{ "id": "lighting", "name": "Lighting", "color": "#ef4444", "shape": "triangle",
  "visible": true, "locked": false, "countdown": true, "osc": "" }
```

| Champ | Type | Règle |
|---|---|---|
| `id` | texte | **Obligatoire et unique.** Les cues s'y réfèrent par leur champ `type`. Lettres minuscules sans espace conseillées. |
| `name` | texte | Nom affiché. Par défaut : `"Type"`. |
| `color` | texte | Couleur CSS `#rrggbb`. Par défaut : `"#94a3b8"`. |
| `shape` | texte | Forme du repère : `"triangle"`, `"circle"`, `"square"`, `"shield"` ou `"diamond"`. Par défaut : `"triangle"`. |
| `visible` | booléen | Cues de ce type affichées. Par défaut : `true`. |
| `locked` | booléen | Cues de ce type non modifiables dans l'app. Par défaut : `false`. |
| `countdown` | booléen | Compte à rebours avant les cues de ce type. Par défaut : `true`. |
| `osc` | texte | Message OSC envoyé au passage d'une cue de ce type ; `""` pour aucun. Voir « Message OSC ». |

Types par défaut d'un nouveau show :

| id | name | color | shape |
|---|---|---|---|
| `lighting` | Lighting | `#ef4444` | triangle |
| `video` | Video | `#f97316` | triangle |
| `pyro` | Pyro | `#22c55e` | triangle |
| `choreo` | Choreo | `#eab308` | triangle |
| `automation` | Automation | `#38bdf8` | triangle |
| `audio` | Audio | `#60a5fa` | circle |

Deux autres types sont proposés dans l'app comme modèles : `stage` (Stage, `#c084fc`, circle) et `notes`
(Notes, `#94a3b8`, square). On peut créer librement d'autres types. Les touches 1 à 9 créent une cue du 1er au 9e type **visible**, dans
l'ordre de `cueTypes`.

### Message OSC

Le champ `osc` d'un type contient une adresse OSC suivie d'arguments, par exemple :

```
/gma3/cmd "Go+ Sequence {label}"
```

Lioro remplace ces champs au passage de chaque cue :

| Champ | Valeur |
|---|---|
| `{label}` | Libellé de la cue |
| `{type}` | Nom du type |
| `{tc}` | Timecode de la cue |
| `{fade}` | Durée de fondu (s) |
| `{track}` | Nom du morceau |
| `{n}` | Numéro de la cue dans le morceau |

## Morceau (`Track`)

```json
{
  "id": "t1",
  "name": "Ouverture",
  "media": "/Users/regie/Show/Médias/01 Ouverture.wav",
  "duration": 0,
  "tcStart": "01:00:00:00",
  "fps": 25,
  "preRoll": 0,
  "audio": "stereo",
  "ltcChannel": "none",
  "ltcFile": null,
  "tcSource": "generator",
  "video": null,
  "videoOffset": 0,
  "tempo": null,
  "cues": [ /* Cue */ ]
}
```

| Champ | Type | Règle |
|---|---|---|
| `id` | texte | **Obligatoire et unique** dans le show. Un id en double est remplacé par un nouveau. |
| `name` | texte | Nom affiché. Par défaut : `"Morceau"`, dans la langue de l'app. |
| `media` | texte ou `null` | Chemin du fichier audio (WAV, AIFF, MP3, FLAC, M4A…). Voir « Chemins des médias ». `null` : morceau sans audio. |
| `duration` | nombre (s) | Durée du média. **Mettre `0` si on ne la connaît pas** : Lioro la mesure en décodant le média. Sans média, la timeline s'étend jusqu'à 5 s après la dernière cue. |
| `tcStart` | texte | Timecode au **début du média**, `"HH:MM:SS:FF"`. Par défaut : `"01:00:00:00"`. Images de 0 à `fps - 1` (0 à 29 en 29.97). Un timecode invalide redevient `"01:00:00:00"`. |
| `fps` | nombre | Cadence du timecode : `24`, `25`, `29.97` (drop-frame) ou `30`. Par défaut : `25`. |
| `preRoll` | nombre (s) | Timecode envoyé avant le début du média, son muet. `0` : aucun. Au plus 3600. |
| `audio` | texte | Canaux du média joués : `"stereo"`, `"left"` ou `"right"`. Un canal seul est envoyé des deux côtés. |
| `ltcChannel` | texte | Canal du média qui porte un LTC enregistré, jamais joué : `"none"`, `"left"` ou `"right"`. |
| `ltcFile` | texte ou `null` | Fichier séparé qui ne porte que le LTC, aligné sur le début du média. S'il est renseigné, `ltcChannel` est forcé à `"none"`. |
| `tcSource` | texte | `"generator"` : `tcStart` et `fps` font foi. `"striped"` : Lioro lit le timecode dans le LTC enregistré (`ltcChannel` ou `ltcFile`) et **réécrit `tcStart` et `fps`**. Sans LTC enregistré, `"striped"` redevient `"generator"`. |
| `video` | texte ou `null` | Vidéo liée (MP4, MOV en H.264 / HEVC, WebM ; pas de ProRes). |
| `videoOffset` | nombre (s) | Décalage de la vidéo : positif, elle commence plus tard que l'audio. |
| `tempo` | objet ou `null` | Grille de temps (aimantation des cues, piste de clic). Voir ci-dessous. |
| `cues` | tableau de Cue | Les cues du morceau, **triées par `time` croissant**. |

`tempo` :

```json
{ "bpm": 120, "offset": 0.5, "beats": 4 }
```

- `bpm` : entre 20 et 400, sinon le tempo est ignoré.
- `offset` : position (s) d'un premier temps de mesure.
- `beats` : temps par mesure, de 1 à 16.

## Cue (`Cue`)

```json
{ "id": "c1", "time": 12.4, "type": "lighting", "label": "Q12 Blackout", "fade": 2, "note": "" }
```

| Champ | Type | Règle |
|---|---|---|
| `id` | texte | Unique dans le show. Si absent ou en double, Lioro en crée un nouveau. |
| `time` | nombre (s) | **Obligatoire** : sans lui, la cue est ignorée. Position depuis le début du média, de `-preRoll` à `duration`. |
| `type` | texte | `id` d'un type de `cueTypes`. Un type inconnu reste affiché, en gris : à éviter. |
| `label` | texte | Libellé (par exemple le numéro de la cue console). |
| `fade` | nombre (s) | Durée de fondu, affichée sur la timeline. `0` : aucune. |
| `note` | texte | Note libre. |

Lioro **trie les cues par `time`** à l'ouverture (l'ordre sert à la numérotation, à la liste et à la « prochaine
cue »). Les écrire déjà triées reste préférable : le fichier se relit mieux.

## Calculer `time` depuis un timecode

```
time = (images(TC de la cue) - images(tcStart)) / cadence réelle
```

- **Cadence réelle** : 24, 25 ou 30 ; en 29.97, `30000 / 1001`.
- **Images d'un timecode `HH:MM:SS:FF`** :
  - en 24, 25 ou 30 : `((HH × 3600) + (MM × 60) + SS) × fps + FF` ;
  - en 29.97 drop-frame :
    ```
    minutes = HH × 60 + MM
    images  = ((HH × 3600) + (MM × 60) + SS) × 30 + FF - 2 × (minutes - floor(minutes / 10))
    ```
- Pour rester **à l'image près**, écrire `time` comme un nombre entier d'images divisé par la cadence réelle,
  sans l'arrondir à quelques décimales en 29.97.

Exemples avec `tcStart` = `01:00:00:00` :

| Cadence | TC de la cue | `time` |
|---|---|---|
| 25 | `01:00:12:10` | `(12 × 25 + 10) / 25` = `12.4` |
| 30 | `01:01:00:15` | `(60 × 30 + 15) / 30` = `60.5` |
| 25 | `00:59:58:00` | `-2` (dans le pré-roll : demande `preRoll` ≥ 2) |

## Chemins des médias

Les chemins (`media`, `video`, `ltcFile`) sont de préférence **absolus**, avec le séparateur du système
(`/` sur Mac, `\\` échappé en JSON sur Windows).

Si un fichier est introuvable à son chemin, Lioro cherche un fichier **du même nom** à côté du show, dans cet ordre :

1. le dossier du `.lioro` ;
2. un dossier `Médias` à côté du `.lioro` ;
3. un dossier `Media` à côté du `.lioro`.

« Rassembler le show et ses médias » range les copies dans l'un de ces deux derniers dossiers, selon la langue de l'app.

Un show portable peut donc ranger ses médias dans `Médias/`, à côté du fichier. Les chemins retrouvés sont
réécrits en absolu au premier enregistrement.

## Exemple complet

```json
{
  "version": 1,
  "name": "Concert 2027",
  "cueTypes": [
    { "id": "lighting", "name": "Lighting", "color": "#ef4444", "shape": "triangle", "visible": true, "locked": false, "countdown": true, "osc": "/gma3/cmd \"Go+ Sequence {label}\"" },
    { "id": "video", "name": "Video", "color": "#f97316", "shape": "triangle", "visible": true, "locked": false, "countdown": true, "osc": "" },
    { "id": "pyro", "name": "Pyro", "color": "#22c55e", "shape": "triangle", "visible": true, "locked": false, "countdown": true, "osc": "" },
    { "id": "notes", "name": "Notes", "color": "#94a3b8", "shape": "square", "visible": true, "locked": false, "countdown": false, "osc": "" }
  ],
  "tracks": [
    {
      "id": "t1",
      "name": "Ouverture",
      "media": "/Users/regie/Concert 2027/Médias/01 Ouverture.wav",
      "duration": 0,
      "tcStart": "01:00:00:00",
      "fps": 25,
      "preRoll": 2,
      "audio": "stereo",
      "ltcChannel": "none",
      "ltcFile": null,
      "tcSource": "generator",
      "video": null,
      "videoOffset": 0,
      "tempo": { "bpm": 120, "offset": 0, "beats": 4 },
      "cues": [
        { "id": "t1c1", "time": -2, "type": "notes", "label": "Attente top régie", "fade": 0, "note": "" },
        { "id": "t1c2", "time": 0, "type": "lighting", "label": "1", "fade": 3, "note": "Noir salle" },
        { "id": "t1c3", "time": 12.4, "type": "video", "label": "Intro écrans", "fade": 0, "note": "" },
        { "id": "t1c4", "time": 48, "type": "pyro", "label": "Gerbes", "fade": 0, "note": "Vérifier la zone" },
        { "id": "t1c5", "time": 48, "type": "lighting", "label": "2", "fade": 0, "note": "" }
      ]
    },
    {
      "id": "t2",
      "name": "Titre 2",
      "media": null,
      "duration": 0,
      "tcStart": "02:00:00:00",
      "fps": 25,
      "preRoll": 0,
      "audio": "stereo",
      "ltcChannel": "none",
      "ltcFile": null,
      "tcSource": "generator",
      "video": null,
      "videoOffset": 0,
      "tempo": null,
      "cues": [
        { "id": "t2c1", "time": 5, "type": "lighting", "label": "10", "fade": 1.5, "note": "" }
      ]
    }
  ],
  "currentTrackId": "t1"
}
```

Le deuxième morceau n'a pas encore d'audio. On le relie ensuite dans l'app (« Retrouver… »), et ses cues
restent en place.

## Vérifications avant de livrer un fichier

- [ ] JSON valide, encodé en UTF-8, extension `.lioro`.
- [ ] `version` vaut `1`.
- [ ] `id` uniques : types de cue, morceaux, cues.
- [ ] Chaque `type` de cue existe dans `cueTypes`.
- [ ] Cues triées par `time` croissant, avec `time` ≥ `-preRoll`.
- [ ] `tcStart` au format `HH:MM:SS:FF`, avec des images inférieures à la cadence.
- [ ] `fps` parmi `24`, `25`, `29.97`, `30`.
- [ ] Chemins des médias absolus, ou fichiers placés dans `Médias/` à côté du show.
