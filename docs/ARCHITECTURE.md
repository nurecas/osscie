# Osscie: architecture and UX

Osscie is a web oscilloscope that runs as a static site on GitHub Pages.
Nothing is uploaded: signals, sessions and exports stay in the browser.

## Principles

1. **A real instrument first.** Stable triggering, honest units, measurements you can trust. Beauty never
   hides information: the phosphor look is physically based (brightness = time the beam spends there), so it
   shows more than a flat line, not less.
2. **Works with what you have.** From a laptop microphone to a USB scope, with clear guidance on what each
   browser and OS can reach.
3. **Every session is a record.** The app keeps a timeline of what happened and exports it, with the settings
   behind every image and video saved beside it.
4. **No build step, no server.** Plain ES modules served as they are; vendored libraries are local files. The
   same sources also bundle into one file, `osscie.html`, for people who want a single download (below).

## Inputs

| Source | Connection | Browser API | Where it works |
|---|---|---|---|
| Demo | built-in signal generator | none | everywhere |
| Microphone / audio interface | USB-C or USB audio, 3.5 mm | getUserMedia + AudioWorklet | everywhere, incl. iPhone/iPad |
| Audio file | WAV, MP3, FLAC, OGG (oscilloscope music) | decodeAudioData | everywhere |
| Tab or system audio | another tab's sound | getDisplayMedia | Chrome / Edge desktop |
| USB scope | Hantek 6022BE / 6022BL, SainSmart DDS120 | WebUSB | Chrome / Edge on Windows, macOS, Linux, ChromeOS, Android |
| USB serial | Raspberry Pi Pico, Arduino, ESP32 | Web Serial | Chrome / Edge desktop, Chrome Android 148+, Firefox desktop 151+ |
| Bluetooth | ESP32 / nRF52 with Nordic UART | Web Bluetooth | Chrome / Edge on Windows, macOS, Android |
| Data file | CSV from other scopes, Osscie sessions | File API | everywhere |

### USB scope (Hantek 6022 family)

The scope boots without firmware (USB ID `04b4:6022`, BL `04b4:602a`). Osscie uploads sigrok's open
fx2lafw firmware (GPL-2.0+, shipped in `assets/firmware` with its licence and SHA-256 checked before upload),
the scope restarts as `1d50:608e`, and the user selects it a second time (browsers only grant access to a
device the user picked). The protocol is taken from sigrok's firmware and driver source:

- vendor requests: `0xE0`/`0xE1` gain per channel (1, 2, 5, 10 = ±5 V, ±2.5 V, ±1 V, ±0.5 V),
  `0xE2` sample rate (100 kS/s to 48 MS/s; Osscie makes 100 S/s to 50 kS/s by averaging runs of 100 kS/s samples), `0xE3` start, `0xE5` AC/DC coupling (DDS120 only),
  `0xE6` calibration-output frequency; any request stops sampling.
- data: bulk endpoint `0x86`, interleaved bytes CH1, CH2; volts = byte × range/255 − range/2.
- Windows needs the WinUSB driver (Zadig), once for each USB ID. macOS needs nothing. Linux needs a udev rule.

### USB serial and Bluetooth protocol

Any microcontroller can stream samples with the documented Osscie frame format (`docs/PROTOCOL.md`):
sync bytes, header (format, channels, sample rate, count, sequence, volts per LSB, offset), interleaved
samples, CRC-16. Text lines in the Arduino Serial Plotter style also work. Sketches for Arduino, Raspberry
Pi Pico and ESP32 Bluetooth are in `firmware/`.

## Software architecture

```
 sources (demo, audio, file, tab, USB, serial, BLE, replay)
     │  blocks: Float32 volts per channel + sample rate + absolute sample index
     ▼
 engine.js (main thread facade) ──► dsp.worker.js
     │                                 ring buffers per channel
     │                                 trigger (edge, hysteresis, holdoff, sub-sample position)
     │                                 sweeps (decimated min/max or sinc-interpolated)
     │                                 roll mode, XY/ring point streams (sinc upsampled)
     │                                 measurements, FFT (windows, averaging, peaks)
     ▼  frame: sweeps, points, spectra, measurements, status (pulled once per animation frame)
 render
     phosphor.js   WebGL2: gaussian beam per segment, HDR accumulation (one RGBA16F texture,
                   one channel per trace), time-based decay, bloom, palettes, graticule
     overlay.js    labels, markers, cursors (2D canvas), reused for exports
     three3d.js    three.js: history stacks, spectrum mountains, XY tunnel, flowing particles (lazy)
     ▲
 app.js  store.js (settings with schema validation) · session (IndexedDB log, recordings)
         ui/ (top bar, panels, controls, measurement strip, session drawer, dialogs, gestures, keys)
         export/ (PNG with embedded settings, SVG, CSV, WAV, JSON, Markdown, ZIP, MP4/WebM/GIF, presets)
```

