# Third-party notices

Rerun 24/7 includes or uses the work of other people. Each part stays under its own license.

## Inside the program

| Part | Where | License |
|---|---|---|
| Bootstrap 5 | `public/vendor` | MIT |
| Bootstrap Icons | `public/vendor`, and the app's stand-in icon | MIT |
| Inter (the on-screen tag's typeface) | `assets/fonts`, license text beside it | SIL Open Font License 1.1 |
| OpenDyslexic | `public/vendor/fonts`, license text beside it | SIL Open Font License 1.1 |
| Atkinson Hyperlegible | `public/vendor/fonts`, license text beside it | SIL Open Font License 1.1 |
| Lexend | `public/vendor/fonts`, license text beside it | SIL Open Font License 1.1 |

## Inside the Windows app only

| Part | License |
|---|---|
| Electron (with Chromium and Node.js) | MIT, and the licenses in the `LICENSES.chromium.html` file installed beside the app |
| electron-updater, builder-util-runtime, lazy-val | MIT |
| fs-extra, jsonfile, universalify, js-yaml, debug, ms, tiny-typed-emitter, lodash.escaperegexp, lodash.isequal | MIT |
| semver | ISC |
| graceful-fs, sax | Blue Oak Model License 1.0.0 |
| argparse | Python-2.0 |

## Fetched when you run it, not included

| Program | When | License |
|---|---|---|
| ffmpeg | The Windows app downloads one pinned build on its first start (checked against a known SHA-256). The Docker image, when you build it, installs jellyfin-ffmpeg from Jellyfin's own repository. | GPL (the builds used include x264) |
| yt-dlp | When you press "Install yt-dlp" on the Sources tab, from yt-dlp's own releases (checked against the release's SHA-256 list); the Linux image fetches it when it is built. | The Unlicense |

Neither is part of Rerun 24/7 or changed by it; it runs them as separate programs.
