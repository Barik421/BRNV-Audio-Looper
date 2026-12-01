# Releases, versions and updates

## Versions

- **One source of truth:** the `version` field in `package.json`. `tauri.conf.json` reads it directly (`"version": "../package.json"`). The version in `src-tauri/Cargo.toml` must match it; `npm run version:check` verifies this.
- **Format:** `MAJOR.MINOR.PATCH` with no pre-release suffixes. Microsoft Store (MSIX) needs a four-part version, so the Store gets `MAJOR.MINOR.PATCH.0`. The fourth part is reserved by the Store and must be `0`.
- **When to bump which part:**
  - PATCH: fixes only.
  - MINOR: new features. Existing settings and the stored layout stay compatible.
  - MAJOR: a change that breaks stored data. Settings are stored under versioned keys (`brnv.audio-looper.settings.v1`, `…layout.v1`), so with an incompatible format bump the `vN` suffix in the key instead of breaking old values.
- **The version must only grow.** The Store and Windows will not install a package with a version lower than or equal to the one already installed.

## How the app learns it was updated

On startup the app compares its version with the one stored in `localStorage` (`brnv.audio-looper.last-version`). If they differ, the user sees "Updated to version X". Settings, the export folder and the panel layout are kept. The app makes no network requests, in line with the "fully offline" requirement.

## Update channels

| Channel | Who installs the update | What to do in the app |
|---|---|---|
| **Microsoft Store** (main) | The Store does it automatically | Nothing. A built-in updater is **not allowed** in a Store build (Store policy 10.2.x: an app must not update itself outside the Store). |
| GitHub / direct installer (`.exe`) | The user installs the new version over the old one | Possible later: an optional "Check for updates" (GitHub Releases + the Tauri updater plugin with a signature). It is **off by default** and would need a separate build flavor, because it needs internet access. |

That is why v0.x has no update checker: the main distribution path is the Store, and the app is offline by spec.

## Preparing for the Microsoft Store

1. **Package format.** There are two options:
   - **MSIX (recommended).** Build the release (`npm run tauri build`) and package `target/release` with the MSIX Packaging Tool or `makeappx`. The package must contain `brnv-audio-looper.exe`, `ffmpeg.exe`, `ffprobe.exe` and the `licenses/` folder. Set the Identity to the values from Partner Center, and the version to `X.Y.Z.0`. The Store signs MSIX packages itself.
   - **EXE/MSI in the Store.** The current NSIS installer can be submitted as a Win32 app. It must be code-signed, hosted at a permanent HTTPS address with a version in the URL, and support a silent install (`/S`).
2. **Capabilities.** `runFullTrust` is needed for desktop apps and to run FFmpeg. No network capabilities are needed.
3. **FFmpeg license (LGPL v3).** `licenses/` already contains the license text and the link to the source code. The Store description must mention the use of FFmpeg under the LGPL. FFmpeg ships as unmodified separate `.exe` files.
4. **Store data.** The app stores no data in the cloud and collects nothing. The privacy policy says "no data is collected"; a template can be taken from `BRNV-Text-Shortcuts-Windows/PRIVACY.md`.
5. **Before every release:**
   - `npm run version:check`, `npm test`, `cargo test --lib`
   - a full build
   - a manual check: import, preview, a 60-minute MP3 export, cancel.

## Release checklist

```powershell
# 1. bump the version in package.json and src-tauri/Cargo.toml
npm run version:check
npm test
cd src-tauri; cargo test --lib; cd ..
npm run tauri build
# 2. tag
git tag v0.2.0; git push --tags
```
