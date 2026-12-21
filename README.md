# BRNV Audio Looper

Desktop app for Windows 11 that turns a few audio tracks into one long, seamless
mix (15 minutes to 10 hours) with equal-power crossfades. It works fully offline,
with no accounts and no servers.

**Stack:** Tauri 2 · Rust · React 19 · TypeScript · Vite · FFmpeg/FFprobe (LGPL v3 sidecars)

## Features (v0.2, all free)

- Import MP3, WAV, FLAC, M4A and OGG with drag-and-drop or a native dialog. Reorder by dragging the handle, or with the arrow keys.
- Three playback modes:
  - **Sequential Loop:** plays the tracks in library order.
  - **Random Shuffle:** independent random picks.
  - **Smart Shuffle** (default): plays every track once per round and never repeats a track back-to-back, including between rounds.
- Crossfade from 0 to 30 s, including the loop from the last track back to the first. The crossfade is limited to half of the shortest track.
- Target duration of 15, 30, 60, 90, 120 or 180 min, or a custom value from 1 to 600 min. Optional final fade-out.
- Timeline arrangement with a ruler, the real crossfade gain curves drawn over the waveforms, zoom (Ctrl + scroll) and horizontal scrolling.
- **Play the whole mix** (Space) from any point. Playback streams in chunks rendered by the export engine, so you hear exactly what will be in the file. Includes a playhead, click-to-jump and a **minimap** of the whole project for fast navigation.
- **Render area:** drag on the ruler, or press I and O at the playhead, to export only part of the mix.
- **Clip timeline, like an audio editor:** the generated mix becomes clips on lanes. Drag clips (also to another lane), split them with S or right-click, trim their edges, fade them with the handles on top. Empty space is silence, so deleting a clip or a selected part leaves a gap. Overlapping clips crossfade automatically. Lanes can be added and deleted. Reset returns to the selected mode; Ctrl+Z undoes edits.
- **Ctrl+V** imports files copied in File Explorer, or paths copied with Copy as path.
- **Resizable and collapsible panels** in the style of Premiere. The layout is remembered.
- The mix length can be **typed straight into TOTAL** (90, 45:00, 1:30:00, 2h, 90 хв).
- **8 interface languages:** Ukrainian, English, Polish, German, Spanish, French, Portuguese and Italian. The language follows Windows and can be changed in Settings. Shortcuts work in any keyboard layout.
- **Map-style zoom:** the wheel, two-finger scroll or a pinch zooms at the cursor; a sideways swipe or Shift + wheel moves. **F** expands the mix to the whole window, **F11** switches to full screen.
- **Fade-in and fade-out handles** directly on the timeline.
- **Volume and mastering:** master volume, the volume of each track, "Match loudness" (EBU R128, −14 LUFS) and a soft limiter that prevents clipping.
- **Track editor:** select part of the waveform, then keep only the selection or cut it out. Cuts are joined with a 30 ms crossfade, and the file itself is never changed.
- **Link tracks:** linked tracks always play together, back to back, even in shuffle modes.
- **Background track:** one track under the whole mix (rain, ambience, a voice-over) with its own volume, looped with a crossfade. Add it with the button or by dragging a file onto the "Background" strip.
- Track preview, and transition preview rendered by **the same engine as the export**.
- Export to MP3 (128–320 kbps) or WAV (16/24-bit, RF64 above 4 GB) at 44.1 or 48 kHz. Progress, elapsed time and cancellation are real. A 2-hour MP3 renders in about 55 s; the Rust process uses under 50 MB and the UI stays responsive.
- The export folder, format, bitrate, crossfade, duration, mode and panel layout are remembered between launches.

## Keyboard shortcuts

| Keys | Action |
|---|---|
| Space | Play / pause the mix |
| Home | Playhead to the start |
| = / − (or Ctrl+= / Ctrl+−) | Zoom the timeline in / out around the playhead |
| \ | Show the whole mix |
| Wheel, touchpad swipe | Scroll the timeline · Ctrl+wheel or pinch zooms at the cursor |
| I / O | Start / end of the render area at the playhead |
| Ctrl+V | Paste audio files from the clipboard |
| Ctrl+O | Add files |
| Ctrl+S / Ctrl+Shift+S | Save the project / save it as a new file |
| Ctrl+Shift+O | Open a project |
| Ctrl+Shift+N | New project |
| Ctrl+E | Export |
| Delete | Remove the selected track |
| Alt+↑ / Alt+↓ | Move the selected track in the library |
| Esc | Stop the preview, clear the area or the selection |

