//! Clip mix engine.
//!
//! A mix is a set of clips placed on a timeline, as in an audio editor: each
//! clip plays part of a file (`src_in` .. `src_in + duration`, measured on the
//! track after trimming/cutting) starting at `start`, with its own gain and
//! equal-power fade-in/out. Where clips overlap they are simply summed — a
//! fade-out over a fade-in is an equal-power crossfade; where there is no clip
//! there is silence. Clips are decoded on demand, so memory stays small for
//! any mix length, and any span can be rendered on its own (player chunks,
//! previews, range export) with exactly the same result as the full mix.

use crate::ffmpeg::{command, Tool};
use serde::Deserialize;
use std::f64::consts::FRAC_PI_2;
use std::io::{Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const CHANNELS: usize = 2;
const CHUNK_FRAMES: usize = 8192;
/// Crossfade used at cut points inside an edited track (keeps cuts click-free).
pub const EDIT_CROSSFADE_SECONDS: f64 = 0.03;
/// Soft limiter threshold, ≈ −1 dBFS.
const LIMIT_THRESHOLD: f32 = 0.891;
/// Longest mix we accept.
const MAX_SECONDS: f64 = 24.0 * 3600.0;

fn one() -> f32 {
    1.0
}

/// What a decoder needs: a part of one (possibly trimmed/cut) file.
#[derive(Deserialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub path: String,
    /// In-point on the (edited) track timeline, seconds.
    #[serde(default)]
    pub start: f64,
    /// Length from the in-point, seconds. `None` = until the end.
    #[serde(default)]
    pub duration: Option<f64>,
    /// Parts of the source file to keep (file seconds), joined with short crossfades.
    #[serde(default)]
    pub keep: Option<Vec<[f64; 2]>>,
}

/// One clip on the timeline.
#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub path: String,
    /// Timeline position, seconds.
    pub start: f64,
    /// Where in the (edited) track the clip begins, seconds.
    #[serde(default)]
    pub src_in: f64,
    pub duration: f64,
    #[serde(default = "one")]
    pub gain: f32,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    #[serde(default)]
    pub keep: Option<Vec<[f64; 2]>>,
}

impl Default for Clip {
    fn default() -> Self {
        Self { path: String::new(), start: 0.0, src_in: 0.0, duration: 0.0, gain: 1.0, fade_in: 0.0, fade_out: 0.0, keep: None }
    }
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MixSpec {
    pub clips: Vec<Clip>,
    /// Length of this output, seconds.
    pub total_duration: f64,
    /// Where this output starts on the mix timeline, seconds.
    #[serde(default)]
    pub timeline_offset: f64,
    /// Length of the whole mix, seconds (for the master fade-out). `None` = this output.
    #[serde(default)]
    pub timeline_total: Option<f64>,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    #[serde(default = "one")]
    pub master_gain: f32,
    pub sample_rate: u32,
}

impl Default for MixSpec {
    fn default() -> Self {
        Self { clips: Vec::new(), total_duration: 0.0, timeline_offset: 0.0, timeline_total: None, fade_in: 0.0, fade_out: 0.0, master_gain: 1.0, sample_rate: 44_100 }
    }
}

impl MixSpec {
    fn timeline_len(&self) -> f64 {
        self.timeline_total.unwrap_or(self.timeline_offset + self.total_duration)
    }

