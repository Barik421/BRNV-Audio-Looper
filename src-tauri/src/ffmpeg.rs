//! Locating and spawning the bundled FFmpeg / FFprobe sidecars.
//!
//! The binaries are shipped unmodified next to the application executable
//! (Tauri `externalBin`) and run as separate processes. No FFmpeg code is
//! linked into this binary, which keeps the LGPL obligations simple.

use std::path::PathBuf;
use std::process::Command;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Prevents a console window from flashing up for each child process.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Copy, Debug)]
pub enum Tool {
    Ffmpeg,
    Ffprobe,
}

impl Tool {
    fn base_name(self) -> &'static str {
        match self {
            Tool::Ffmpeg => "ffmpeg",
            Tool::Ffprobe => "ffprobe",
        }
    }
    fn env_override(self) -> &'static str {
        match self {
            Tool::Ffmpeg => "BRNV_FFMPEG",
            Tool::Ffprobe => "BRNV_FFPROBE",
        }
    }
}

/// Resolves the path of a sidecar. Order:
/// 1. `BRNV_FFMPEG` / `BRNV_FFPROBE` environment variables (used by tests).
/// 2. Next to the current executable (installed app and `tauri dev`).
/// 3. `src-tauri/binaries/<name>-<triple>.exe` (cargo test from the crate dir).
pub fn tool_path(tool: Tool) -> Option<PathBuf> {
    if let Ok(p) = std::env::var(tool.env_override()) {
        let p = PathBuf::from(p);
        if p.is_file() {
            return Some(p);
        }
    }
    let exe_name = format!("{}{}", tool.base_name(), std::env::consts::EXE_SUFFIX);
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let candidate = dir.join(&exe_name);
            if candidate.is_file() {
                return Some(candidate);
            }
            // cargo test binaries live in target/<profile>/deps
            if let Some(parent) = dir.parent() {
                let candidate = parent.join(&exe_name);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("binaries");
    if let Ok(entries) = std::fs::read_dir(&manifest) {
        for e in entries.flatten() {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with(&format!("{}-", tool.base_name())) && name.ends_with(std::env::consts::EXE_SUFFIX) {
                return Some(e.path());
            }
        }
    }
    None
}

pub fn command(tool: Tool) -> Result<Command, String> {
    let path = tool_path(tool).ok_or_else(|| {
        format!(
            "{} was not found. Reinstall BRNV Audio Looper to restore the bundled audio engine.",
            tool.base_name()
        )
    })?;
    let mut cmd = Command::new(path);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    Ok(cmd)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    pub available: bool,
    pub ffmpeg_version: Option<String>,
    pub message: Option<String>,
}

pub fn engine_status() -> EngineStatus {
    let check = |tool: Tool| -> Result<String, String> {
        let out = command(tool)?
            .arg("-version")
            .output()
            .map_err(|e| format!("Could not start {}: {e}", tool.base_name()))?;
        if !out.status.success() {
            return Err(format!("{} failed to start.", tool.base_name()));
        }
        let text = String::from_utf8_lossy(&out.stdout);
        Ok(text.lines().next().unwrap_or_default().to_string())
    };
    match (check(Tool::Ffmpeg), check(Tool::Ffprobe)) {
        (Ok(v), Ok(_)) => {
            // "ffmpeg version n8.1-... Copyright" -> "n8.1-..."
            let version = v.split_whitespace().nth(2).map(|s| s.to_string());
            EngineStatus { available: true, ffmpeg_version: version, message: None }
        }
        (Err(e), _) | (_, Err(e)) => EngineStatus { available: false, ffmpeg_version: None, message: Some(e) },
    }
}
