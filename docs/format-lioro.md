# The `.lioro` file format (version 1)

[Français](format-lioro.fr.md)

This page describes Lioro's show file, so you can build a complete show (tracks, cue types and cues) without opening the app.

## In short

- A `.lioro` file is a **JSON** document in **UTF-8**. Indentation doesn't matter.
- It holds **one show**: a list of **cue types**, and a list of **tracks**, each with its own **cues**.
- A cue is placed **in seconds from the start of the track's media**. Lioro works out its timecode from the track's start timecode.
- Lioro **fills in and fixes** the file when it opens it: missing fields get their default value, invalid ones are replaced. It's still better to write every field.

## Overall structure

```json
{
  "version": 1,
  "name": "Show name",
  "cueTypes": [ /* CueType */ ],
  "tracks": [ /* Track */ ],
  "currentTrackId": "a track id, or null"
}
```

| Field | Type | Rule |
|---|---|---|
| `version` | number | Always `1`. |
| `name` | string | Show name. Default: `"Show"`. |
| `cueTypes` | array of CueType | The cue types. **If it's missing or empty, Lioro uses the 6 default types** (see below). |
| `tracks` | array of Track | The tracks, in list order. A track without an `id` (string) is ignored. |
| `currentTrackId` | string or `null` | Track selected when the show opens. With an unknown id or `null`, it's the first track. |

## Cue type (`CueType`)

```json
{ "id": "lighting", "name": "Lighting", "color": "#ef4444", "shape": "triangle",
  "visible": true, "locked": false, "countdown": true, "osc": "" }
```

| Field | Type | Rule |
|---|---|---|
| `id` | string | **Required and unique.** Cues point to it with their `type` field. Lowercase letters without spaces work best. |
| `name` | string | Displayed name. Default: `"Type"`. |
| `color` | string | CSS color, `#rrggbb`. Default: `"#94a3b8"`. |
| `shape` | string | Marker shape: `"triangle"`, `"circle"`, `"square"`, `"shield"` or `"diamond"`. Default: `"triangle"`. |
| `visible` | boolean | Whether cues of this type are shown. Default: `true`. |
| `locked` | boolean | Whether cues of this type are protected from editing in the app. Default: `false`. |
| `countdown` | boolean | Whether there's a countdown before cues of this type. Default: `true`. |
| `osc` | string | OSC message sent when a cue of this type goes by, or `""` for none. See "OSC message". |

A new show starts with these types:

| id | name | color | shape |
|---|---|---|---|
| `lighting` | Lighting | `#ef4444` | triangle |
| `video` | Video | `#f97316` | triangle |
| `pyro` | Pyro | `#22c55e` | triangle |
| `choreo` | Choreo | `#eab308` | triangle |
| `automation` | Automation | `#38bdf8` | triangle |
| `audio` | Audio | `#60a5fa` | circle |

The app offers two more as templates: `stage` (Stage, `#c084fc`, circle) and `notes` (Notes, `#94a3b8`, square). You can add any others you like. Keys 1 to 9 create a cue of the 1st to 9th **visible** type, in `cueTypes` order.

### OSC message

A type's `osc` field holds an OSC address followed by its arguments, for example:

```
/gma3/cmd "Go+ Sequence {label}"
```

Lioro fills in these placeholders as each cue goes by:

| Placeholder | Value |
|---|---|
| `{label}` | Cue label |
| `{type}` | Type name |
| `{tc}` | Cue timecode |
| `{fade}` | Fade time (s) |
| `{track}` | Track name |
| `{n}` | Cue number within the track |

## Track (`Track`)

