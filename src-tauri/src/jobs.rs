//! Export and preview jobs exposed to the UI.

use crate::mixer::{self, Encoding, FfmpegEncoder, FfmpegSourceFactory, MixOutcome, MixSpec, Sink};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct Jobs {
    exports: Mutex<HashMap<String, Arc<AtomicBool>>>,
    preview_cancel: Mutex<Option<Arc<AtomicBool>>>,
    preview_counter: AtomicU64,
    /// The playback chunk being rendered; a newer one (after a seek) cancels it.
    render_cancel: Mutex<Option<Arc<AtomicBool>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub job_id: String,
    pub mix: MixSpec,
    pub encoding: Encoding,
    pub folder: String,
    pub file_name: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgress {
    pub job_id: String,
    pub frames_written: u64,
    pub total_frames: u64,
    pub elapsed_ms: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "status")]
pub enum ExportResult {
    Completed { path: String, file_name: String, duration: f64, elapsed_ms: u64, size_bytes: u64 },
    Cancelled { elapsed_ms: u64 },
}

/// Removes characters Windows does not allow in file names.
pub fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || c.is_control() { '_' } else { c })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches('.').trim();
    if trimmed.is_empty() { "BRNV Mix".to_string() } else { trimmed.chars().take(120).collect() }
}

/// `folder/name.ext`, or `folder/name (2).ext` etc. if the file already exists.
pub fn unique_path(folder: &Path, base: &str, ext: &str) -> PathBuf {
    let mut candidate = folder.join(format!("{base}.{ext}"));
    let mut n = 2;
    while candidate.exists() {
        candidate = folder.join(format!("{base} ({n}).{ext}"));
        n += 1;
    }
    candidate
}

fn run_export(app: &AppHandle, req: &ExportRequest, cancel: &AtomicBool) -> Result<ExportResult, String> {
    req.mix.validate()?;
    req.encoding.validate()?;
    let folder = PathBuf::from(&req.folder);
    if !folder.is_dir() {
        return Err("The destination folder no longer exists. Choose another folder.".into());
    }
    for seg in &req.mix.clips {
        if !Path::new(&seg.path).is_file() {
            return Err(format!("“{}” was moved or deleted. Remove it from the library or re-import it.", mixer::file_name(&seg.path)));
        }
    }

    let base = sanitize_file_name(&req.file_name);
    let final_path = unique_path(&folder, &base, req.encoding.extension());
    let part_path = final_path.with_extension(format!("{}.part", req.encoding.extension()));
    let started = Instant::now();

    let result = (|| {
        let mut encoder = FfmpegEncoder::spawn(&part_path, req.encoding, req.mix.sample_rate, &base)?;
        let job_id = req.job_id.clone();
        let outcome = mixer::mix(&req.mix, &FfmpegSourceFactory, &mut encoder as &mut dyn Sink, cancel, &mut |written, total| {
            let _ = app.emit(
                "export-progress",
                ExportProgress { job_id: job_id.clone(), frames_written: written, total_frames: total, elapsed_ms: started.elapsed().as_millis() as u64 },
            );
        })?;
        match outcome {
            MixOutcome::Completed { .. } => {
                encoder.finish()?;
                Ok(true)
            }
            MixOutcome::Cancelled => Ok(false), // encoder is dropped (killed) here
        }
    })();

    let elapsed_ms = started.elapsed().as_millis() as u64;
    match result {
        Ok(true) => {
            std::fs::rename(&part_path, &final_path).map_err(|e| format!("Could not finalise the file: {e}"))?;
            let size_bytes = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(0);
            // Let the UI play back the finished file.
            let _ = app.asset_protocol_scope().allow_file(&final_path);
            Ok(ExportResult::Completed {
                path: final_path.to_string_lossy().to_string(),
                file_name: final_path.file_name().unwrap().to_string_lossy().to_string(),
                duration: req.mix.total_duration,
                elapsed_ms,
                size_bytes,
            })
        }
        Ok(false) => {
            let _ = std::fs::remove_file(&part_path);
            Ok(ExportResult::Cancelled { elapsed_ms })
        }
        Err(e) => {
            let _ = std::fs::remove_file(&part_path);
            Err(e)
        }
    }
}

