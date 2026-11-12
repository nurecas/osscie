# Security

Osscie is a static web app: there is no server code, no account and no network traffic beyond loading the site
itself. Signals, sessions and exports stay in the browser. This page describes what the app defends against, how,
what an independent review found, and what remains.

## What is untrusted

- **Files** dropped or picked: audio (decoded by the browser), CSV and text data, PNG images that carry settings,
  preset and session JSON.
- **Share links:** `#s=` followed by deflated JSON in base64url.
- **Devices:** byte streams from USB serial and Bluetooth boards, and the names devices report. The USB scope's
  firmware is shipped with the app and checked before upload.
- **Browser storage:** settings in localStorage and sessions in IndexedDB. On GitHub Pages every site of an account
  shares one origin, so other sites of the same account can read and change them (see below).

## Controls

- **Content Security Policy** (a meta tag, since GitHub Pages cannot send headers): scripts, styles, fonts and
  connections from the site only; no inline script, no `eval`, no plugins, no `<base>`, no form posts; images and
  media also from `blob:` (pictures in the session log, video previews).
- **Trusted Types** are required. The only policy, `osscie`, allows exactly three script URLs: the DSP worker, the
  audio worklet and the service worker. The code has no HTML sinks; ESLint bans `innerHTML`, `outerHTML`,
  `insertAdjacentHTML`, `document.write`, `srcdoc`, `eval` and `new Function`.
- **DOM built from nodes and text only** (`src/ui/dom.js`): untrusted text such as device names, file names and
  notes can never become markup. Event handlers must be functions; `href` and `src` accept only http(s), `blob:` and
  `mailto:` URLs.
- **One settings schema** (`src/app/schema.js`) validates everything that reaches the settings: saved settings,
  presets, share links and settings inside images. Objects are rebuilt from the schema, so keys such as `__proto__`
  or `constructor` are never copied; numbers are clamped; choices must be one of the listed values. Presets and
  links only touch display settings (never devices or recordings), and can be undone from the notice that
  follows.
- **Bounded parsing:** share links up to 8,000 characters that inflate to at most 256 KB; PNG text read with
  bounds checks; data files up to 64 MB and 4 million rows, played at most 2 million samples a second in blocks of
  64k; audio files up to 256 MB (WAV, AIFF, FLAC) or 40 MB (compressed formats); serial and Bluetooth streams with a
  2 MB buffer, 4,096-character lines, a work budget for checking frames, and a rule that a new sample rate or channel
  count must repeat before it is taken.
- **Firmware integrity:** each fx2lafw file is checked against its SHA-256 before upload, and the upload goes to the
  scope's RAM only. Afterwards Osscie tells the browser to forget the firmware-less scope, so nothing else on the
  origin can load code into it without asking the user again.
- **Offline cache integrity:** the service worker records the SHA-256 of every file it caches and serves a cached
  file only if it still matches; it fills its cache straight from the network, and it serves only its own cache. A
  unit test fails when `sw.js` does not match the shipped files.
- **No framing:** the app refuses to start inside another site's frame (clickjacking), since `frame-ancestors`
  cannot be set from a meta tag.
- **Exports:** SVG text and metadata are escaped; CSV cells that a spreadsheet could read as formulas are
  neutralised; Markdown text is escaped so names and notes cannot add links, images or HTML; ZIP entry names are
  fixed or sanitised.
- **Storage limits:** one session's signal recording stops at 512 MB (128 MB on phones) or half the free quota;
  sessions where nothing was kept (no notes, bookmarks, captures, exports or recordings) are removed after two weeks;
  everything can be deleted from the session log.
- **Privacy:** no third-party requests, `no-referrer`, links open with `noopener`. Sessions record the browser and
  system names (not the full user agent), and no device serial numbers or audio device IDs. Image exports can leave
  out the session and input names.

## The single file

`osscie.html` carries the app inline, so its policy differs from the site's in three ways, each as narrow as the
file allows. Its one script and one style are allowed by their SHA-256 hashes (still no `unsafe-inline`). The
signal worker runs from a `blob:` URL and the audio worklet from a `data:` URL, because a page opened from disk has
no origin to load them from; Trusted Types still admit only those two exact URLs. There is no service worker. Like
any page opened from disk, it shares the browser's storage with other files opened from disk, so keep sensitive
sessions in a hosted copy (or delete them from the session log).

## Review

On 12 November 2026 three independent reviewers read the code and tested it in Node and headless Chromium: one
for security, two for correctness. The security findings and what was done:

| Finding | Severity | Status |
|---|---|---|
| Other sites on the shared `github.io` origin can reach Osscie's storage, offline cache and device permissions | Medium | Mitigated: hash-checked cache, own cache only, firmware-less scope forgotten after upload. The full fix is a dedicated origin (below) |
| Share links and presets could set probe and bandwidth values the controls cannot show | Low | Fixed: only the controls' choices are valid; Undo after every link or file preset |
| Offline cache could serve other pages as the app, keep old files after a deploy, or be stale in the repo | Low | Fixed: app page only, network-fresh install, hash checks, test for a stale `sw.js` |
| A CSV with nanosecond steps could freeze the tab | Low | Fixed: playback rate and block size capped, smaller file limit, leaner parser |
| Markdown injection in the notebook export | Low | Fixed: full escaping, no control characters |
| A hostile serial or Bluetooth stream could load the CPU | Low | Fixed: table-driven CRC, work budget, confirmed format changes |
| Recordings and sessions could grow without limit | Low | Fixed: budget checked per block, per-session cap, metadata for lengths, retention for empty sessions |
| Exports carried more personal detail than needed | Low | Fixed: no user agent, serial numbers or device IDs; optional names in images |
| Framing, Trusted Types policy breadth, unused CSP sources, dev pages without a policy, audio decode size | Info | Fixed |

The correctness reviews found bugs in the signal engine, the renderer and the interface (for example the waterfall
not drawing after a resize, Stop not freezing the exported data, a race when switching inputs quickly). They are
fixed; the engine fixes have regression tests and the interface fixes are covered by the browser tests (see
`docs/QA.md`).

## Deploying

- **Use a dedicated origin.** On `<user>.github.io/<repo>/`, every other Pages site of that account shares the origin
  and with it localStorage, IndexedDB, the cache and the device permissions a user has granted. A custom domain for
  the Pages site, or an account or organization that hosts nothing else, gives Osscie an origin of its own.
- GitHub Pages serves HTTPS, which the device APIs require. Keep "Enforce HTTPS" on.
- Pages serves the whole repository, including `docs/`, `tests/` and `tools/`. They hold no secrets; the developer
  pages in `tools/dev/` carry the same policy as the app.

## Known limits

- A meta-tag CSP cannot be as strict as a header (no `frame-ancestors`, no reporting); the framing guard covers the
  first.
- While a tab is shared for its sound, the browser also captures its picture; Osscie does not use or store it.
- The Bluetooth sketch in `firmware/osscie_esp32_ble` uses the open Nordic UART service, without pairing.
- Everything here was tested with simulated devices; see `docs/QA.md` for what still needs real hardware.

## Reporting a problem

Open an issue on the repository, or for anything sensitive contact the repository owner privately first.