Releases and updates (Microsoft Store): [docs/RELEASING.md](docs/RELEASING.md).

## Projects

A project (`.brnvproj`, JSON) keeps the library (file paths, not the audio),
track edits, the timeline and the mix settings. With **Autosave** on (Settings)
changes are written as you work; a project that was never saved goes to
`%APPDATA%\com.brnv.audiolooper\autosave.brnvproj`. **Open the last project at
startup** reopens it. Double-clicking a `.brnvproj` file opens it.

The end of the mix is a handle on the timeline: drag it, or double-click it to
end the mix at the last clip (also in the right-click menu).

## Command line

The same executable renders mixes without a window, with the app's engine
(equal-power crossfades, Smart Shuffle, loudness matching, soft limiter):

Inside the app, the **Command line** button in the header (Ctrl+Shift+K) shows the
current mix as a command (or `--project` for a saved project, edits included) to
copy into PowerShell or a script — and takes a command back: paste one (written
by you or an AI) and press **Apply** to set the tracks and settings it names.

```powershell
BRNVLooper.exe --input "D:\Music\Loop" --crossfade 8 --gain -1 --out mix.wav
BRNVLooper.exe -i a.mp3 b.mp3 -o mix.mp3 --mode smart --duration 1h --normalize
BRNVLooper.exe --project "Night drive.brnvproj" --out night.mp3
```

`BRNVLooper.exe` is the alias of the Store version; the installer version is
`brnv-audio-looper.exe` in its install folder. Without `--duration` every track
plays once (folders in name order). `--help` lists all options. Exit code 0 =
done, 1 = failed, 2 = wrong arguments; progress goes to stderr, the output path
to stdout.

```python
import subprocess
subprocess.run(["BRNVLooper.exe", "--input", r"D:\Music\Loop", "--crossfade", "8",
                "--gain", "-1", "--out", "mix.wav", "--quiet"], check=True)
```

## How it works

```
React UI ──invoke──▶ Rust commands ──spawn──▶ ffprobe   (metadata)
                                   ──spawn──▶ ffmpeg    (decode each segment → f32 PCM pipe)
                     Rust mixer (equal-power crossfade, fades, clamp)
                                   ──pipe───▶ ffmpeg    (encode MP3/WAV)
```

- `src/lib/arrangement.ts` builds the play order and timeline. The order is reproducible from a seed, and Reshuffle generates a new seed. `src/lib/timeline.ts` turns it into clips and holds the editing operations. The exact clip list is sent to Rust (`mixer.rs` mixes free clips: gaps are silence), so the export always matches what is shown.
- `src-tauri/src/mixer.rs` is a streaming mixer. Memory use is bounded by the crossfade length, whatever the mix duration. Progress is the number of frames actually written to the encoder.
- `src-tauri/src/jobs.rs` handles exports and previews. The output goes to `name.mp3.part` and is renamed only after it completes. On cancellation or error the partial file is deleted.
- `src/lib/entitlements.ts` is the single place for feature limits. Everything is free today; a future paid tier changes only this file.

## Development

Requirements: Node 20+, Rust (stable) and WebView2. Windows 11 already includes WebView2.

```powershell
npm install
npm run fetch-ffmpeg     # downloads the FFmpeg 8.1 LGPL v3 build (BtbN) into src-tauri/binaries
npm run tauri dev
```

On this machine the toolchain is on drive D (Rust GNU + MinGW), because drive C
has no free space. Before building, run:

```powershell
. .\scripts\dev-env.ps1
```

Once drive C has space, you can install the MSVC Build Tools and switch with
`rustup default stable-x86_64-pc-windows-msvc`. The code does not change.

### Tests

```powershell
npm test                          # arrangement logic (vitest)
cd src-tauri; cargo test --lib    # mixer, crossfade, cancellation, file names
```

### Release build

```powershell
npm run tauri build               # NSIS installer in src-tauri/target/release/bundle
```

## License compliance (FFmpeg)

The app uses the LGPL v3 build of FFmpeg (`--enable-version3`, no GPL or non-free components). It ships as
separate, unmodified `ffmpeg.exe` / `ffprobe.exe` sidecars and is started as an
external process. The license texts and the source link are installed in the
`licenses/` folder and can be opened from **Settings → Open License Files**.
See `src-tauri/licenses/THIRD_PARTY_NOTICES.txt`.