    pub fn validate(&self) -> Result<(), String> {
        if !(self.total_duration > 0.0 && self.total_duration <= MAX_SECONDS) {
            return Err("Mix duration must be between 1 second and 24 hours.".into());
        }
        for c in &self.clips {
            if !(c.duration > 0.0) || c.start < -MAX_SECONDS || c.start > MAX_SECONDS || c.src_in < 0.0 {
                return Err("A clip on the timeline is invalid.".into());
            }
            if !(0.0..=16.0).contains(&c.gain) {
                return Err("Volume is out of range.".into());
            }
            if c.fade_in < 0.0 || c.fade_out < 0.0 {
                return Err("A clip fade is invalid.".into());
            }
        }
        if !(0.0..=8.0).contains(&self.master_gain) {
            return Err("Master volume is out of range.".into());
        }
        if self.fade_in < 0.0 || self.fade_out < 0.0 || self.fade_in + self.fade_out > self.timeline_len() + 0.001 {
            return Err("Fade lengths are longer than the mix itself.".into());
        }
        if self.timeline_offset < 0.0 || self.timeline_offset + self.total_duration > self.timeline_len() + 0.001 {
            return Err("The selected range is outside the mix.".into());
        }
        if ![44_100, 48_000].contains(&self.sample_rate) {
            return Err("Sample rate must be 44.1 kHz or 48 kHz.".into());
        }
        Ok(())
    }
}

/// A stream of interleaved stereo f32 frames.
pub trait Source {
    /// Fills `buf` with up to `max_frames` frames. Returns frames read; 0 = end.
    fn read(&mut self, buf: &mut Vec<f32>, max_frames: usize) -> Result<usize, String>;
    /// Called once the source is exhausted; reports decoder failures.
    fn finish(&mut self) -> Result<(), String> {
        Ok(())
    }
}

pub trait SourceFactory {
    fn open(&self, seg: &Segment, sample_rate: u32) -> Result<Box<dyn Source>, String>;
}

pub trait Sink {
    fn write(&mut self, samples: &[f32]) -> Result<(), String>;
}

#[derive(Debug, PartialEq, Eq)]
pub enum MixOutcome {
    Completed { frames: u64 },
    Cancelled,
}

/// Transparent below ≈ −1 dBFS; above it, peaks are rounded off smoothly
/// instead of hard-clipping when tracks or the master are turned up.
#[inline]
pub fn soft_limit(x: f32) -> f32 {
    let a = x.abs();
    if a <= LIMIT_THRESHOLD {
        return x;
    }
    let room = 1.0 - LIMIT_THRESHOLD;
    (LIMIT_THRESHOLD + room * ((a - LIMIT_THRESHOLD) / room).tanh()).copysign(x)
}

/// A clip that is currently sounding.
struct Active {
    src: Box<dyn Source>,
    /// Timeline frames.
    start: i64,
    end: i64,
    /// Frames already consumed from the clip (clip-local position).
    pos: i64,
    len: i64,
    fade_in: i64,
    fade_out: i64,
    gain: f32,
    path: String,
    decoded: usize,
    exhausted: bool,
}

impl Active {
    #[inline]
    fn gain_at(&self, u: i64) -> f32 {
        let mut g = self.gain as f64;
        if self.fade_in > 0 && u < self.fade_in {
            g *= ((u as f64 + 0.5) / self.fade_in as f64 * FRAC_PI_2).sin();
        }
        let from_end = self.len - u;
        if self.fade_out > 0 && from_end <= self.fade_out {
            g *= ((from_end as f64 - 0.5).max(0.0) / self.fade_out as f64 * FRAC_PI_2).sin();
        }
        g as f32
    }
}

pub fn mix(
    spec: &MixSpec,
    factory: &dyn SourceFactory,
    sink: &mut dyn Sink,
    cancel: &AtomicBool,
    on_progress: &mut dyn FnMut(u64, u64),
) -> Result<MixOutcome, String> {
    spec.validate()?;
    let sr = spec.sample_rate as f64;
    let fr = |s: f64| (s * sr).round() as i64;
    let total = fr(spec.total_duration).max(0) as u64;
    let out_start = fr(spec.timeline_offset);
    let out_end = out_start + total as i64;
    let timeline_total = fr(spec.timeline_len());
    let master_in = fr(spec.fade_in);
    let master_out = fr(spec.fade_out);

    // Clips that touch this output, in start order.
    let mut pending: Vec<&Clip> = spec.clips.iter().filter(|c| fr(c.start) < out_end && fr(c.start + c.duration) > out_start).collect();
    pending.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    let mut next = 0usize;
    let mut active: Vec<Active> = Vec::new();

    let mut acc: Vec<f32> = Vec::with_capacity(CHUNK_FRAMES * CHANNELS);
    let mut buf: Vec<f32> = Vec::with_capacity(CHUNK_FRAMES * CHANNELS);
    let mut written: u64 = 0;
    let mut last_report = Instant::now();

    while written < total {
        if cancel.load(Ordering::Relaxed) {
            return Ok(MixOutcome::Cancelled);
        }
        let n = ((total - written) as usize).min(CHUNK_FRAMES);
        let t0 = out_start + written as i64;
        let t1 = t0 + n as i64;

        // Start every clip that begins before the end of this chunk.
        while next < pending.len() && fr(pending[next].start) < t1 {
            let c = pending[next];
            next += 1;
            let start = fr(c.start);
            let len = fr(c.duration);
            let u0 = (t0 - start).max(0); // clip-local offset where we join it
            let seg = Segment { path: c.path.clone(), start: c.src_in + u0 as f64 / sr, duration: Some((len - u0) as f64 / sr), keep: c.keep.clone() };
            active.push(Active {
                src: factory.open(&seg, spec.sample_rate)?,
                start,
                end: start + len,
                pos: u0,
                len,
                fade_in: fr(c.fade_in).min(len),
                fade_out: fr(c.fade_out).min(len),
                gain: c.gain,
                path: c.path.clone(),
                decoded: 0,
                exhausted: false,
            });
        }

        acc.clear();
        acc.resize(n * CHANNELS, 0.0);
        for a in active.iter_mut() {
            let from = a.start.max(t0);
            let to = a.end.min(t1);
            if to <= from {
                continue;
            }
            let need = (to - from) as usize;
            buf.clear();
            while !a.exhausted && buf.len() / CHANNELS < need {
                let want = need - buf.len() / CHANNELS;
                let got = a.src.read(&mut buf, want)?;
                if got == 0 {
                    a.exhausted = true;
                }
                a.decoded += got;
            }
            let have = buf.len() / CHANNELS; // a file may end a hair early: the rest is silence
            let off = (from - t0) as usize;
            for k in 0..have.min(need) {
                let g = a.gain_at(a.pos + k as i64);
                for c in 0..CHANNELS {
                    acc[(off + k) * CHANNELS + c] += buf[k * CHANNELS + c] * g;
                }
            }
            a.pos += need as i64;
        }
        // Retire clips that ended in this chunk.
        let mut i = 0;
        while i < active.len() {
            if active[i].end <= t1 {
                let mut a = active.swap_remove(i);
                drop_source(&mut a)?;
            } else {
                i += 1;
            }
        }

        // Master: gain, fades on the whole-mix timeline, safety limiter.
        for f in 0..n {
            let t = t0 + f as i64;
            let mut g = spec.master_gain as f64;
            if master_in > 0 && t < master_in {
                g *= ((t.max(0) as f64 + 0.5) / master_in as f64 * FRAC_PI_2).sin();
            }
            let from_end = (timeline_total - t).max(1);
            if master_out > 0 && from_end <= master_out {
                g *= ((from_end as f64 - 0.5) / master_out as f64 * FRAC_PI_2).sin();
            }
            for c in 0..CHANNELS {
                let s = &mut acc[f * CHANNELS + c];
                *s = soft_limit(*s * g as f32).clamp(-1.0, 1.0);
            }
        }
        sink.write(&acc)?;
        written += n as u64;
        if last_report.elapsed() >= Duration::from_millis(100) || written >= total {
            last_report = Instant::now();
            on_progress(written, total);
        }
    }
    for mut a in active.drain(..) {
        // Clips still sounding at the end of the output are cut off — not an error.
        let _ = drop_source(&mut a);
    }
    on_progress(written, total);
    Ok(MixOutcome::Completed { frames: written })
}

/// Closes a clip's decoder; a decoder that failed without producing audio is an error.
fn drop_source(a: &mut Active) -> Result<(), String> {
    if a.exhausted {
        a.src.finish()?;
    }
    if a.decoded == 0 && a.exhausted {
        return Err(format!("“{}” produced no audio.", file_name(&a.path)));
    }
    Ok(())
}

pub fn file_name(path: &str) -> String {
    std::path::Path::new(path).file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| path.to_string())
}

