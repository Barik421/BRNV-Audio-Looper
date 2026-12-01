//! Streaming mix engine.
//!
//! Each arrangement segment is decoded on demand to 32-bit float stereo PCM,
//! overlapped with the previous segment using an equal-power crossfade and
//! streamed into a sink (the FFmpeg encoder, or a preview WAV). Memory use is
//! bounded by the crossfade length (max 30 s), regardless of mix duration, so a
//! multi-hour export runs in constant memory and reports real progress.

use crate::ffmpeg::{command, Tool};
use serde::Deserialize;
use std::collections::VecDeque;
use std::f64::consts::FRAC_PI_2;
use std::io::{Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const CHANNELS: usize = 2;
const CHUNK_FRAMES: usize = 8192;
pub const MAX_CROSSFADE_SECONDS: f64 = 30.0;

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub path: String,
    /// In-point inside the source file, seconds.
    #[serde(default)]
    pub start: f64,
    /// Optional length to use from the in-point, seconds. `None` = until the end.
    #[serde(default)]
    pub duration: Option<f64>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MixSpec {
    pub segments: Vec<Segment>,
    pub crossfade: f64,
    pub total_duration: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    pub sample_rate: u32,
}

impl MixSpec {
    pub fn validate(&self) -> Result<(), String> {
        if self.segments.is_empty() {
            return Err("Add at least one track before exporting.".into());
        }
        if !(0.0..=MAX_CROSSFADE_SECONDS).contains(&self.crossfade) {
            return Err("Crossfade must be between 0 and 30 seconds.".into());
        }
        if !(self.total_duration > 0.0 && self.total_duration <= 24.0 * 3600.0) {
            return Err("Mix duration must be between 1 second and 24 hours.".into());
        }
        if self.fade_in < 0.0 || self.fade_out < 0.0 || self.fade_in + self.fade_out > self.total_duration {
            return Err("Fade lengths are longer than the mix itself.".into());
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

/// Applies the master fades, clamps, counts frames and stops at the target length.
struct Output<'a> {
    sink: &'a mut dyn Sink,
    written: u64,
    total: u64,
    fade_in: u64,
    fade_out: u64,
    scratch: Vec<f32>,
    on_progress: &'a mut dyn FnMut(u64, u64),
    last_report: Instant,
}

impl Output<'_> {
    fn done(&self) -> bool {
        self.written >= self.total
    }

    /// Returns true once the target length has been reached.
    fn emit(&mut self, data: &[f32]) -> Result<bool, String> {
        let remaining = (self.total - self.written) as usize;
        let frames = (data.len() / CHANNELS).min(remaining);
        if frames == 0 {
            return Ok(self.done());
        }
        self.scratch.clear();
        self.scratch.extend_from_slice(&data[..frames * CHANNELS]);
        if self.fade_in > 0 || self.fade_out > 0 {
            for f in 0..frames {
                let i = self.written + f as u64;
                let mut g = 1.0f64;
                if i < self.fade_in {
                    g *= ((i as f64 + 0.5) / self.fade_in as f64 * FRAC_PI_2).sin();
                }
                let from_end = self.total - i; // >= 1
                if from_end <= self.fade_out {
                    g *= ((from_end as f64 - 0.5) / self.fade_out as f64 * FRAC_PI_2).sin();
                }
                if g < 1.0 {
                    for c in 0..CHANNELS {
                        self.scratch[f * CHANNELS + c] *= g as f32;
                    }
                }
            }
        }
        for s in self.scratch.iter_mut() {
            *s = s.clamp(-1.0, 1.0);
        }
        self.sink.write(&self.scratch)?;
        self.written += frames as u64;
        if self.last_report.elapsed() >= Duration::from_millis(100) || self.done() {
            self.last_report = Instant::now();
            (self.on_progress)(self.written, self.total);
        }
        Ok(self.done())
    }
}

/// Equal-power crossfade of `tail` (outgoing) with `head` (incoming).
/// `head` may be shorter than `tail` when the incoming segment is very short.
pub fn crossfade_into(tail: &[f32], head: &[f32], out: &mut Vec<f32>) {
    let frames = tail.len() / CHANNELS;
    out.clear();
    out.reserve(tail.len());
    for k in 0..frames {
        let t = (k as f64 + 0.5) / frames as f64;
        let g_out = (t * FRAC_PI_2).cos() as f32;
        let g_in = (t * FRAC_PI_2).sin() as f32;
        for c in 0..CHANNELS {
            let a = tail[k * CHANNELS + c];
            let b = head.get(k * CHANNELS + c).copied().unwrap_or(0.0);
            out.push(a * g_out + b * g_in);
        }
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
    let xf_frames = (spec.crossfade * sr).round() as usize;
    let mut out = Output {
        sink,
        written: 0,
        total: (spec.total_duration * sr).round() as u64,
        fade_in: (spec.fade_in * sr).round() as u64,
        fade_out: (spec.fade_out * sr).round() as u64,
        scratch: Vec::with_capacity(CHUNK_FRAMES * CHANNELS),
        on_progress,
        last_report: Instant::now(),
    };

    let mut tail: Vec<f32> = Vec::new();
    let mut chunk: Vec<f32> = Vec::with_capacity(CHUNK_FRAMES * CHANNELS);
    let mut mixed: Vec<f32> = Vec::new();
    let mut ring: VecDeque<f32> = VecDeque::with_capacity((xf_frames + CHUNK_FRAMES) * CHANNELS);
    let n = spec.segments.len();
    let mut index = 0usize;

    while !out.done() {
        if cancel.load(Ordering::Relaxed) {
            return Ok(MixOutcome::Cancelled);
        }
        // The arrangement normally covers the full length; if probed durations
        // were slightly optimistic we keep cycling the same order.
        let seg = &spec.segments[index % n];
        index += 1;
        let mut src = factory.open(seg, spec.sample_rate)?;
        let mut decoded_frames = 0usize;

        // 1) Overlap the previous tail with the head of this segment.
        if !tail.is_empty() {
            let want = tail.len() / CHANNELS;
            let mut head: Vec<f32> = Vec::with_capacity(tail.len());
            while head.len() / CHANNELS < want {
                chunk.clear();
                let got = src.read(&mut chunk, (want - head.len() / CHANNELS).min(CHUNK_FRAMES))?;
                if got == 0 {
                    break;
                }
                head.extend_from_slice(&chunk);
            }
            decoded_frames += head.len() / CHANNELS;
            crossfade_into(&tail, &head, &mut mixed);
            tail.clear();
            if out.emit(&mixed)? {
                break;
            }
        }

        // 2) Stream the body, holding back the last `xf_frames` as the next tail.
        ring.clear();
        loop {
            if cancel.load(Ordering::Relaxed) {
                return Ok(MixOutcome::Cancelled);
            }
            chunk.clear();
            let got = src.read(&mut chunk, CHUNK_FRAMES)?;
            if got == 0 {
                break;
            }
            decoded_frames += got;
            ring.extend(chunk.iter().copied());
            let keep = xf_frames * CHANNELS;
            if ring.len() > keep {
                let excess = ring.len() - keep;
                mixed.clear();
                mixed.extend(ring.drain(..excess));
                if out.emit(&mixed)? {
                    return Ok(MixOutcome::Completed { frames: out.written });
                }
            }
        }
        src.finish()?;
        if decoded_frames == 0 {
            return Err(format!("“{}” produced no audio.", file_name(&seg.path)));
        }
        tail.extend(ring.drain(..));
        // If the mix ends inside this tail there is no next segment to fade
        // into: play the tail out as-is (matches the arrangement timeline).
        if out.written + (tail.len() / CHANNELS) as u64 >= out.total {
            out.emit(&tail)?;
            break;
        }
    }
    (out.on_progress)(out.written, out.total);
    Ok(MixOutcome::Completed { frames: out.written })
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
        if seg.start > 0.0 {
            cmd.args(["-ss", &format!("{:.6}", seg.start)]);
        }
        cmd.arg("-i").arg(&seg.path);
        if let Some(d) = seg.duration {
            cmd.args(["-t", &format!("{:.6}", d.max(0.0))]);
        }
        cmd.args(["-map", "0:a:0", "-vn", "-ac", "2", "-ar", &sample_rate.to_string(), "-f", "f32le", "pipe:1"]);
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
mod tests {
    use super::*;

    /// Constant-value source, `frames` long.
    struct ConstSource {
        value: f32,
        left: usize,
    }
    impl Source for ConstSource {
        fn read(&mut self, buf: &mut Vec<f32>, max: usize) -> Result<usize, String> {
            let n = max.min(self.left);
            self.left -= n;
            buf.extend(std::iter::repeat(self.value).take(n * CHANNELS));
            Ok(n)
        }
    }
    /// Segment path encodes "value:frames".
    struct ConstFactory;
    impl SourceFactory for ConstFactory {
        fn open(&self, seg: &Segment, _sr: u32) -> Result<Box<dyn Source>, String> {
            let mut it = seg.path.split(':');
            let value: f32 = it.next().unwrap().parse().unwrap();
            let frames: usize = it.next().unwrap().parse().unwrap();
            Ok(Box::new(ConstSource { value, left: frames }))
        }
    }
    struct VecSink(Vec<f32>);
    impl Sink for VecSink {
        fn write(&mut self, s: &[f32]) -> Result<(), String> {
            self.0.extend_from_slice(s);
            Ok(())
        }
    }

    fn spec(segs: &[&str], crossfade: f64, total: f64) -> MixSpec {
        MixSpec {
            segments: segs.iter().map(|p| Segment { path: p.to_string(), start: 0.0, duration: None }).collect(),
            crossfade,
            total_duration: total,
            fade_in: 0.0,
            fade_out: 0.0,
            sample_rate: 44_100,
        }
    }

    fn run(s: &MixSpec) -> (MixOutcome, Vec<f32>) {
        let mut sink = VecSink(Vec::new());
        let cancel = AtomicBool::new(false);
        let r = mix(s, &ConstFactory, &mut sink, &cancel, &mut |_, _| {}).unwrap();
        (r, sink.0)
    }

    #[test]
    fn output_length_matches_target_exactly() {
        // 2 tracks of 10 s, 2 s crossfade, 60 s target.
        let s = spec(&["0.5:441000", "0.25:441000"], 2.0, 60.0);
        let (r, out) = run(&s);
        assert_eq!(r, MixOutcome::Completed { frames: 60 * 44_100 });
        assert_eq!(out.len(), 60 * 44_100 * CHANNELS);
    }

    #[test]
    fn crossfade_overlaps_by_requested_length() {
        // 10 s + 10 s with 2 s overlap = 18 s of material. Ask for exactly that.
        let s = spec(&["1.0:441000", "-1.0:441000"], 2.0, 18.0);
        let (_, out) = run(&s);
        let frame = |i: usize| out[i * CHANNELS];
        // Pure A until 8 s, pure B after 10 s, transition in between.
        assert_eq!(frame(8 * 44_100 - 1), 1.0);
        assert_eq!(frame(10 * 44_100 + 10), -1.0);
        let mid = frame(9 * 44_100);
        assert!(mid.abs() < 0.01, "equal-power midpoint of +1/-1 should be ~0, got {mid}");
    }

    #[test]
    fn equal_power_keeps_energy_for_uncorrelated_levels() {
        let tail = vec![1.0f32; 2000 * CHANNELS];
        let head = vec![1.0f32; 2000 * CHANNELS];
        let mut out = Vec::new();
        crossfade_into(&tail, &head, &mut out);
        // Correlated signals peak at sqrt(2) in the middle and stay >= 1.
        assert!(out.iter().all(|v| *v >= 0.99 && *v <= 1.4143));
    }

    #[test]
    fn zero_crossfade_is_a_straight_concatenation() {
        let s = spec(&["1.0:44100", "0.5:44100"], 0.0, 2.0);
        let (_, out) = run(&s);
        assert_eq!(out[(44_100 - 1) * CHANNELS], 1.0);
        assert_eq!(out[44_100 * CHANNELS], 0.5);
    }

    #[test]
    fn wraps_last_to_first_with_crossfade() {
        // Sequential loop: A B A ... the B->A transition must also be crossfaded.
        let s = spec(&["1.0:441000", "-1.0:441000"], 2.0, 26.0);
        let (_, out) = run(&s);
        // Second transition (B -> A) centres at 17 s.
        let mid = out[17 * 44_100 * CHANNELS];
        assert!(mid.abs() < 0.01);
        assert_eq!(out[22 * 44_100 * CHANNELS], 1.0);
    }

    #[test]
    fn mix_ending_in_last_tail_does_not_fade_into_next_track() {
        // 10 s + 10 s, 2 s overlap = 18 s. The final 2 s are B's tail only.
        let s = spec(&["1.0:441000", "-1.0:441000"], 2.0, 18.0);
        let (_, out) = run(&s);
        assert_eq!(out.len(), 18 * 44_100 * CHANNELS);
        assert_eq!(out[out.len() - 1], -1.0);
    }

    #[test]
    fn fade_out_reaches_silence() {
        let mut s = spec(&["1.0:441000"], 0.0, 10.0);
        s.fade_out = 3.0;
        let (_, out) = run(&s);
        assert!(out[out.len() - 1].abs() < 0.001);
        assert_eq!(out[6 * 44_100 * CHANNELS], 1.0);
    }

    #[test]
    fn cancellation_stops_the_mix() {
        let s = spec(&["1.0:441000"], 0.0, 600.0);
        let mut sink = VecSink(Vec::new());
        let cancel = AtomicBool::new(false);
        let mut calls = 0;
        let r = mix(&s, &ConstFactory, &mut sink, &cancel, &mut |_, _| {
            calls += 1;
        })
        .unwrap();
        assert_eq!(r, MixOutcome::Completed { frames: 600 * 44_100 });
        cancel.store(true, Ordering::Relaxed);
        let r = mix(&s, &ConstFactory, &mut VecSink(Vec::new()), &cancel, &mut |_, _| {}).unwrap();
        assert_eq!(r, MixOutcome::Cancelled);
    }

    /// End-to-end: real FFmpeg decode → mixer → real FFmpeg encode → FFprobe.
    /// Skipped automatically when the sidecars are not installed.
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
        let spec = MixSpec {
            segments: vec![
                Segment { path: a.clone(), start: 0.0, duration: None },
                Segment { path: b.clone(), start: 0.0, duration: None },
                Segment { path: a.clone(), start: 0.0, duration: None },
                Segment { path: b.clone(), start: 0.0, duration: None },
            ],
            crossfade: 5.0,
            total_duration: 60.0,
            fade_in: 0.0,
            fade_out: 4.0,
            sample_rate: 44_100,
        };
        for (enc, ext) in [(Encoding::Mp3 { bitrate: 192 }, "mp3"), (Encoding::Wav { bit_depth: 24 }, "wav")] {
            let out = dir.join(format!("mix.{ext}"));
            let mut encoder = FfmpegEncoder::spawn(&out, enc, 44_100, "Test").unwrap();
            let cancel = AtomicBool::new(false);
            let mut last = (0, 0);
            let r = mix(&spec, &FfmpegSourceFactory, &mut encoder, &cancel, &mut |w, t| last = (w, t)).unwrap();
            encoder.finish().unwrap();
            assert_eq!(r, MixOutcome::Completed { frames: 60 * 44_100 });
            assert_eq!(last, (60 * 44_100, 60 * 44_100), "progress must reach 100%");
            let info = crate::probe::probe(out.to_str().unwrap()).unwrap();
            assert!((info.duration - 60.0).abs() < 0.1, "{ext} duration was {}", info.duration);
            // No dip at transitions: the crossfade region (15–20 s) must be as loud
            // as a steady region (2–7 s). Equal-power keeps uncorrelated sines level.
            let rms = |start: f64| {
                let seg = Segment { path: out.to_string_lossy().to_string(), start, duration: Some(5.0) };
                let mut d = FfmpegDecoder::spawn(&seg, 44_100).unwrap();
                let mut buf = Vec::new();
                while d.read(&mut buf, 8192).unwrap() > 0 {}
                d.finish().unwrap();
                (buf.iter().map(|x| (*x as f64).powi(2)).sum::<f64>() / buf.len() as f64).sqrt()
            };
            let steady = rms(2.0);
            let fade = rms(15.0);
            assert!(steady > 0.01, "{ext}: output is silent");
            assert!(fade / steady > 0.9 && fade / steady < 1.1, "{ext}: crossfade level {fade:.4} vs steady {steady:.4}");
            // The final fade-out must end in near silence.
            assert!(rms(59.0) < steady * 0.3, "{ext}: fade-out missing");
        }
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_invalid_specs() {
        assert!(spec(&[], 0.0, 10.0).validate().is_err());
        assert!(spec(&["1:1"], 31.0, 10.0).validate().is_err());
        assert!(spec(&["1:1"], 1.0, 0.0).validate().is_err());
    }
}
