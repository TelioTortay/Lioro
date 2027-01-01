<div align="center">

<img src="build/icon.png" width="128" alt="Lioro icon">

# Lioro

**An audio show player that keeps your cues and your timecode in time with the music.**

[![Latest release](https://img.shields.io/github/v/release/TelioTortay/Lioro?label=release&color=5b45f5)](https://github.com/TelioTortay/Lioro/releases/latest)
[![License: GPL v3](https://img.shields.io/badge/license-GPL_v3-5b45f5)](LICENSE)

macOS (Apple Silicon), Windows and Linux · English and French

[Download](https://github.com/TelioTortay/Lioro/releases) · [Français](docs/README.fr.md) · [Report a bug](https://github.com/TelioTortay/Lioro/issues)

</div>

![Lioro playing a track: tracks on the left, waveform and cue timeline in the middle, cue list on the right](docs/images/lioro.png)

Load your tracks, drop cues on the waveform, press play. Lioro sends timecode to the lighting desk, the media server or whatever else is listening, and shows the whole crew what's coming next.

## What it does

### Cues

- Press `1` to `9` during playback to drop a cue, name it, carry on.
- Each cue type gets its own line on the timeline: lighting, video, pyro, choreo, automation, or your own.
- Drag cues to move them. They snap to the frame, or to the beat if the track has a tempo.
- The next cue is always on screen, with a countdown and its fade time.
- Import cues from a CSV file, export them to CSV or PDF.

### Timecode

- Out: **LTC** through any audio channel, **Art-Net Timecode**, and **MTC**. All three can run together.
- In: LTC, Art-Net or MTC. Turn on **Follow TC** and playback chases the incoming timecode.
- 24, 25, 29.97 drop-frame and 30 fps. Every track has its own start time.
- Got a track with LTC already recorded on one side? Lioro reads its start time and frame rate from there.

### Audio

![Audio output settings: the track on one channel, LTC on the other](docs/images/audio-output.png)

- Up to three audio interfaces at once. For every channel, pick the track, LTC, a click, or nothing.
- CoreAudio on Mac. WASAPI, ASIO or DirectSound on Windows. PipeWire, PulseAudio or ALSA on Linux.
- Plays WAV, AIFF, MP3, FLAC, M4A/AAC and OGG.

### A page for the crew

Turn on the web page and anyone on the network can follow the show from a phone, a tablet or another computer. There's nothing to install, and it's read-only, so nobody can stop the show by accident. Everyone picks the cue types they care about.

![The web page on a phone: cue list, upcoming cues, waveform](docs/images/web-page.png)

### And also

- A muted video linked to a track, which stays locked to playback. Lioro can line it up by itself by comparing the two soundtracks.
- OSC and MIDI remote control, and an OSC message of your choice when a cue goes by.
- Setlist mode, to chain tracks with a gap in between.
- "Collect", to put the show and all its media in one folder.

## Install

Builds are on the [releases page](https://github.com/TelioTortay/Lioro/releases).

- **Mac**: Apple Silicon, macOS 13 or later. Open the `.dmg` and drag Lioro to Applications.
- **Windows**: 64-bit. Run the installer. It isn't signed yet, so SmartScreen may show a warning: click "More info", then "Run anyway".
- **Linux**: 64-bit, whichever package suits your distribution.
  - Flatpak, for any distribution with [Flathub](https://flathub.org/setup) set up (Bazzite, SteamOS, Silverblue…): `flatpak install --user ./Lioro-*.flatpak`
  - Debian 13, Ubuntu 24.04 or later: `sudo apt install ./Lioro-*.deb`
  - Fedora: `sudo dnf install ./Lioro-*.rpm`
  - Without installing: make the `.AppImage` executable and run it.

If the page is empty, the first public build isn't out yet. You can still [run it from source](#run-it-from-source).

### Audio on Linux

Lioro has two drivers, in Settings › Audio output:

- **PipeWire / PulseAudio (shared)**, the default: every output of the system, along with your other apps. With PipeWire, each channel goes out untouched, so LTC never ends up in the music. That needs `pipewire-alsa` and `pw-dump`, which the packages bring along. Without them Lioro uses PulseAudio, in stereo only.
- **ALSA (direct)**: all the channels of the interface, for Lioro alone. If the interface is "in use by another app", the system's sound server has it: in your audio settings, turn that interface's profile off.

## Before you use it on a show

Try it on your own rig first, as you would with any new tool. If something doesn't behave, [open an issue](https://github.com/TelioTortay/Lioro/issues).

## Remote control over OSC

Turn on OSC input in Settings › Remote control, then send:

| Address | What it does |
|---|---|
| `/lioro/play`, `/lioro/pause`, `/lioro/toggle`, `/lioro/stop` | Transport |
| `/lioro/start` | Back to the start of the track |
| `/lioro/track <n>` | Go to track *n* |
| `/lioro/next`, `/lioro/prev` | Next or previous track |
| `/lioro/cue/next`, `/lioro/cue/prev` | Next or previous cue |
| `/lioro/seek <seconds>` | Go to a position in the track |
| `/lioro/follow`, `/lioro/follow/on`, `/lioro/follow/off` | Follow TC |

The same actions can be mapped to MIDI: press "Learn", then the button on your controller.

## Run it from source

You need [Node.js](https://nodejs.org) 24 or later.

```sh
git clone https://github.com/TelioTortay/Lioro.git
cd Lioro
npm install
npm start
```

| Command | What it does |
|---|---|
| `npm test` | Runs the automated tests |
| `npm run stress` | Hammers the engine with random input |
| `npm run typecheck` | Checks the types |
| `npm run dist:win` | Builds the Windows installer |
| `npm run dist:linux` | Builds the `.deb`, `.rpm`, `.flatpak` and `.AppImage` (needs `rpmbuild`, `flatpak-builder` and the Flathub remote) |
| `npm run dist:mac:dmg` | Builds the Mac app, without notarization |

Lioro is written in TypeScript, with Electron and Preact. The audio engine runs in its own process, so a busy interface can't hold up the sound. LTC is written into the same buffer as the music, sample by sample, which is what keeps the two together.

Show files are plain JSON, and [the format is documented](docs/format-lioro.md), so you can generate them from your own tools. Most code comments, and the [changelog](CHANGELOG.md) up to 1.2.0, are in French. Issues and pull requests are welcome in either language.

## About AI

Most of Lioro's code was written with Claude, Anthropic's AI assistant. I decide what the app does, how it looks and how it should behave in a control booth, and I try it myself.

The timecode code is covered by automated tests: for example, the LTC it generates is decoded again and checked at every frame rate. You can read them in [`src/tools/selftest.ts`](src/tools/selftest.ts). If you spot something odd, please open an issue.

## License

Lioro is free software, released under the [GNU GPL v3](LICENSE). Copyright © 2026 Télio Tortay.

It's built on other people's work:

| | License |
|---|---|
| [Electron](https://github.com/electron/electron) (with Chromium, Node.js and FFmpeg) | MIT, plus [the licenses of its components](THIRD_PARTY_LICENSES.md#electron-chromium-nodejs-and-ffmpeg) |
| [audify](https://github.com/almoghamdani/audify) | MIT |
| [RtAudio](https://github.com/thestk/rtaudio) | MIT-style |
| [Opus](https://opus-codec.org) | BSD 3-Clause |
| [Steinberg ASIO SDK](https://www.steinberg.net/developers/) (Windows) | GPL v3 option |
| [node-bindings](https://github.com/TooTallNate/node-bindings), [file-uri-to-path](https://github.com/TooTallNate/file-uri-to-path) | MIT |
| [Preact](https://github.com/preactjs/preact) | MIT |
| [Archivo](https://github.com/Omnibus-Type/Archivo) typeface | SIL OFL 1.1 |

The full texts are in [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). Building Lioro also uses [esbuild](https://github.com/evanw/esbuild), [electron-builder](https://github.com/electron-userland/electron-builder) and [adm-zip](https://github.com/cthackers/adm-zip) (MIT), and [TypeScript](https://github.com/microsoft/TypeScript) (Apache 2.0).

ASIO is a trademark and software of Steinberg Media Technologies GmbH.