// ---------------------------------------------------------------------------
// FFmpeg-backed decoder and encoder
// ---------------------------------------------------------------------------

fn spawn_stderr_reader(mut child_stderr: std::process::ChildStderr) -> JoinHandle<String> {
    std::thread::spawn(move || {
        let mut s = String::new();
        let _ = child_stderr.read_to_string(&mut s);
        s
    })
}

pub struct FfmpegDecoder {
    child: Child,
    stdout: ChildStdout,
    stderr: Option<JoinHandle<String>>,
    pending: Vec<u8>,
    bytes: Vec<u8>,
    path: String,
}

impl FfmpegDecoder {
    pub fn spawn(seg: &Segment, sample_rate: u32) -> Result<Self, String> {
        let mut cmd = command(Tool::Ffmpeg)?;
        cmd.args(["-nostdin", "-hide_banner", "-loglevel", "error"]);
        let keep: Vec<[f64; 2]> = seg.keep.clone().unwrap_or_default().into_iter().filter(|r| r[1] > r[0]).collect();
        if keep.len() <= 1 {
            // Whole file, or a single trimmed region: fast input seeking.
            let base = keep.first().map(|r| r[0]).unwrap_or(0.0);
            let start = base + seg.start;
            let mut len = seg.duration;
            if let Some(r) = keep.first() {
                let avail = (r[1] - start).max(0.0);
                len = Some(len.map_or(avail, |d| d.min(avail)));
            }
            if start > 0.0 {
                cmd.args(["-ss", &format!("{:.6}", start)]);
            }
            cmd.arg("-i").arg(&seg.path);
            if let Some(d) = len {
                cmd.args(["-t", &format!("{:.6}", d.max(0.0))]);
            }
            cmd.args(["-map", "0:a:0"]);
        } else {
            // Several kept parts (something was cut out of the middle): join them
            // with short crossfades inside FFmpeg, then apply the in-point/length.
            // Parts wholly before the in-point are skipped and the input is seeked,
            // so playing from minute 6 doesn't decode minutes 0-6 first.
            let (seek, parts, start) = prune_keep(&keep, seg.start, seg.duration);
            if seek > 0.0 {
                cmd.args(["-ss", &format!("{:.6}", seek)]);
            }
            cmd.arg("-i").arg(&seg.path);
            cmd.args(["-filter_complex", &keep_filter(&parts, start, seg.duration), "-map", "[out]"]);
        }
        cmd.args(["-vn", "-ac", "2", "-ar", &sample_rate.to_string(), "-f", "f32le", "pipe:1"]);
        let mut child = cmd
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
        let stdout = child.stdout.take().unwrap();
        let stderr = Some(spawn_stderr_reader(child.stderr.take().unwrap()));
        Ok(Self { child, stdout, stderr, pending: Vec::new(), bytes: vec![0u8; CHUNK_FRAMES * CHANNELS * 4], path: seg.path.clone() })
    }
}