```json
{
  "id": "t1",
  "name": "Opening",
  "media": "/Users/foh/Show/Media/01 Opening.wav",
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

| Field | Type | Rule |
|---|---|---|
| `id` | string | **Required and unique** in the show. A duplicate gets a new id. |
| `name` | string | Displayed name. Default: `"Track"`, in the app's language. |
| `media` | string or `null` | Path to the audio file (WAV, AIFF, MP3, FLAC, M4A…). See "Media paths". `null` means a track without audio. |
| `duration` | number (s) | Media duration. **Write `0` if you don't know it**: Lioro measures it when it decodes the media. Without media, the timeline runs until 5 s after the last cue. |
| `tcStart` | string | Timecode at the **start of the media**, `"HH:MM:SS:FF"`. Default: `"01:00:00:00"`. Frames go from 0 to `fps - 1` (0 to 29 at 29.97). An invalid timecode is replaced with `"01:00:00:00"`. |
| `fps` | number | Timecode frame rate: `24`, `25`, `29.97` (drop-frame) or `30`. Default: `25`. |
| `preRoll` | number (s) | Timecode sent before the media starts, with no sound. `0` for none, 3600 at most. |
| `audio` | string | Media channels to play: `"stereo"`, `"left"` or `"right"`. A single channel is sent to both sides. |
| `ltcChannel` | string | Media channel that carries recorded LTC, which is never played: `"none"`, `"left"` or `"right"`. |
| `ltcFile` | string or `null` | Separate file that carries only LTC, aligned with the start of the media. When it's set, `ltcChannel` is forced to `"none"`. |
| `tcSource` | string | `"generator"`: `tcStart` and `fps` are used as written. `"striped"`: Lioro reads the timecode from the recorded LTC (`ltcChannel` or `ltcFile`) and **overwrites `tcStart` and `fps`**. Without recorded LTC, `"striped"` goes back to `"generator"`. |
| `video` | string or `null` | Linked video (MP4 or MOV in H.264 / HEVC, WebM; no ProRes). |
| `videoOffset` | number (s) | Video offset. A positive value starts it later than the audio. |
| `tempo` | object or `null` | Beat grid, used for cue snapping and the click track. See below. |
| `cues` | array of Cue | The track's cues, **sorted by ascending `time`**. |

`tempo`:

```json
{ "bpm": 120, "offset": 0.5, "beats": 4 }
```

- `bpm`: from 20 to 400. Outside that range, the tempo is ignored.
- `offset`: position (s) of the first beat of a bar.
- `beats`: beats per bar, from 1 to 16.

## Cue (`Cue`)

```json
{ "id": "c1", "time": 12.4, "type": "lighting", "label": "Q12 Blackout", "fade": 2, "note": "" }
```

| Field | Type | Rule |
|---|---|---|
| `id` | string | Unique in the show. If it's missing or already used, Lioro creates a new one. |
| `time` | number (s) | **Required**: without it, the cue is ignored. Position from the start of the media, from `-preRoll` to `duration`. |
| `type` | string | The `id` of a type in `cueTypes`. An unknown type is still shown, in gray, but it's best avoided. |
| `label` | string | Label, such as the cue number on the desk. |
| `fade` | number (s) | Fade time, shown on the timeline. `0` for none. |
| `note` | string | Free text. |

Lioro **sorts cues by `time`** when it opens the file, since their order drives the numbering, the list and the "next cue". Writing them in order still makes the file easier to read.

## Working out `time` from a timecode

```
time = (frames(cue TC) - frames(tcStart)) / real frame rate
```

- **Real frame rate**: 24, 25 or 30. At 29.97, it's `30000 / 1001`.
- **Frames in an `HH:MM:SS:FF` timecode**:
  - at 24, 25 or 30: `((HH × 3600) + (MM × 60) + SS) × fps + FF`
  - at 29.97 drop-frame:
    ```
    minutes = HH × 60 + MM
    frames  = ((HH × 3600) + (MM × 60) + SS) × 30 + FF - 2 × (minutes - floor(minutes / 10))
    ```
- To stay **frame-accurate**, write `time` as a whole number of frames divided by the real frame rate. At 29.97, don't round it to a few decimals.

Examples with `tcStart` = `01:00:00:00`:

| Frame rate | Cue TC | `time` |
|---|---|---|
| 25 | `01:00:12:10` | `(12 × 25 + 10) / 25` = `12.4` |
| 30 | `01:01:00:15` | `(60 × 30 + 15) / 30` = `60.5` |
| 25 | `00:59:58:00` | `-2` (in the pre-roll, so `preRoll` must be at least 2) |

## Media paths

Paths (`media`, `video`, `ltcFile`) should be **absolute**, with the system's own separator: `/` on Mac, and `\` on Windows, written `\\` in JSON.

If a file isn't where its path says, Lioro looks for one with the **same name**, in this order:

1. the folder that holds the `.lioro` file;
2. a `Médias` folder next to it;
3. a `Media` folder next to it.

"Collect the show and its media" puts the copies in one of those last two folders, depending on the app's language. For a show that travels well, keep the media in `Media/` next to the file. Lioro writes the paths it finds as absolute paths the next time it saves the show.

## Full example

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
      "name": "Opening",
      "media": "/Users/foh/Concert 2027/Media/01 Opening.wav",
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
        { "id": "t1c1", "time": -2, "type": "notes", "label": "Wait for the go", "fade": 0, "note": "" },
        { "id": "t1c2", "time": 0, "type": "lighting", "label": "1", "fade": 3, "note": "House to black" },
        { "id": "t1c3", "time": 12.4, "type": "video", "label": "Screens intro", "fade": 0, "note": "" },
        { "id": "t1c4", "time": 48, "type": "pyro", "label": "Gerbs", "fade": 0, "note": "Check the area is clear" },
        { "id": "t1c5", "time": 48, "type": "lighting", "label": "2", "fade": 0, "note": "" }
      ]
    },
    {
      "id": "t2",
      "name": "Track 2",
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

The second track has no audio yet. You can link a file later in the app ("Locate…"), and its cues stay where they are.

## Before you hand over a file

- [ ] Valid JSON, in UTF-8, with the `.lioro` extension.
- [ ] `version` is `1`.
- [ ] Every `id` is unique: cue types, tracks, cues.
- [ ] Every cue's `type` exists in `cueTypes`.
- [ ] Cues are sorted by ascending `time`, with `time` ≥ `-preRoll`.
- [ ] `tcStart` is written `HH:MM:SS:FF`, with a frame number below the frame rate.
- [ ] `fps` is `24`, `25`, `29.97` or `30`.
- [ ] Media paths are absolute, or the files are in `Media/` next to the show.
