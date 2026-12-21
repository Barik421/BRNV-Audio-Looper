pub mod cli;
mod ffmpeg;
mod jobs;
mod mixer;
mod probe;

use tauri::Manager;

#[tauri::command]
fn engine_status() -> ffmpeg::EngineStatus {
    ffmpeg::engine_status()
}

/// Reads metadata and grants the asset protocol access to this one file so the
/// UI can play it. Access is never granted to anything the user did not import.
#[tauri::command]
async fn probe_audio(app: tauri::AppHandle, path: String) -> Result<probe::AudioInfo, String> {
    let p = path.clone();
    let info = tauri::async_runtime::spawn_blocking(move || probe::probe(&p)).await.map_err(|e| e.to_string())??;
    let _ = app.asset_protocol_scope().allow_file(&path);
    Ok(info)
}

#[tauri::command]
async fn audio_waveform(path: String, buckets: usize) -> Result<Vec<f32>, String> {
    tauri::async_runtime::spawn_blocking(move || probe::waveform(&path, buckets)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn audio_loudness(path: String) -> Result<Option<f64>, String> {
    tauri::async_runtime::spawn_blocking(move || probe::loudness(&path)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
fn default_export_folder(app: tauri::AppHandle) -> Option<String> {
    let p = app.path();
    p.audio_dir().or_else(|_| p.download_dir()).or_else(|_| p.document_dir()).ok().map(|d| d.to_string_lossy().to_string())
}

#[tauri::command]
fn folder_exists(path: String) -> bool {
    std::path::Path::new(&path).is_dir()
}

pub const PROJECT_EXTENSION: &str = "brnvproj";

fn is_project(path: &std::path::Path) -> bool {
    path.extension().is_some_and(|e| e.eq_ignore_ascii_case(PROJECT_EXTENSION))
}

#[tauri::command]
fn read_project(path: String) -> Result<String, String> {
    let p = std::path::Path::new(&path);
    if !is_project(p) {
        return Err("This is not a BRNV Audio Looper project (.brnvproj).".into());
    }
    let meta = std::fs::metadata(p).map_err(|_| "The project file could not be found.".to_string())?;
    if meta.len() > 64 * 1024 * 1024 {
        return Err("The project file is too large.".into());
    }
    std::fs::read_to_string(p).map_err(|e| format!("Could not read the project: {e}"))
}

/// Writes a project atomically (a temporary file renamed over the old one),
/// so a crash while saving never leaves a half-written project.
#[tauri::command]
fn write_project(path: String, contents: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    if !is_project(p) {
        return Err("Projects are saved as .brnvproj files.".into());
    }
    let tmp = p.with_extension("brnvproj.tmp");
    std::fs::write(&tmp, contents.as_bytes()).map_err(|e| format!("Could not save the project: {e}"))?;
    std::fs::rename(&tmp, p).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Could not save the project: {e}")
    })
}

/// Where the project is autosaved when it has not been saved to a file yet.
#[tauri::command]
fn autosave_path(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("autosave.{PROJECT_EXTENSION}")).to_string_lossy().to_string())
}

/// A project file the app was started with (double-click / "Open with").
#[tauri::command]
fn startup_project() -> Option<String> {
    std::env::args().skip(1).find(|a| {
        let p = std::path::Path::new(a);
        is_project(p) && p.is_file()
    })
}

/// How a command line should start this app: the Store alias when installed
/// from the Microsoft Store (its folder can't be run directly), else this exe.
#[tauri::command]
fn cli_executable() -> String {
    let exe = std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    if exe.is_empty() || exe.to_ascii_lowercase().contains("\\windowsapps\\") {
        "BRNVLooper.exe".into()
    } else {
        exe
    }
}

/// The audio files a command's --input names (folders are read in name order).
#[tauri::command]
fn collect_audio_inputs(paths: Vec<String>) -> Result<Vec<String>, String> {
    cli::collect_inputs(&paths)
}

/// File paths on the clipboard: files copied in File Explorer (CF_HDROP), or
/// text containing paths (e.g. Explorer's "Copy as path", one per line).
/// Only paths that exist are returned; the UI filters by audio format.
#[tauri::command]
fn clipboard_paths() -> Vec<String> {
    #[cfg(windows)]
    {
        use clipboard_win::{formats, get_clipboard};
        if let Ok(files) = get_clipboard::<Vec<String>, _>(formats::FileList) {
            if !files.is_empty() {
                return files;
            }
        }
        if let Ok(text) = get_clipboard::<String, _>(formats::Unicode) {
            return paths_from_text(&text);
        }
    }
    Vec::new()
}

fn paths_from_text(text: &str) -> Vec<String> {
    text.lines()
        .map(|l| l.trim().trim_matches('"').trim())
        .filter(|l| !l.is_empty() && std::path::Path::new(l).is_file())
        .map(|l| l.to_string())
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_copy_as_path_text() {
        let dir = std::env::temp_dir().join(format!("brnv-clip-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a b.mp3");
        std::fs::write(&a, b"x").unwrap();
        let text = format!("\"{}\"\r\n\"{}\"\r\nnot a path", a.display(), dir.join("missing.wav").display());
        assert_eq!(super::paths_from_text(&text), vec![a.to_string_lossy().to_string()]);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(jobs::Jobs::default())
        .invoke_handler(tauri::generate_handler![
            engine_status,
            probe_audio,
            audio_waveform,
            audio_loudness,
            default_export_folder,
            folder_exists,
            jobs::start_export,
            jobs::cancel_export,
            jobs::render_preview,
            jobs::render_pcm,
            clipboard_paths,
            jobs::cancel_preview,
            read_project,
            write_project,
            autosave_path,
            startup_project,
            cli_executable,
            collect_audio_inputs,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BRNV Audio Looper");
}