/// Drops kept parts that the span [start, start + duration) (edited seconds)
/// does not need. Returns the file time to seek the input to, the remaining
/// parts relative to that time, and the in-point within them. Leading parts go
/// only when the span starts after the crossfade into the next part, where the
/// joined audio is exactly that next part, so the result sounds the same.
pub fn prune_keep(parts: &[[f64; 2]], start: f64, duration: Option<f64>) -> (f64, Vec<[f64; 2]>, f64) {
    let xf = EDIT_CROSSFADE_SECONDS;
    // Edited position where each part begins.
    let mut pos = Vec::with_capacity(parts.len());
    let mut p = 0.0;
    for r in parts {
        pos.push(p);
        p += (r[1] - r[0]) - xf;
    }
    let mut first = 0;
    for i in 1..parts.len() {
        if pos[i] + xf <= start {
            first = i;
        }
    }
    let mut last = parts.len() - 1;
    if let Some(d) = duration {
        let end = start + d;
        while last > first && pos[last] >= end {
            last -= 1;
        }
    }
    let seek = parts[first][0];
    let kept = parts[first..=last].iter().map(|r| [r[0] - seek, r[1] - seek]).collect();
    (seek, kept, start - pos[first])
}

/// FFmpeg filter graph that keeps `parts` of the input (file seconds), joins
/// them with `EDIT_CROSSFADE_SECONDS` crossfades, then trims to start/length.
pub fn keep_filter(parts: &[[f64; 2]], start: f64, duration: Option<f64>) -> String {
    let n = parts.len();
    let mut g = format!("[0:a:0]asplit={n}");
    for i in 0..n {
        g += &format!("[s{i}]");
    }
    g += ";";
    for (i, r) in parts.iter().enumerate() {
        g += &format!("[s{i}]atrim=start={:.6}:end={:.6},asetpts=PTS-STARTPTS[p{i}];", r[0], r[1]);
    }
    let mut prev = "p0".to_string();
    for i in 1..n {
        g += &format!("[{prev}][p{i}]acrossfade=d={EDIT_CROSSFADE_SECONDS}:c1=qsin:c2=qsin[x{i}];");
        prev = format!("x{i}");
    }
    let mut trim = format!("atrim=start={:.6}", start.max(0.0));
    if let Some(d) = duration {
        trim += &format!(":duration={:.6}", d.max(0.0));
    }
    g += &format!("[{prev}]{trim},asetpts=PTS-STARTPTS[out]");
    g
}

impl Source for FfmpegDecoder {
    fn read(&mut self, buf: &mut Vec<f32>, max_frames: usize) -> Result<usize, String> {
        let frame_bytes = CHANNELS * 4;
        let want = max_frames * frame_bytes;
        while self.pending.len() < want {
            let n = self.stdout.read(&mut self.bytes).map_err(|e| format!("Reading decoded audio failed: {e}"))?;
            if n == 0 {
                break;
            }
            self.pending.extend_from_slice(&self.bytes[..n]);
        }
        let usable = (self.pending.len().min(want) / frame_bytes) * frame_bytes;
        buf.extend(self.pending[..usable].chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])));
        self.pending.drain(..usable);
        Ok(usable / frame_bytes)
    }

    fn finish(&mut self) -> Result<(), String> {
        let status = self.child.wait().map_err(|e| e.to_string())?;
        let err = self.stderr.take().map(|h| h.join().unwrap_or_default()).unwrap_or_default();
        if !status.success() {
            let detail = err.lines().last().unwrap_or("decoder error").trim().to_string();
            return Err(format!("Couldn't decode “{}”: {detail}", file_name(&self.path)));
        }
        Ok(())
    }
}

