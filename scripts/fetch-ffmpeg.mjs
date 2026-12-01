#!/usr/bin/env node
// Downloads an LGPL build of FFmpeg/FFprobe (BtbN FFmpeg-Builds, static, win64)
// and places them as Tauri sidecars in src-tauri/binaries/.
//
// Why LGPL: the LGPL build contains no GPL-only components (no x264/x265 etc.),
// which keeps BRNV Audio Looper free to use any license for its own code.
// We ship ffmpeg.exe / ffprobe.exe as separate, unmodified executables and
// invoke them as external processes. See THIRD_PARTY_NOTICES.md.
import { execSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, copyFileSync, rmSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const FFMPEG_VERSION = "8.1";
const ASSET = `ffmpeg-n${FFMPEG_VERSION}-latest-win64-lgpl-${FFMPEG_VERSION}`;
const URL = `https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/${ASSET}.zip`;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const binDir = join(root, "src-tauri", "binaries");
const cacheDir = join(root, ".cache");
const zipPath = join(cacheDir, `${ASSET}.zip`);

// Tauri resolves sidecars by the Rust target triple. Install for both Windows ABIs.
const TRIPLES = ["x86_64-pc-windows-msvc", "x86_64-pc-windows-gnu"];

const force = process.argv.includes("--force");
const already = TRIPLES.every((t) => existsSync(join(binDir, `ffmpeg-${t}.exe`)) && existsSync(join(binDir, `ffprobe-${t}.exe`)));
if (already && !force) {
  console.log("FFmpeg sidecars already present. Use --force to re-download.");
  process.exit(0);
}

mkdirSync(cacheDir, { recursive: true });
mkdirSync(binDir, { recursive: true });

if (!existsSync(zipPath) || force) {
  console.log(`Downloading ${URL}`);
  const res = await fetch(URL);
  if (!res.ok || !res.body) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  let received = 0;
  let lastPct = -1;
  const body = Readable.fromWeb(res.body);
  body.on("data", (chunk) => {
    received += chunk.length;
    if (total) {
      const pct = Math.floor((received / total) * 100);
      if (pct % 10 === 0 && pct !== lastPct) {
        lastPct = pct;
        console.log(`  ${pct}%`);
      }
    }
  });
  await pipeline(body, createWriteStream(zipPath));
}

const extractDir = join(cacheDir, "ffmpeg-extract");
rmSync(extractDir, { recursive: true, force: true });
mkdirSync(extractDir, { recursive: true });
// Windows 10+ ships bsdtar, which extracts zip archives. Call it by full path:
// a GNU tar from Git Bash earlier on PATH cannot read zip files.
const systemTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
const tar = existsSync(systemTar) ? `"${systemTar}"` : "tar";
execSync(`${tar} -xf "${zipPath}" -C "${extractDir}"`, { stdio: "inherit" });

const inner = readdirSync(extractDir).find((d) => statSync(join(extractDir, d)).isDirectory());
if (!inner) throw new Error("Unexpected archive layout");
const srcBin = join(extractDir, inner, "bin");

for (const t of TRIPLES) {
  copyFileSync(join(srcBin, "ffmpeg.exe"), join(binDir, `ffmpeg-${t}.exe`));
  copyFileSync(join(srcBin, "ffprobe.exe"), join(binDir, `ffprobe-${t}.exe`));
}
const licenseSrc = join(extractDir, inner, "LICENSE.txt");
if (existsSync(licenseSrc)) copyFileSync(licenseSrc, join(root, "src-tauri", "licenses", "FFMPEG_LICENSE.txt"));

rmSync(extractDir, { recursive: true, force: true });
console.log(`FFmpeg ${FFMPEG_VERSION} (LGPL) sidecars installed to src-tauri/binaries/`);
