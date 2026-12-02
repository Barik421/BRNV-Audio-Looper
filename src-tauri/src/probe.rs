//! Audio metadata (FFprobe) and downsampled waveform peaks (FFmpeg).

use crate::ffmpeg::{command, Tool};
use serde::Serialize;
use std::io::Read;
use std::path::Path;
use std::process::Stdio;

pub const SUPPORTED_EXTENSIONS: [&str; 5] = ["mp3", "wav", "flac", "m4a", "ogg"];

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AudioInfo {
    pub path: String,
    pub file_name: String,
    pub format: String,
    pub codec: String,
    pub duration: f64,
    pub sample_rate: u32,
    pub channels: u32,
    pub bit_rate: Option<u64>,
    pub size_bytes: u64,
}

pub fn probe(path: &str) -> Result<AudioInfo, String> {
    let p = Path::new(path);
    let file_name = p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string());
    let ext = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if !SUPPORTED_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!("“{file_name}” is not a supported format. Use MP3, WAV, FLAC, M4A or OGG."));
    }
    let meta = std::fs::metadata(p).map_err(|_| format!("“{file_name}” could not be found or opened."))?;

    let out = command(Tool::Ffprobe)?
        .args([
            "-v", "error",
            "-select_streams", "a:0",
            "-show_entries", "format=duration,bit_rate:stream=codec_name,sample_rate,channels,duration",
            "-of", "json",
        ])
        .arg(path)
        .output()
        .map_err(|e| format!("Could not start FFprobe: {e}"))?;
    if !out.status.success() {
        return Err(format!("“{file_name}” could not be read. The file may be damaged or not an audio file."));
    }
    let v: serde_json::Value =
        serde_json::from_slice(&out.stdout).map_err(|_| format!("“{file_name}” returned unreadable metadata."))?;
    let stream = v["streams"].get(0).ok_or_else(|| format!("“{file_name}” contains no audio stream."))?;

    let num = |x: &serde_json::Value| -> Option<f64> { x.as_str().and_then(|s| s.parse::<f64>().ok()).or_else(|| x.as_f64()) };
    let duration = num(&v["format"]["duration"]).or_else(|| num(&stream["duration"])).unwrap_or(0.0);
    if !(duration > 0.5) {
        return Err(format!("“{file_name}” is too short or its duration is unknown."));
    }
    Ok(AudioInfo {
        path: path.to_string(),
        file_name,
        format: ext.to_uppercase(),
        codec: stream["codec_name"].as_str().unwrap_or("unknown").to_string(),
        duration,
        sample_rate: num(&stream["sample_rate"]).unwrap_or(0.0) as u32,
        channels: stream["channels"].as_u64().unwrap_or(0) as u32,
        bit_rate: num(&v["format"]["bit_rate"]).map(|b| b as u64),
        size_bytes: meta.len(),
    })
}

/// Integrated loudness (EBU R128 / LUFS) of the whole file, used to match the
/// perceived volume of tracks. Returns None for silence.
pub fn loudness(path: &str) -> Result<Option<f64>, String> {
    let out = command(Tool::Ffmpeg)?
        .args(["-nostdin", "-hide_banner", "-nostats", "-i"])
        .arg(path)
        .args(["-map", "0:a:0", "-vn", "-af", "ebur128=framelog=quiet", "-f", "null", "-"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .output()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    let text = String::from_utf8_lossy(&out.stderr);
    Ok(parse_integrated_loudness(&text))
}

/// Finds "I: -14.2 LUFS" in the ebur128 summary.
pub fn parse_integrated_loudness(text: &str) -> Option<f64> {
    let summary = text.rsplit("Summary:").next()?;
    summary.lines().find_map(|l| {
        let l = l.trim();
        let v = l.strip_prefix("I:")?.trim().strip_suffix("LUFS")?.trim();
        v.parse::<f64>().ok().filter(|x| x.is_finite() && *x > -70.0)
    })
}

/// Returns `buckets` peak values in 0..=1, computed from a low-rate mono decode.
/// Cheap enough for multi-minute files and independent of output mix length.
pub fn waveform(path: &str, buckets: usize) -> Result<Vec<f32>, String> {
    const RATE: u32 = 8000;
    let buckets = buckets.clamp(16, 4096);
    let mut child = command(Tool::Ffmpeg)?
        .args(["-nostdin", "-hide_banner", "-loglevel", "error", "-i"])
        .arg(path)
        .args(["-map", "0:a:0", "-vn", "-ac", "1", "-ar", &RATE.to_string(), "-f", "s16le", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
    let mut raw = Vec::new();
    child.stdout.take().unwrap().read_to_end(&mut raw).map_err(|e| e.to_string())?;
    let _ = child.wait();

    let samples: Vec<i16> = raw.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]])).collect();
    if samples.is_empty() {
        return Err("No audio could be decoded for the waveform.".into());
    }
    let per = (samples.len() as f64 / buckets as f64).max(1.0);
    let mut peaks = Vec::with_capacity(buckets);
    let mut max_all = 1i32;
    for b in 0..buckets {
        let start = (b as f64 * per) as usize;
        let end = (((b + 1) as f64 * per) as usize).min(samples.len());
        let peak = samples.get(start..end).map(|s| s.iter().map(|x| (*x as i32).abs()).max().unwrap_or(0)).unwrap_or(0);
        max_all = max_all.max(peak);
        peaks.push(peak);
    }
    // Normalise per track so quiet files still show a readable shape.
    Ok(peaks.into_iter().map(|p| ((p as f32 / max_all as f32) * 1000.0).round() / 1000.0).collect())
}

#[cfg(test)]
mod tests {
    #[test]
    fn parses_ebur128_summary() {
        let text = "[Parsed_ebur128_0 @ 0x1] Summary:\n\n  Integrated loudness:\n    I:         -16.4 LUFS\n    Threshold: -26.6 LUFS\n";
        assert_eq!(super::parse_integrated_loudness(text), Some(-16.4));
        assert_eq!(super::parse_integrated_loudness("Summary:\n    I:         -inf LUFS\n"), None);
        assert_eq!(super::parse_integrated_loudness("nothing"), None);
    }
}
