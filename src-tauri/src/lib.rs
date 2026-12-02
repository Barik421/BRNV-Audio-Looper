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
        ])
        .run(tauri::generate_context!())
        .expect("error while running BRNV Audio Looper");
}
