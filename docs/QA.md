# Testing and QA

How Osscie is tested, what the tests cover, what still needs real hardware, and the results of the last run.

## Run the tests

```bash
npm run test:unit      # Node's test runner: engine, protocols, formats, settings validation (about 1 s)
npm run test:e2e       # headless Chromium with simulated devices, plus screenshots (about 15 min on a CPU-only machine)
npm run test:e2e:single  # the same browser tests against the single file, osscie.html
npm run lint           # ESLint, including the ban on HTML-string sinks and eval
```

The browser tests need Playwright's Chromium. They serve the repository with a small static server, exactly as
GitHub Pages would, and run the real app; nothing is stubbed except the hardware.

## Unit tests (`tests/unit`)

| File | Covers |
|---|---|
| `engine.test.mjs` | SI formatting, parsing and 1-2-5 steps; the FFT against a direct DFT and the dBV level of a 1 V sine; the ring buffer; the edge trigger (sub-sample crossings, hysteresis, holdoff, gaps); measurements of a sine, a square, edges and phase; Lanczos reconstruction; the acquisition core: stable sweeps centred on the trigger, min/max decimation, roll mode, auto free-run, single capture, XY, ring, spectra, math, averaging, snapshot, auto-set, and no sweeps across gaps |
| `settings.test.mjs` | Schema defaults; hostile input (prototype-pollution keys, HTML in values, wrong types, out-of-range numbers, unknown keys) coerced, clamped or dropped; dotted paths; the store's set, patch, replace, change lists and diff |
| `protocols.test.mjs` | CRC-16 check value; Osscie binary frames across arbitrary chunking; corruption, garbage and sequence gaps; plotter text with an estimated rate; Hantek tables, byte decoding with clipping flags, firmware steps and the SHA-256 of the shipped firmware; auto range (widens a clipping channel at once, narrows a small one after 1.5 s one step at a time, stops at the ends, does nothing when off, recovers if a change never arrives); rates below 100 kS/s (run at 100 kS/s and average, the averager across block boundaries with clipping carried, and the timebase's rate keeping long windows in memory) |
| `formats.test.mjs` | CRC-32; PNG text chunks written and read back, and a hostile PNG; ZIP read by Python's zipfile, stored and deflated, with safe names; WAV in float and 16-bit; CSV escaping and formula neutralising; base64url and deflate round trips with the inflate size limit |
| `site.test.mjs` | `sw.js` matches the shipped files (hashes and cache name); `osscie.html` is what the sources build; every page has a strict CSP with Trusted Types; the single file's policy allows exactly its one inline script and style, by hash |

The engine file also holds a regression test for each bug the independent review found: Stop and Single freeze
the exported data, every mode holds its picture while stopped, auto mode free-runs when every trigger window holds
a gap, a window longer than the sample memory still draws, AC coupling across gaps, NaN and infinite samples,
measurements over the whole displayed window, a lone spike, no phantom sweep after another mode, averaging restarts
when a channel is switched on, precomputed Lanczos weights, number parsing and the math channel. Each was checked
to fail on the code before the fix.

## Browser tests (`tests/e2e`)

`mocks.js` replaces the browser's device APIs before the page loads:

- **WebUSB:** a Hantek 6022BE that starts without firmware (USB ID 04B4:6022), records the firmware upload,
  restarts as fx2lafw (1D50:608E, bcdDevice 0x0001) and then streams interleaved bytes of a 1 kHz, ±2 V sine on CH1
  and a 250 Hz square on CH2, scaled by the gain the app selects.
- **Web Serial:** a Raspberry Pi Pico sending Osscie frames (u16, two channels, 50 kS/s, a 2 kHz sine and a
  triangle), split at random points across reads, or plotter text lines (`volts:2.5,temp:21`).
- **Web Bluetooth:** an ESP32 with the Nordic UART service sending text lines in 20-byte notifications.
- The device names contain HTML (`<img onerror=…>`, `<script>`, `<b onmouseover=…>`) to prove they are shown as text.

Chromium's fake camera and microphone stand in for audio input.

`app.test.mjs` checks:

| Area | What is checked |
|---|---|
| Site | Every file in the service worker's offline list is served and matches its recorded SHA-256; the CSP has no `unsafe-inline` or `unsafe-eval` and requires Trusted Types |
| Start-up | The demo starts, the display is lit, no console errors, no CSP or Trusted Types violations |
| Welcome tour | Opens on the first visit, steps forward and back (buttons and arrow keys), does not return on the next visit, and opens again from Help |
| Display | All six modes draw (the waterfall fills with its history), and all three 3D views (history, spectrum mountains, XY tunnel) |
| Controls | Arrow keys step time/div through 1-2-5, channel keys, run and stop, single capture stops after one sweep and logs it with a picture, auto-set, cursors |
| Session log | Notes keep HTML as text; bookmarks carry a picture; session names with spreadsheet formulas and HTML |
| Image export | PNG at the asked size, every chunk CRC valid, settings embedded and readable; SVG traces with no script and an escaped session name |
| Data export | CSV header and numbers, WAV (RIFF size, 32-bit float), JSON |
| Session export | ZIP opens in Python, has the log, readings, notebook, preset, the single capture and the bookmark picture, and safe paths; the notebook escapes HTML |
| Presets | Saved preset holds only display settings; a share link copied to the clipboard opens a fresh browser profile with the same settings |
| Video | Records the signal, renders 1 s to WebM, MP4, GIF and PNG frames (headers checked), the MP4 plays for 1 s in the preview, live recording saves a non-empty file, and the recording replays as an input |
| Inputs | Simulated microphone; an audio file measures 440 Hz and 660 Hz; a CSV file measures 100 Hz and 2 V pk-pk |
| USB serial | Binary frames give 2 kHz with no CRC errors; text lines are detected and scaled |
| USB scope | The whole firmware is written with the CPU held in reset, the permission for the firmware-less scope is dropped, the app asks for the second pick, then measures 1 kHz at 4 V pk-pk and 250 Hz; auto range narrows both channels to ±2.5 V, and widens a channel forced onto ±0.5 V until it stops clipping; a range chosen by hand turns auto range off and stays; the clipping notice opens the "What to do" help with the probe table for mains, whose button turns auto range back on; the session log names the range changes and who made them; at 5 kS/s the scope runs at 100 kS/s, the status shows 5 kS/s and the readings match the averaged signal (1 kHz at 1.32 V RMS, the 250 Hz square at 2 V); following a 500 ms/div timebase picks 20 kS/s |
| Bluetooth | The device name appears literally, samples arrive |
| Hostile files | A PNG whose settings try `__proto__` and `constructor.prototype` pollution, HTML in values, out-of-range numbers and device settings; a 20,000-deep nested JSON; a 33 MB JSON. Nothing is polluted, every value stays valid, device settings never change, the big file is refused |
| Hostile links | A deflate bomb (2 MB of JSON in a 3 KB link), garbage, non-JSON, a JSON array, an over-long link and a polluting link: refused or reduced to their valid part, no errors |
| Input switching | A cancelled device picker leaves the running input alone; starting several inputs in quick succession leaves only the last one running and closes the others' ports |
| Keyboard | Space presses a focused button instead of toggling Run; "Level to 50 %" keeps the chosen trigger channel |
| Undo | Settings applied from a link can be put back from the notice |
| High voltage | Choosing a probe above ×10 asks for the safety confirmation once (Cancel keeps ×1); the simulated 120 V, 60 Hz outlet reads 120 V RMS and 339 V pk-pk through ×100 |
| Colours | A custom CH1 colour reaches the stored settings, the interface and the beam; "Palette colours" puts the palette back |
| Accessibility | Every visible button, field, select, switch and tab has an accessible name, in the main view, all panel sections for several inputs, every dialog tab and the session drawer |
| Layout | Every top-bar control can be reached and nothing scrolls sideways at widths from 360 to 1360 pixels (phones, iPad portrait, small laptops); rotating a phone moves the mode bar between the top bar and the display; inside another site's frame the app refuses to start |
| Persistence | Settings survive a reload; the previous session and its recording are listed |
| Phone | Pixel 7 emulation: no sideways scroll, the mode bar sits on the display, the controls open as a bottom sheet and close with a tap on the display |

The same tests run against the single file over HTTP (`OSSCIE_PAGE=/osscie.html`), except the checks of the
multi-file site's offline list. `single.test.mjs` opens `osscie.html` from disk (`file://`), as someone would after
downloading it: the display and worker, the microphone through the audio worklet, the USB scope with the firmware
carried inside the file, the 3D view, a PNG export and settings kept across a reload.

`screens.test.mjs` takes the screenshots in `docs/screenshots/` at 2× pixel density and checks each view is lit.

## Needs real hardware

The simulations follow the protocols from their sources, but these were not run on physical devices here:

- **Hantek 6022BE/BL and SainSmart DDS120:** the firmware upload, renumeration timing, bulk transfer sizes and
  calibration values on real scopes, on Windows (WinUSB through Zadig), macOS and Linux (udev rule).
- **Microcontroller sketches** in `firmware/` (Arduino Uno, Raspberry Pi Pico, ESP32 Bluetooth): not compiled or
  flashed here. They follow `docs/PROTOCOL.md`, which the parser tests cover.
- **Audio interfaces** with DC coupling (ES-8, ES-9) and phones over USB-C.
- **Real GPUs.** The tests run on SwiftShader, a CPU renderer. It is slow (a few frames a second, and reading the
  canvas back can block for seconds), which the app now tolerates; on a GPU the display runs at the screen's rate.

### Manual checklist for a release

1. Chrome on Windows: Zadig both IDs, connect the 6022BE, probe the calibration output (1 kHz square), check
   Pk-pk and frequency, change the range and the sample rate, run Calibrate zero with the probes grounded.
2. The same on macOS (no driver) and Linux (udev rule from the setup guide).
3. Flash `firmware/osscie_pico` and connect over USB serial; then `firmware/osscie_esp32_ble` over Bluetooth.
4. Safari on iPhone: microphone, an audio file, the demo, installing to the home screen, offline after one visit.
5. Export a 4K PNG and drop it back onto the page; render a 10 s MP4 from a recording and play it in another app.

## Results

Last full run on 12 November 2026, after the rename to Osscie. The suites that later changes touch were run again on
16 November 2026, after auto range and the clipping help, and on 7 December 2026, after the slower USB scope rates.
Headless Chromium (Playwright) on Linux with SwiftShader, and Node 22:

| Suite | Result |
|---|---|
| Unit tests (`tests/unit`) | 54 passed (7 December) |
| Browser tests, multi-file site (`app.test.mjs`) | 31 passed (12 November); on 16 November start-up, the USB scope, accessibility and high voltage passed again, and on 7 December the USB scope with the slower rates |
| Browser tests, single file over HTTP (`OSSCIE_PAGE=/osscie.html`) | 29 passed before the rename (the site-only checks do not apply); on 16 November start-up, the USB scope, accessibility, high voltage and colours passed, and on 7 December start-up, the USB scope and accessibility |
| Single file opened from disk (`single.test.mjs`) | 1 passed (7 December) |
| Screenshots (`screens.test.mjs`) | 2 passed, 16 pictures in `docs/screenshots/` (12 November) |
| ESLint | clean |
| `sw.js` and `osscie.html` against the sources | current |

SwiftShader draws on the CPU, so this machine shows a few frames a second and reading the canvas back can take
seconds. Tests that depend on drawing wait by polling, with generous limits; waits that proved too short on a run
(a single capture's picture, a rotation, a video download) were lengthened.

Three independent reviews (security, the signal engine and renderer, and the interface, inputs and exports) found
bugs that are now fixed: see the commit "Fix the bugs and security findings from the independent review" and
[SECURITY.md](SECURITY.md). Each engine fix has a regression test that fails on the code before the fix.