#[tauri::command]
pub async fn start_export(app: AppHandle, jobs: State<'_, Jobs>, request: ExportRequest) -> Result<ExportResult, String> {
    let cancel = Arc::new(AtomicBool::new(false));
    jobs.exports.lock().unwrap().insert(request.job_id.clone(), cancel.clone());
    let app2 = app.clone();
    let job_id = request.job_id.clone();
    let res = tauri::async_runtime::spawn_blocking(move || run_export(&app2, &request, &cancel))
        .await
        .map_err(|e| format!("Export task failed: {e}"))?;
    jobs.exports.lock().unwrap().remove(&job_id);
    res
}

#[tauri::command]
pub fn cancel_export(jobs: State<'_, Jobs>, job_id: String) -> bool {
    if let Some(flag) = jobs.exports.lock().unwrap().get(&job_id) {
        flag.store(true, Ordering::Relaxed);
        true
    } else {
        false
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewResult {
    pub path: Option<String>,
}

/// Renders a short WAV with the same engine used for export, so what you hear
/// in a transition preview is exactly what ends up in the file.
#[tauri::command]
pub async fn render_preview(app: AppHandle, jobs: State<'_, Jobs>, mix: MixSpec) -> Result<PreviewResult, String> {
    if mix.total_duration > 120.0 {
        return Err("Previews are limited to two minutes.".into());
    }
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(prev) = jobs.preview_cancel.lock().unwrap().replace(cancel.clone()) {
        prev.store(true, Ordering::Relaxed);
    }
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("previews");
    std::fs::create_dir_all(&dir).map_err(|e| format!("Could not create the preview cache: {e}"))?;
    // Keep the cache tidy: older previews are no longer needed.
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for e in entries.flatten() {
            let _ = std::fs::remove_file(e.path());
        }
    }
    let n = jobs.preview_counter.fetch_add(1, Ordering::Relaxed);
    let out = dir.join(format!("preview-{n}.wav"));

    let out2 = out.clone();
    let cancel2 = cancel.clone();
    let res = tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        let mut enc = FfmpegEncoder::spawn(&out2, Encoding::Wav { bit_depth: 16 }, mix.sample_rate, "Preview")?;
        match mixer::mix(&mix, &FfmpegSourceFactory, &mut enc as &mut dyn Sink, &cancel2, &mut |_, _| {})? {
            MixOutcome::Completed { .. } => {
                enc.finish()?;
                Ok(true)
            }
            MixOutcome::Cancelled => Ok(false),
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    if !res {
        let _ = std::fs::remove_file(&out);
        return Ok(PreviewResult { path: None });
    }
    // The folder rule in tauri.conf.json is not always honoured on Windows
    // (path form); allow this exact file so the player can load it.
    let _ = app.asset_protocol_scope().allow_file(&out);
    Ok(PreviewResult { path: Some(out.to_string_lossy().to_string()) })
}

/// Collects rendered audio in memory.
struct PcmSink(Vec<u8>);
impl Sink for PcmSink {
    fn write(&mut self, samples: &[f32]) -> Result<(), String> {
        self.0.reserve(samples.len() * 4);
        for s in samples {
            self.0.extend_from_slice(&s.to_le_bytes());
        }
        Ok(())
    }
}

/// Renders a short span of the mix (used by the mix player, which streams the
/// arrangement in consecutive chunks) and returns interleaved stereo f32 PCM.
/// No files are written. Same engine as the export, so playback matches it.
#[tauri::command]
pub async fn render_pcm(mix: MixSpec, jobs: State<'_, Jobs>) -> Result<tauri::ipc::Response, String> {
    if mix.total_duration > 60.0 {
        return Err("Playback chunks are limited to 60 seconds.".into());
    }
    // The player renders one chunk at a time, so a render that is still running
    // when a new one arrives belongs to an old position (a seek): stop it.
    let cancel = Arc::new(AtomicBool::new(false));
    if let Some(prev) = jobs.render_cancel.lock().unwrap().replace(cancel.clone()) {
        prev.store(true, Ordering::Relaxed);
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let frames = (mix.total_duration * mix.sample_rate as f64).round() as usize;
        let mut sink = PcmSink(Vec::with_capacity(frames * mixer::CHANNELS * 4));
        match mixer::mix(&mix, &FfmpegSourceFactory, &mut sink as &mut dyn Sink, &cancel, &mut |_, _| {})? {
            mixer::MixOutcome::Cancelled => Err("cancelled".into()),
            _ => Ok(sink.0),
        }
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn cancel_preview(jobs: State<'_, Jobs>) {
    if let Some(prev) = jobs.preview_cancel.lock().unwrap().take() {
        prev.store(true, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The UI (src/lib/types.ts) relies on these exact camelCase shapes.
    #[test]
    fn ipc_shapes_match_the_frontend() {
        let done = ExportResult::Completed { path: "p".into(), file_name: "f.mp3".into(), duration: 60.0, elapsed_ms: 5, size_bytes: 9 };
        let v = serde_json::to_value(&done).unwrap();
        assert_eq!(v["status"], "completed");
        assert_eq!(v["fileName"], "f.mp3");
        assert_eq!(v["elapsedMs"], 5);
        assert_eq!(v["sizeBytes"], 9);
        let v = serde_json::to_value(ExportResult::Cancelled { elapsed_ms: 3 }).unwrap();
        assert_eq!(v["elapsedMs"], 3);

        let wav: Encoding = serde_json::from_str(r#"{"kind":"wav","bitDepth":24}"#).unwrap();
        assert_eq!(wav, Encoding::Wav { bit_depth: 24 });
        let mp3: Encoding = serde_json::from_str(r#"{"kind":"mp3","bitrate":320}"#).unwrap();
        assert_eq!(mp3, Encoding::Mp3 { bitrate: 320 });

        let req: ExportRequest = serde_json::from_str(
            r#"{"jobId":"j","mix":{"clips":[{"path":"a.mp3","start":0,"duration":180},{"path":"b.mp3","start":175,"srcIn":1.5,"duration":200,"fadeIn":5,"keep":[[0,30],[40,200]]}],"totalDuration":3600,"fadeIn":0,"fadeOut":10,"sampleRate":44100},"encoding":{"kind":"wav","bitDepth":16},"folder":"D:/x","fileName":"Mix"}"#,
        )
        .unwrap();
        assert_eq!(req.mix.clips[1].src_in, 1.5);
        assert_eq!(req.mix.clips[1].fade_in, 5.0);
        assert_eq!(req.mix.clips[1].gain, 1.0);
        assert_eq!(req.mix.clips[1].keep.as_ref().unwrap()[1], [40.0, 200.0]);
        assert_eq!(req.mix.master_gain, 1.0);
        assert_eq!(req.mix.fade_out, 10.0);
    }

    #[test]
    fn sanitizes_windows_names() {
        assert_eq!(sanitize_file_name("a/b:c*?"), "a_b_c__");
        assert_eq!(sanitize_file_name("  .. "), "BRNV Mix");
        assert_eq!(sanitize_file_name("Mix."), "Mix");
    }

    #[test]
    fn unique_path_appends_counter() {
        let dir = std::env::temp_dir().join(format!("brnv-unique-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let first = unique_path(&dir, "Mix", "mp3");
        assert!(first.ends_with("Mix.mp3"));
        std::fs::write(&first, b"x").unwrap();
        assert!(unique_path(&dir, "Mix", "mp3").ends_with("Mix (2).mp3"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