impl Drop for FfmpegDecoder {
    fn drop(&mut self) {
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

pub struct FfmpegSourceFactory;

impl SourceFactory for FfmpegSourceFactory {
    fn open(&self, seg: &Segment, sample_rate: u32) -> Result<Box<dyn Source>, String> {
        Ok(Box::new(FfmpegDecoder::spawn(seg, sample_rate)?))
    }
}

#[derive(Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase", tag = "kind")]
pub enum Encoding {
    Mp3 { bitrate: u32 },
    Wav { bit_depth: u32 },
}

impl Encoding {
    pub fn extension(self) -> &'static str {
        match self {
            Encoding::Mp3 { .. } => "mp3",
            Encoding::Wav { .. } => "wav",
        }
    }
    pub fn validate(self) -> Result<(), String> {
        match self {
            Encoding::Mp3 { bitrate } if [128, 160, 192, 224, 256, 320].contains(&bitrate) => Ok(()),
            Encoding::Wav { bit_depth } if bit_depth == 16 || bit_depth == 24 => Ok(()),
            _ => Err("Unsupported audio quality setting.".into()),
        }
    }
}

pub struct FfmpegEncoder {
    child: Child,
    stdin: Option<ChildStdin>,
    stderr: Option<JoinHandle<String>>,
    bytes: Vec<u8>,
}

impl FfmpegEncoder {
    pub fn spawn(out_path: &std::path::Path, encoding: Encoding, sample_rate: u32, title: &str) -> Result<Self, String> {
        let mut cmd = command(Tool::Ffmpeg)?;
        cmd.args(["-nostdin", "-hide_banner", "-loglevel", "error", "-y"]);
        cmd.args(["-f", "f32le", "-ar", &sample_rate.to_string(), "-ac", "2", "-i", "pipe:0"]);
        match encoding {
            Encoding::Mp3 { bitrate } => {
                cmd.args(["-c:a", "libmp3lame", "-b:a", &format!("{bitrate}k"), "-id3v2_version", "3", "-f", "mp3"]);
            }
            Encoding::Wav { bit_depth } => {
                let codec = if bit_depth == 24 { "pcm_s24le" } else { "pcm_s16le" };
                // RF64 kicks in automatically for files above 4 GB.
                cmd.args(["-c:a", codec, "-rf64", "auto", "-f", "wav"]);
            }
        }
        cmd.args(["-metadata", &format!("title={title}"), "-metadata", "encoded_by=BRNV Audio Looper"]);
        cmd.arg(out_path);
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start FFmpeg: {e}"))?;
        let stdin = child.stdin.take();
        let stderr = Some(spawn_stderr_reader(child.stderr.take().unwrap()));
        Ok(Self { child, stdin, stderr, bytes: Vec::with_capacity(CHUNK_FRAMES * CHANNELS * 4) })
    }

    pub fn finish(mut self) -> Result<(), String> {
        drop(self.stdin.take());
        let status = self.child.wait().map_err(|e| e.to_string())?;
        let err = self.stderr.take().map(|h| h.join().unwrap_or_default()).unwrap_or_default();
        if !status.success() {
            return Err(format!("The encoder stopped unexpectedly: {}", err.lines().last().unwrap_or("unknown error").trim()));
        }
        Ok(())
    }

