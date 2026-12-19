# Fazk Quality Uploader — `Fazk_quality_ no compression`

Upload your video at full quality without re-encoding. The web app (and its Android WebView wrapper) applies the "Shore Uploader" style MP4 patch **entirely on your device** — no ads, no network calls, no compression.

```
Upload video → No compression (4K up to 120 fps) → Start → Loading 1–100%
→ Results: quality (720 / 1080 / 2K / 4K) · fps · @fazk_xd_0000001.mp4 → Download
```

---

## What's in this folder

```
FAZK-Uploader/
├── index.html              # App shell / UI
├── style.css               # iPhone-style "liquid glass" theme
├── app.js                  # UI flow, worker orchestration, ffmpeg fallback, download
├── patcher.js              # MP4 moov parser + in-place patcher (shared with worker)
├── worker.js               # Web Worker: patches the MP4 off the main thread
├── icon.png                # App / PWA icon (also the APK launcher icon)
├── manifest.webmanifest    # PWA manifest
├── vendor/ffmpeg/          # Bundled ffmpeg.wasm core (fallback conversion)
├── .nojekyll               # Lets GitHub Pages serve the folder as-is
├── .gitignore
├── Upload full quality_fazkXD.apk   # Built, signed Android APK
└── android/
    ├── build.sh            # aapt2 + javac + d8 + zipalign + apksigner build (no Gradle)
    ├── AndroidManifest.xml
    ├── java/com/fazk/uploader/MainActivity.java
    ├── res/                # launcher icon, strings, colors, theme
    └── debug.keystore      # Local signing key (replace for a release build)
```

---

## How it works

### 1. Direct MP4 patch (fast path)

`worker.js` + `patcher.js` never re-encode the video. The worker:

1. Reads **only the `moov` box** of the file (a few KB) and analyzes the tracks.
2. Requires an AAC audio track (`mp4a`). It overwrites the payload of the **last 4 AAC packets** with a 20-byte silent-frame template (`a0a000400128006400000350000038`) + zero padding, leaving the sample tables and chunk sizes untouched so timing stays valid; players decode the tail as silence. The patcher updates the `stco`/`co64` chunk offsets when `mdat` follows `moov`.
3. Rewrites the `©too` (encoder) tag to `ShoreUploader` inside `moov/udta/meta/ilst` when an `ilst` exists (removes any existing `©too`, appends a fresh box, fixes parent sizes, adjusts chunk offsets if needed).
4. Rebuilds the output `Blob` from the original file's slices plus the small patched `moov`/media regions — so even a 250 MB video is patched in milliseconds with almost no extra memory.
5. Reports width, height, fps and the quality/fps labels used by the results card: short side ≥ 2160 → `4K`, ≥ 1440 → `2K`, ≥ 1080 → `1080`, ≥ 720 → `720`, ≥ 480 → `480`; fps is the rounded average frame rate.

### 2. ffmpeg.wasm fallback

For inputs the raw patcher cannot handle — MKV/other containers (remux, `-c copy`), or video-only files with no AAC track (`NO_AUDIO`) — the app loads the bundled `vendor/ffmpeg` core locally (a CDN copy is only a secondary backup) and:

- remuxes to MP4 with stream copy, `-map_metadata 0`, `+bitexact`, and `artist`/`comment` = `Patched By ShoreUploader`, `encoder=`; or
- adds a tiny dithered silent AAC track (so the last packets stay larger than the 15-byte minimum the patch needs), then runs the direct MP4 patch on the result.

Outputs are verified with `ffprobe`/ffmpeg during development for: `ilst` with `©too`, empty `ilst`, 1080×2436 screen recording, 120 fps video-only MP4, MKV remux, and a 249 MB sample.

### 3. Progress

The worker usually finishes in well under a second, so the UI animates a smooth 1 → 100% ring over a size-scaled minimum duration (1.25–2.2 s), shows stage captions (Reading → Building → Done!), holds 100% briefly, then reveals the result card.

---

## Run the website

It is a static site — no build step:

```bash
# from the project root
python3 -m http.server 8080
# open http://localhost:8080
```

Deploy by pushing the folder to GitHub and enabling **Pages** (the `.nojekyll` file is already there). The app shell works offline after load; the ffmpeg fallback core is bundled locally under `vendor/ffmpeg/`.

---

## Build the Android APK

`android/build.sh` builds without Gradle. Requirements on `PATH`: `aapt2`, `javac`, `jar`, `d8`, `zipalign`, `zip`, `apksigner`, `keytool`, plus an `android.jar` (API 34+ recommended; override with `ANDROID_JAR`).

```bash
bash android/build.sh
```

Override paths with environment variables if needed:

| Variable | Default | Purpose |
| --- | --- | --- |
| `FAZK_WEB_ROOT` | project root | Web assets folder to stage into `assets/www` |
| `FAZK_BUILD_DIR` | `/data/data/com.termux/files/usr/tmp/opencode/fazk-build` | Intermediate build directory |
| `ANDROID_JAR` | `/storage/emulated/0/Download/LinkFast/tools/android.jar` | Android platform jar |
| `FAZK_KEYSTORE` | `android/debug.keystore` | Signing keystore |
| `FAZK_OUT_APK` | `Upload full quality_fazkXD.apk` | Output APK path |

The produced APK is signed and verified with `apksigner verify --print-certs`. It is signed with the local debug keystore — generate your own release key before distributing. The `.apk` is listed in `.gitignore` as a build artifact (the built copy is kept in this folder for delivery); run the build script to regenerate it.

### Android wrapper behavior

- **Package** `com.fazk.uploader`, **minSdk 23**, **targetSdk 34**, no third-party libraries.
- **No permissions requested** on Android 10+ (legacy `WRITE_EXTERNAL_STORAGE` is capped at API 28 only).
- **No INTERNET permission.** The app shell is served from APK assets at the local origin `https://fazk.local/...` via `WebViewClient.shouldInterceptRequest` (real HTTPS origin for Web Workers, `WebAssembly`, `fetch`, and PWA manifest without any network socket).
- **File picker:** `onShowFileChooser` opens the system picker via `ACTION_GET_CONTENT` (`video/*`); the chosen content URI is handed back to the WebView.
- **Saving:** a JS bridge (`window.AndroidApp`: `saveStart` / `saveChunk` / `saveFinish` / `saveAbort` / `toast` / `platform`) streams the result Blob to **`Downloads/Fazk Uploader/@fazk_xd_0000001.mp4`** using MediaStore (`IS_PENDING`) on Android 10+, or the public Downloads folder after the legacy storage permission prompt on older versions. Chunks are transferred as base64 in 1 MB slices.
- `webView.restoreState` + `configChanges` keep the session across rotation; an error page with Retry is shown if the shell ever fails to load.

---

## Install

Copy `Upload full quality_fazkXD.apk` to the phone, open it, and allow "Install unknown apps" for the file manager/browser when prompted. On first launch the app loads the bundled UI immediately; the results card shows quality, fps, size, and `@fazk_xd_0000001.mp4`. Tap **Download** to save to `Downloads/Fazk Uploader`.