- **Settings** live in one store, validated by a schema (types, ranges, enums). The same validator guards
  localStorage, imported presets, share links and settings read back from exported PNGs.
- **The DSP worker** keeps the main thread free for rendering. Blocks are transferred, not copied.
- **Rendering** is pull-based: each animation frame asks the worker for everything new since the last one.
  The same pull, run at fixed time steps over a recorded session, drives frame-perfect video renders.

## Display modes

- **Time (Y-T):** classic scope. Edge trigger, auto/normal/single, pre-trigger position, roll mode for slow
  time bases, intensity grading (thousands of sweeps as a heat map) for jitter and glitches.
- **XY:** CH1 against CH2: phase, Lissajous figures, oscilloscope music. Sinc-upsampled for smooth curves.
- **Ring:** each cycle wrapped around a circle. Locked to the trigger it is a still mandala; in strobe mode
  against a reference frequency it turns at the frequency error, like a strobe tuner.
- **Spectrum:** FFT with Hann, Blackman-Harris, flat-top or rectangular windows, dBV, averaging, peak markers.
- **Waterfall:** spectrogram scrolling in time.
- **3D (three.js):** recent sweeps stacked in depth, spectrum mountains, or an XY tunnel through time, with
  particles flowing along the newest trace.

## UX

- Opens straight into a running demo, never an empty screen. The first visit adds a five-step welcome tour
  (what it is, connecting an input, gestures, views, the session log), skippable and reopened from Help.
- A Connect button lists every input with an
  honest "works here / needs Chrome / not on iPhone" badge and a setup guide (drivers, wiring, safety).
- Desktop: top bar (source, run/stop/single, auto-set, modes, session, export), the display, a right panel
  (channels, timebase and trigger, display, measure), a measurement strip along the bottom.
- Phone: bottom sheets instead of the panel; pinch to change time and volts per division, drag to move,
  drag the trigger marker, double-tap for auto-set.
- Keyboard: Space run/stop, S single, A auto-set, 1/2 channels, M modes, B bookmark, E export, ? help.
- Plain language, no jargon without a hint; motion respects "reduce motion".

## Session log

A session starts when the app opens. It records sources (device, rate, calibration), every settings change,
readings every second, warnings (clipping, lost trigger, dropped data), notes and bookmarks, captures and
exports. It is stored in IndexedDB; past sessions can be reopened, exported or deleted. Optional raw recording
keeps the signal itself (budgeted by data rate and storage quota) for replay and render-later video.

Exports: JSON (everything), CSV (readings over time), Markdown notebook, ZIP bundle (log, readings, captures,
presets, images). Every image and video gets the scope state behind it: inside the PNG (text chunk) and as a
sidecar JSON. Dropping a Osscie PNG back onto the app restores its settings.

## Exports

- Images: lab view (grid, scales, readings) or art view (glow only); window, 16:9, 1:1, 4:5, 9:16; up to
  8K; PNG, JPEG, WebP, SVG; copy to clipboard.
- Video: live recording with sound (MediaRecorder); render from a recorded session at any size and frame
  rate (WebCodecs: MP4 or WebM), GIF, PNG frames in a ZIP.
- Data: CSV, WAV, JSON of the current capture. Presets: JSON file, clipboard, share link.

## One-file build

`src/app/assets.js` is the only place that knows where extra files live: the DSP worker, the audio worklet, the
service worker and the scope firmware. The site loads them from the server. `tools/build-single.mjs` bundles
`src/main.js` with esbuild (three.js and the video muxers included), swaps `assets.js` for a version that carries
the worker as a `blob:` script, the worklet as a `data:` URL and the firmware as base64, inlines the styles and
fonts, and writes `osscie.html` with a policy that allows its one inline script and style by hash. A unit test
fails when `osscie.html` no longer matches the sources.

## Security

Static origin, strict Content-Security-Policy (no inline script, no remote origins), Trusted Types, all
untrusted input (files, presets, links, device names) validated and rendered as text, minimal device filters,
firmware checked by hash. Details in `docs/SECURITY.md`.

## Testing

Unit tests (Node) for DSP, protocols, file formats and validation; end-to-end tests (Playwright, headless
Chromium) with a fake microphone and mocked USB, serial and Bluetooth devices; visual review at desktop and
phone sizes. Results in `docs/QA.md`.