    fn encoder_error(&mut self) -> String {
        let _ = self.child.wait();
        let err = self.stderr.take().map(|h| h.join().unwrap_or_default()).unwrap_or_default();
        let detail = err.lines().last().unwrap_or("").trim().to_string();
        if detail.is_empty() {
            "The encoder stopped unexpectedly. Check that the destination drive has free space.".into()
        } else {
            format!("The encoder stopped: {detail}")
        }
    }
}

impl Sink for FfmpegEncoder {
    fn write(&mut self, samples: &[f32]) -> Result<(), String> {
        self.bytes.clear();
        for s in samples {
            self.bytes.extend_from_slice(&s.to_le_bytes());
        }
        let ok = match self.stdin.as_mut() {
            Some(stdin) => stdin.write_all(&self.bytes).is_ok(),
            None => false,
        };
        if ok {
            Ok(())
        } else {
            Err(self.encoder_error())
        }
    }
}

impl Drop for FfmpegEncoder {
    fn drop(&mut self) {
        drop(self.stdin.take());
        if let Ok(None) = self.child.try_wait() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[cfg(test)]
mod prune_tests {
    use super::*;

    #[test]
    fn skips_parts_before_the_in_point_and_after_the_end() {
        let parts = [[0.0, 60.0], [70.0, 130.0], [140.0, 200.0]];
        let xf = EDIT_CROSSFADE_SECONDS;
        // Part 2 starts at edited 120 - 2*xf; play 10 s from edited 125.
        let (seek, kept, start) = prune_keep(&parts, 125.0, Some(10.0));
        assert_eq!(seek, 140.0);
        assert_eq!(kept, vec![[0.0, 60.0]]);
        assert!((start - (125.0 - (120.0 - 2.0 * xf))).abs() < 1e-9);
        // From the start, only the first two parts are needed for 65 s.
        let (seek, kept, start) = prune_keep(&parts, 0.0, Some(65.0));
        assert_eq!((seek, start), (0.0, 0.0));
        assert_eq!(kept.len(), 2);
        // Inside a crossfade both sides stay.
        let (seek, kept, _) = prune_keep(&parts, 60.0 - xf + xf / 2.0, Some(1.0));
        assert_eq!(seek, 0.0);
        assert_eq!(kept.len(), 2);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every frame has a unique value (base + position in file); honours the
    /// in-point and length like a real decoder with `-ss` / `-t`.
    struct RampSource {
        base: f32,
        step: f32,
        pos: usize,
        end: usize,
    }
    impl Source for RampSource {
        fn read(&mut self, buf: &mut Vec<f32>, max: usize) -> Result<usize, String> {
            let n = max.min(self.end - self.pos);
            for k in 0..n {
                let v = self.base + (self.pos + k) as f32 * self.step;
                buf.push(v);
                buf.push(-v);
            }
            self.pos += n;
            Ok(n)
        }
    }
    /// Path encodes "value:frames[:step]".
    struct TestFactory;
    impl SourceFactory for TestFactory {
        fn open(&self, seg: &Segment, sr: u32) -> Result<Box<dyn Source>, String> {
            let mut it = seg.path.split(':');
            let base: f32 = it.next().unwrap().parse().unwrap();
            let frames: usize = it.next().unwrap().parse().unwrap();
            let step: f32 = it.next().map(|s| s.parse().unwrap()).unwrap_or(0.0);
            let pos = (seg.start * sr as f64).round() as usize;
            let end = match seg.duration {
                Some(d) => (pos + (d * sr as f64).round() as usize).min(frames),
                None => frames,
            };
            Ok(Box::new(RampSource { base, step, pos: pos.min(frames), end }))
        }
    }
    struct VecSink(Vec<f32>);
    impl Sink for VecSink {
        fn write(&mut self, s: &[f32]) -> Result<(), String> {
            self.0.extend_from_slice(s);
            Ok(())
        }
    }

    const SR: f64 = 44_100.0;
    fn clip(path: &str, start: f64, duration: f64) -> Clip {
        Clip { path: path.into(), start, duration, ..Default::default() }
    }
    fn spec(clips: Vec<Clip>, total: f64) -> MixSpec {
        MixSpec { clips, total_duration: total, ..Default::default() }
    }
    fn run(s: &MixSpec) -> (MixOutcome, Vec<f32>) {
        let mut sink = VecSink(Vec::new());
        let r = mix(s, &TestFactory, &mut sink, &AtomicBool::new(false), &mut |_, _| {}).unwrap();
        (r, sink.0)
    }
    fn at(out: &[f32], secs: f64) -> f32 {
        out[(secs * SR) as usize * CHANNELS]
    }

    #[test]
    fn output_length_is_exact_and_gaps_are_silent() {
        // Clip 0–10 s, gap 10–15 s, clip 15–25 s, 30 s output.
        let s = spec(vec![clip("0.5:441000", 0.0, 10.0), clip("-0.5:441000", 15.0, 10.0)], 30.0);
        let (r, out) = run(&s);
        assert_eq!(r, MixOutcome::Completed { frames: 30 * 44_100 });
        assert_eq!(at(&out, 5.0), 0.5);
        assert_eq!(at(&out, 12.0), 0.0);
        assert_eq!(at(&out, 20.0), -0.5);
        assert_eq!(at(&out, 27.0), 0.0);
    }

    #[test]
    fn overlapping_clips_with_fades_make_an_equal_power_crossfade() {
        // A 0–10 fading out over 8–10; B 8–18 fading in over 8–10.
        let mut a = clip("0.5:441000", 0.0, 10.0);
        a.fade_out = 2.0;
        let mut b = clip("-0.5:441000", 8.0, 10.0);
        b.fade_in = 2.0;
        let (_, out) = run(&spec(vec![a, b], 18.0));
        assert_eq!(at(&out, 7.9), 0.5);
        assert!(at(&out, 9.0).abs() < 0.01, "midpoint of +x/−x should cancel");
        assert_eq!(at(&out, 10.5), -0.5);
    }

    #[test]
    fn a_clip_can_play_any_part_of_its_file() {
        // Ramp file; clip plays from 3 s of the file for 2 s, placed at 1 s.
        let mut c = clip("0:441000:0.000001", 1.0, 2.0);
        c.src_in = 3.0;
        let (_, out) = run(&spec(vec![c], 4.0));
        assert_eq!(at(&out, 0.5), 0.0);
        let first = out[(1.0 * SR) as usize * CHANNELS];
        assert!((first - (3.0 * SR) as f32 * 0.000001).abs() < 1e-4, "starts at the file's 3 s mark, got {first}");
        assert_eq!(at(&out, 3.5), 0.0);
    }

    /// Rendering any span on its own gives exactly that span of the full mix.
    #[test]
    fn a_range_render_matches_the_full_mix() {
        let mut a = clip("0.1:441000:0.000001", 0.0, 10.0);
        a.fade_out = 2.0;
        let mut b = clip("0.3:529200:0.000001", 8.0, 12.0);
        b.fade_in = 2.0;
        b.src_in = 1.0;
        let c = clip("0.2:300000:0.000001", 22.0, 5.0);
        let mut full = spec(vec![a.clone(), b.clone(), c.clone()], 30.0);
        full.fade_out = 4.0;
        let (_, full_out) = run(&full);
        let (from, to) = (9.0, 29.0);
        let mut part = spec(vec![a, b, c], to - from);
        part.timeline_offset = from;
        part.timeline_total = Some(30.0);
        part.fade_out = 4.0;
        let (_, part_out) = run(&part);
        let s = (from * SR) as usize * CHANNELS;
        let e = (to * SR) as usize * CHANNELS;
        assert_eq!(part_out.len(), e - s);
        let max_diff = part_out.iter().zip(&full_out[s..e]).map(|(x, y)| (x - y).abs()).fold(0.0f32, f32::max);
        assert!(max_diff < 1e-6, "range differs by {max_diff}");
    }

    #[test]
    fn clip_gain_master_gain_and_fades() {
        let mut c = clip("0.4:441000", 0.0, 10.0);
        c.gain = 0.5;
        let mut s = spec(vec![c], 10.0);
        s.master_gain = 1.5;
        s.fade_out = 3.0;
        let (_, out) = run(&s);
        assert!((at(&out, 2.0) - 0.3).abs() < 1e-6);
        assert!(out[out.len() - 1].abs() < 0.001);
    }

    #[test]
    fn soft_limiter_is_transparent_below_threshold_and_never_clips() {
        assert_eq!(soft_limit(0.5), 0.5);
        for x in [0.95f32, 1.2, 2.0, 8.0, -3.0] {
            let y = soft_limit(x);
            assert!(y.abs() <= 1.0 && y.abs() > LIMIT_THRESHOLD, "{x} -> {y}");
        }
        assert!(soft_limit(1.5) > soft_limit(1.2));
    }

    #[test]
    fn cancellation_stops_the_mix() {
        let s = spec(vec![clip("0.5:441000", 0.0, 10.0)], 600.0);
        let r = mix(&s, &TestFactory, &mut VecSink(Vec::new()), &AtomicBool::new(true), &mut |_, _| {}).unwrap();
        assert_eq!(r, MixOutcome::Cancelled);
    }

    #[test]
    fn rejects_invalid_specs() {
        // A span with no clips is valid: it is silence.
        assert!(spec(vec![], 10.0).validate().is_ok());
        assert!(spec(vec![clip("1:1", 0.0, 0.0)], 10.0).validate().is_err());
        assert!(spec(vec![clip("1:1", 0.0, 1.0)], 0.0).validate().is_err());
    }

    #[test]
    fn keep_filter_builds_a_crossfaded_chain() {
        let f = keep_filter(&[[0.0, 5.0], [10.0, 15.0], [20.0, 30.0]], 2.0, Some(4.0));
        assert!(f.starts_with("[0:a:0]asplit=3[s0][s1][s2];"));
        assert_eq!(f.matches("acrossfade").count(), 2);
    }

    /// End-to-end: real FFmpeg decode → clip mixer → real FFmpeg encode → FFprobe.
    #[test]
    fn real_ffmpeg_export_roundtrip() {
        if crate::ffmpeg::tool_path(Tool::Ffmpeg).is_none() || crate::ffmpeg::tool_path(Tool::Ffprobe).is_none() {
            eprintln!("FFmpeg sidecars not found; skipping end-to-end export test");
            return;
        }
        let dir = std::env::temp_dir().join(format!("brnv-e2e-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let make = |name: &str, freq: u32, secs: u32| {
            let p = dir.join(name);
            let ok = command(Tool::Ffmpeg)
                .unwrap()
                .args(["-y", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i"])
                .arg(format!("sine=frequency={freq}:duration={secs}:sample_rate=44100"))
                .args(["-ac", "2"])
                .arg(&p)
                .status()
                .unwrap()
                .success();
            assert!(ok);
            p.to_string_lossy().to_string()
        };
        let a = make("a.flac", 440, 20);
        let b = make("b.mp3", 660, 25);
        let mut ca = Clip { path: a.clone(), start: 0.0, duration: 20.0, fade_out: 5.0, ..Default::default() };
        ca.gain = 1.0;
        let cb = Clip { path: b.clone(), start: 15.0, duration: 25.0, fade_in: 5.0, fade_out: 5.0, ..Default::default() };
        // A cut clip (0–5 s and 10–15 s of A), after a 3 s gap.
        let cc = Clip { path: a.clone(), start: 43.0, duration: 10.0 - EDIT_CROSSFADE_SECONDS, fade_in: 1.0, keep: Some(vec![[0.0, 5.0], [10.0, 15.0]]), ..Default::default() };
        let spec = MixSpec { clips: vec![ca, cb, cc], total_duration: 60.0, fade_out: 4.0, ..Default::default() };
        for (enc, ext) in [(Encoding::Mp3 { bitrate: 192 }, "mp3"), (Encoding::Wav { bit_depth: 24 }, "wav")] {
            let out = dir.join(format!("mix.{ext}"));
            let mut encoder = FfmpegEncoder::spawn(&out, enc, 44_100, "Test").unwrap();
            let mut last = (0, 0);
            let r = mix(&spec, &FfmpegSourceFactory, &mut encoder, &AtomicBool::new(false), &mut |w, t| last = (w, t)).unwrap();
            encoder.finish().unwrap();
            assert_eq!(r, MixOutcome::Completed { frames: 60 * 44_100 });
            assert_eq!(last, (60 * 44_100, 60 * 44_100));
            let info = crate::probe::probe(out.to_str().unwrap()).unwrap();
            assert!((info.duration - 60.0).abs() < 0.1, "{ext} duration was {}", info.duration);
            let rms = |start: f64, len: f64| {
                let seg = Segment { path: out.to_string_lossy().to_string(), start, duration: Some(len), keep: None };
                let mut d = FfmpegDecoder::spawn(&seg, 44_100).unwrap();
                let mut buf = Vec::new();
                while d.read(&mut buf, 8192).unwrap() > 0 {}
                d.finish().unwrap();
                (buf.iter().map(|x| (*x as f64).powi(2)).sum::<f64>() / buf.len().max(1) as f64).sqrt()
            };
            let steady = rms(2.0, 5.0);
            let fade = rms(15.5, 4.0);
            assert!(steady > 0.01, "{ext}: silent");
            assert!(fade / steady > 0.85 && fade / steady < 1.15, "{ext}: crossfade {fade:.4} vs {steady:.4}");
            assert!(rms(40.5, 2.0) < 0.001, "{ext}: the gap should be silent");
            assert!(rms(45.0, 3.0) > 0.01, "{ext}: the cut clip should sound");
        }
        std::fs::remove_dir_all(&dir).ok();
    }
}

#[cfg(test)]
mod real_ffmpeg_tests {
    use super::*;
    use std::io::Read;
    use std::time::Instant;

    fn read_all(mut d: FfmpegDecoder) -> Vec<f32> {
        let mut out = Vec::new();
        while d.read(&mut out, 4096).unwrap() > 0 {}
        d.finish().unwrap();
        out
    }

    /// Needs BRNV_FFMPEG and a sample file: `cargo test --lib -- --ignored`.
    #[test]
    #[ignore]
    fn pruned_cut_track_sounds_the_same_and_is_faster() {
        let path = std::env::var("BRNV_SAMPLE").expect("BRNV_SAMPLE");
        let keep = vec![[0.0, 30.0], [40.0, 100.0], [110.0, 180.0]];
        let (start, dur) = (130.0, 4.0);
        // Old way: decode from the file start through the whole filter.
        let t0 = Instant::now();
        let mut cmd = command(Tool::Ffmpeg).unwrap();
        cmd.args(["-nostdin", "-loglevel", "error", "-i", &path, "-filter_complex", &keep_filter(&keep, start, Some(dur)), "-map", "[out]"]);
        cmd.args(["-vn", "-ac", "2", "-ar", "44100", "-f", "f32le", "pipe:1"]).stdout(Stdio::piped());
        let mut child = cmd.spawn().unwrap();
        let mut bytes = Vec::new();
        child.stdout.take().unwrap().read_to_end(&mut bytes).unwrap();
        child.wait().unwrap();
        let old_ms = t0.elapsed().as_millis();
        let old: Vec<f32> = bytes.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
        // New way.
        let t1 = Instant::now();
        let seg = Segment { path: path.clone(), start, duration: Some(dur), keep: Some(keep.clone()) };
        let new = read_all(FfmpegDecoder::spawn(&seg, 44100).unwrap());
        let new_ms = t1.elapsed().as_millis();
        let n = old.len().min(new.len());
        let peak = old.iter().fold(0f32, |m, x| m.max(x.abs()));
        let diff = old[..n].iter().zip(&new[..n]).map(|(a, b)| (a - b).abs()).fold(0f32, f32::max);
        println!("old {old_ms} ms, new {new_ms} ms, frames {}/{}, peak {peak}, max diff {diff}", old.len() / 2, new.len() / 2);
        assert!(peak > 0.01);
        assert!((old.len() as i64 - new.len() as i64).abs() <= 2 * 64);
        assert!(diff < 0.02, "max diff {diff}");
    }
}
