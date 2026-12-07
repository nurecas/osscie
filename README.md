# Osscie · web oscilloscope

**Osscie** is an oscilloscope that runs in the browser, with a physically based
phosphor glow. It reads USB oscilloscopes, audio interfaces, microphones, audio files, USB serial and Bluetooth
boards, keeps a log of every session, and exports images, video, data and the log itself.
Nothing is uploaded: signals, sessions and exports stay on your device.

![Osscie showing a breathing AM wave and a ringing square](docs/screenshots/time.jpg)

## Quick start

1. **Get [`osscie.html`](osscie.html)**, one file of about 1.2 MB (on GitHub, open it and press the download
   button). Open it in **Chrome or Edge**: nothing to install, no internet needed. Or use the hosted copy once
   GitHub Pages is on.
2. A short **tour** opens the first time. **?** opens help at any time.
3. Press the **input chip** at the top left to connect a USB scope, a microphone or audio interface, a file, or a
   USB serial or Bluetooth board. A USB scope on Windows needs a one-time driver step ([below](#usb-oscilloscopes)).
4. **Scroll** on the display for time, **Shift + scroll** for volts, **double-click** for auto-set.
   **Export** saves pictures, video, data and the session log.

A six-page guide to share or print: [docs/Osscie-guide.pdf](docs/Osscie-guide.pdf).

## What it does

- **Display modes:** Time (Y-T) with intensity grading, XY for Lissajous figures and oscilloscope music, Ring (each
  cycle around a circle, with a strobe-tuner mode), Spectrum (FFT), Waterfall, and a 3D view (sweep history,
  spectrum mountains, XY tunnel) with particles.
- **A real instrument:** edge trigger with noise rejection, holdoff and sub-sample positioning; auto, normal and
  single; roll mode; averaging; math channel; reference trace; cursors; twelve automatic readings plus phase.
- **A beam that glows like a tube:** each segment is a gaussian beam integrated over its path, so brightness
  follows how long the beam stays. Persistence, bloom, six phosphor palettes and your own colour for each trace.
- **Session log:** inputs, every settings change, readings each second, warnings, notes, bookmarks with
  pictures, captures and exports, stored in the browser. Optional raw recording for replay and render-later video.
- **Exports:** PNG (the settings embedded inside; drop it back onto Osscie to restore them), JPEG, WebP, SVG
  (also for pen plotters), up to 8K; live video with sound; frame-perfect MP4 or WebM with audio, GIF or PNG
  frames from a recording; CSV, WAV and JSON data; the session as JSON, CSV, a Markdown notebook or a ZIP;
  presets as files or share links.
- **Works offline** once loaded, and installs as an app.

## Gallery

| | |
|---|---|
| ![Intensity grading catching a rare glitch](docs/screenshots/grading.jpg) | ![XY: a torus knot drawn by two audio channels](docs/screenshots/xy-art.jpg) |
| ![3D: the last sweeps in depth, with sparks](docs/screenshots/3d-history.jpg) | ![3D: spectrum mountains](docs/screenshots/3d-spectrum.jpg) |
| ![The session log with notes and a bookmark](docs/screenshots/session.jpg) | ![Spectrum with peak readings](docs/screenshots/spectrum.jpg) |
| ![The welcome tour on the first visit](docs/screenshots/welcome.jpg) | ![Waterfall: the spectrum over time](docs/screenshots/waterfall.jpg) |

On a phone the controls open as a bottom sheet: [screenshot](docs/screenshots/phone-controls.jpg).

## Inputs

| Input | Connection | Works in |
|---|---|---|
| Demo signals | built in | every browser |
| Microphone or audio interface | built-in, USB-C or USB audio, headset adapter | every browser, including iPhone and iPad |
| Audio file | WAV, MP3, FLAC, OGG | every browser |
| Tab or system audio | another tab's sound | Chrome and Edge on computers |
| USB oscilloscope | Hantek 6022BE, 6022BL, SainSmart DDS120 | Chrome and Edge on Windows, macOS, Linux, ChromeOS, Android |
| USB serial board | Raspberry Pi Pico, Arduino, ESP32 | Chrome and Edge, Chrome 148+ on Android, Firefox 151+ on computers |
| Bluetooth board | ESP32, nRF52 (Nordic UART) | Chrome and Edge on Windows, macOS, Android, ChromeOS |
| Data file | CSV | every browser |

### USB oscilloscopes

Osscie loads sigrok's open-source **fx2lafw** firmware into the scope's memory (checked against its SHA-256 first),
the scope restarts, and you select it a second time. Nothing is written to the scope permanently.

- **Windows:** install the WinUSB driver with [Zadig](https://zadig.akeo.ie) for USB ID `04B4 6022` (BL: `04B4 602A`),
  connect in Osscie, then install WinUSB again for the restarted scope, `1D50 608E`. Windows remembers both.
- **macOS:** nothing to install.
- **Linux:** a udev rule for those IDs (the in-app setup guide has it ready to copy).

### Your own hardware

Any microcontroller can stream to Osscie with the [Osscie protocol](docs/PROTOCOL.md) (binary frames with a CRC,
or Arduino-plotter-style text). Sketches for Arduino Uno, Raspberry Pi Pico and ESP32 Bluetooth are in
[`firmware/`](firmware/README.md).

**High voltage and safety:** probe factors go from ×1 to ×1000 and volts per division up to 1 kV, so mains (100 to
240 V) and above read in real volts through an **isolated high-voltage differential probe** rated for the voltage.
Choosing a factor above ×10 asks for a safety confirmation first. Never connect mains directly to a USB scope, an
audio input or a board: they share ground with your computer.

**Clipping:** when a signal is past an input's range, a notice on the display names the channel; click it for what
to do, including the probe factor for 120 V and 230 V mains (×50 and ×100 on the USB scope). The USB scope's
**auto range** (on by default) moves a channel to a wider range as soon as it clips and to a finer one when the
signal is small; choosing a range yourself turns it off.

**Slow signals:** the USB scope offers 100 S/s to 48 MS/s. Its firmware goes no slower than 100 kS/s, so below that
Osscie averages runs of its samples: less noise, windows of minutes and fine spectra of slow signals such as mains
harmonics. Following the timebase picks a slower rate by itself when a long window would not fit in memory.

## One file or the full site

`osscie.html` is the whole app in one file: scripts, styles, fonts, the signal worker and the USB scope firmware
are inside. Open it from disk or upload it to any web server. Opened from disk in Chrome or Edge, the USB scope,
USB serial boards, audio inputs and files all work (Bluetooth was not tested that way; if it refuses, use a hosted
copy). Compared with the full site it cannot be installed as an app, and like any page opened from disk it shares
the browser's storage with other files you open from disk. Firefox and Safari can use the audio inputs, files and
the demo; they have no USB, serial or Bluetooth access at all.

The full site (`index.html` with `src/`, `assets/` and `vendor/`) loads only what it needs, works offline after
the first visit and can be installed as an app. Both are built from the same sources.

## Publish on GitHub Pages

The repository is the site; there is no build step.

1. Settings → Pages → *Build and deployment* → Source: **Deploy from a branch**, Branch: **main**, folder **/ (root)**.
2. Pages needs a public repository on the free plan (or a paid plan for a private one).
3. The site appears at `https://<user>.github.io/<repo>/` (or under your custom domain).
4. For the best isolation give Osscie an origin of its own: a custom domain, or an account or organization that
   hosts nothing else. Pages sites of one account share storage and device permissions
   ([docs/SECURITY.md](docs/SECURITY.md)).

## Develop

```bash
npm install            # esbuild, for the single-file build
npm run serve          # http://localhost:8080 (any static server works)
npm run test:unit      # Node: engine, protocols, formats, settings validation, both builds current
npm run test:e2e       # Playwright + headless Chromium: the app with simulated devices
npm run build          # after changing the sources: refresh sw.js and osscie.html
npm run build:guide    # after new screenshots: rebuild docs/Osscie-guide.pdf
```

The site itself needs no build step: it is plain ES modules in `src/engine` (signal processing in a worker),
`src/render` (WebGL2 phosphor and the three.js view), `src/sources` (inputs), `src/session`, `src/export`, `src/ui`
and `src/app`. `tools/build-single.mjs` bundles them with esbuild into `osscie.html`.
See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/SECURITY.md](docs/SECURITY.md) and [docs/QA.md](docs/QA.md).

## Licences

Osscie is MIT licensed (see `LICENSE`). It ships three.js, mp4-muxer, webm-muxer and gifenc (MIT), Lucide icons
(ISC), the Inter, JetBrains Mono and Montserrat Alternates fonts (SIL OFL) and sigrok's fx2lafw firmware
(GPL-2.0-or-later); details in [vendor/LICENSES.md](vendor/LICENSES.md).
