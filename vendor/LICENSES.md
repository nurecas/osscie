# Third-party code and assets

| Component | Version | Licence | Used for | Files |
|---|---|---|---|---|
| three.js | 0.187.0 | MIT | 3D view (bundled subset with OrbitControls, EffectComposer, UnrealBloomPass, Line2) | `vendor/three.min.js` |
| mp4-muxer | 5.2.2 | MIT | MP4 video export | `vendor/media.min.js` |
| webm-muxer | 5.1.4 | MIT | WebM video export | `vendor/media.min.js` |
| gifenc | 1.0.3 | MIT | GIF export | `vendor/media.min.js` |
| Lucide icons | 1.72.0 | ISC | Interface icons | `src/ui/icons.js` |
| Inter | Fontsource 5.3.0 | SIL OFL 1.1 | Interface type | `assets/fonts/inter-var.woff2` |
| JetBrains Mono | Fontsource 5.3.0 | SIL OFL 1.1 | Readings | `assets/fonts/jetbrains-mono-*.woff2` |
| Montserrat Alternates | Fontsource 5.3.0 | SIL OFL 1.1 | Wordmark | `assets/fonts/montserrat-alternates-600.woff2` |
| sigrok fx2lafw firmware | 0.1.7 | GPL-2.0-or-later | Hantek 6022 / DDS120 firmware | `assets/firmware/` |

Licence texts are in `vendor/licenses/`, `assets/fonts/*.LICENSE` and `assets/firmware/COPYING`.
The bundles are rebuilt with `tools/vendor/build.sh` from the entry files next to it.
