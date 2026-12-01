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
fn default_export_folder(app: tauri::AppHandle) -> Option<String> {
    let p = app.path();
    p.audio_dir().or_else(|_| p.download_dir()).or_else(|_| p.document_dir()).ok().map(|d| d.to_string_lossy().to_string())
}

#[tauri::command]
fn folder_exists(path: String) -> bool {
    std::path::Path::new(&path).is_dir()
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
            default_export_folder,
            folder_exists,
            jobs::start_export,
            jobs::cancel_export,
            jobs::render_preview,
            jobs::cancel_preview,
        ])
        .run(tauri::generate_context!())
        .expect("error while running BRNV Audio Looper");
}
