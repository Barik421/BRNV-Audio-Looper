//! Streaming mix engine.
//!
//! A mix is made of layers: the main track sequence and optional background
//! layers. Each layer is a sequence of segments, decoded on demand to 32-bit
//! float stereo PCM and overlapped with an equal-power crossfade. Layers are
//! pulled in lockstep, summed, and the master stage applies gain, fades and a
//! soft safety limiter before the result goes to a sink (FFmpeg encoder,
//! preview WAV or the in-app player). Memory is bounded by the crossfade length
//! (max 30 s), whatever the mix duration, and progress is real.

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
/// Crossfade used at cut points inside an edited track (keeps cuts click-free).
pub const EDIT_CROSSFADE_SECONDS: f64 = 0.03;
/// Soft limiter threshold, ≈ −1 dBFS.
const LIMIT_THRESHOLD: f32 = 0.891;

fn one() -> f32 {
    1.0
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub path: String,
    /// In-point on the (edited) track timeline, seconds.
    #[serde(default)]
    pub start: f64,
    /// Optional length to use from the in-point, seconds. `None` = until the end.
    #[serde(default)]
    pub duration: Option<f64>,
    /// Linear gain for this track (volume and loudness matching).
    #[serde(default = "one")]
    pub gain: f32,
    /// Parts of the source file to keep, in file seconds, after trimming/cutting.
    /// Joined with a short crossfade. `None` = the whole file.
    #[serde(default)]
    pub keep: Option<Vec<[f64; 2]>>,
    /// Overlap with the previous segment, seconds. `None` = the layer's crossfade.
    #[serde(default)]
    pub crossfade_in: Option<f64>,
    /// A gap of silence (seconds) instead of a file.
    #[serde(default)]
    pub silence: Option<f64>,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Layer {
    pub segments: Vec<Segment>,
    pub crossfade: f64,
    /// Seconds of this layer to discard before output starts (range rendering
    /// that begins inside a crossfade).
    #[serde(default)]
    pub skip: f64,
    #[serde(default = "one")]
    pub gain: f32,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MixSpec {
    /// Layer 0 is the main sequence; others play underneath it.
    pub layers: Vec<Layer>,
    pub total_duration: f64,
    #[serde(default)]
    pub fade_in: f64,
    #[serde(default)]
    pub fade_out: f64,
    pub sample_rate: u32,
    /// Where this output starts on the full mix timeline, seconds. Master
    /// fades are placed relative to the full mix, not to this range.
    #[serde(default)]
    pub timeline_offset: f64,
    /// Length of the full mix, seconds. `None` = this output is the full mix.
    #[serde(default)]
    pub timeline_total: Option<f64>,
    /// Linear master gain.
    #[serde(default = "one")]
    pub master_gain: f32,
}

impl Default for Segment {
    fn default() -> Self {
        Self { path: String::new(), start: 0.0, duration: None, gain: 1.0, keep: None, crossfade_in: None, silence: None }
    }
}
impl Default for Layer {
    fn default() -> Self {
        Self { segments: Vec::new(), crossfade: 0.0, skip: 0.0, gain: 1.0 }
    }
}
impl Default for MixSpec {
    fn default() -> Self {
        Self { layers: Vec::new(), total_duration: 0.0, fade_in: 0.0, fade_out: 0.0, sample_rate: 44_100, timeline_offset: 0.0, timeline_total: None, master_gain: 1.0 }
    }
}

impl MixSpec {
    fn timeline_len(&self) -> f64 {
        self.timeline_total.unwrap_or(self.timeline_offset + self.total_duration)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.layers.is_empty() || self.layers[0].segments.is_empty() {
            return Err("Add at least one track before exporting.".into());
        }
        for l in &self.layers {
            if l.segments.is_empty() {
                return Err("A layer has no audio.".into());
            }
            if !(0.0..=MAX_CROSSFADE_SECONDS).contains(&l.crossfade) {
                return Err("Crossfade must be between 0 and 30 seconds.".into());
            }
            if !(0.0..=120.0).contains(&l.skip) {
                return Err("The selected range is outside the mix.".into());
            }
            if l.segments.iter().any(|s| s.crossfade_in.is_some_and(|x| !(0.0..=MAX_CROSSFADE_SECONDS).contains(&x))) {
                return Err("Crossfade must be between 0 and 30 seconds.".into());
            }
            if l.segments.iter().any(|s| s.silence.is_some_and(|d| !(0.0..=3600.0).contains(&d))) {
                return Err("Silence must be between 0 and 60 minutes.".into());
            }
            if !(0.0..=8.0).contains(&l.gain) || l.segments.iter().any(|s| !(0.0..=16.0).contains(&s.gain)) {
                return Err("Volume is out of range.".into());
            }
        }
        if !(0.0..=8.0).contains(&self.master_gain) {
            return Err("Master volume is out of range.".into());
        }
        if !(self.total_duration > 0.0 && self.total_duration <= 24.0 * 3600.0) {
            return Err("Mix duration must be between 1 second and 24 hours.".into());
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

/// A stretch of digital silence (a gap the user put on the timeline).
struct SilenceSource {
    left: usize,
}
impl Source for SilenceSource {
    fn read(&mut self, buf: &mut Vec<f32>, max: usize) -> Result<usize, String> {
        let n = max.min(self.left);
        self.left -= n;
        buf.resize(buf.len() + n * CHANNELS, 0.0);
        Ok(n)
    }
}

/// One layer as a pull-based stream of crossfaded segments.
struct SequenceStream<'f> {
    segs: Vec<Segment>,
    /// Hold-back (frames) of the current segment = the next transition's overlap.
    xf: usize,
    default_xf: f64,
    factory: &'f dyn SourceFactory,
    sample_rate: u32,
    index: usize,
    /// Frames this layer must produce in total (skip + output length).
    limit: u64,
    /// Frames pushed into `ready` so far.
    pushed: u64,
    src: Option<Box<dyn Source>>,
    gain: f32,
    path: String,
    decoded: usize,
    ring: VecDeque<f32>,
    tail: Vec<f32>,
    ready: VecDeque<f32>,
    ended: bool,
    chunk: Vec<f32>,
    mixed: Vec<f32>,
}

impl<'f> SequenceStream<'f> {
    fn new(layer: &Layer, factory: &'f dyn SourceFactory, sample_rate: u32, limit: u64) -> Self {
        let xf = (layer.crossfade * sample_rate as f64).round() as usize;
        let default_xf = layer.crossfade;
        Self {
            segs: layer.segments.clone(),
            xf,
            default_xf,
            factory,
            sample_rate,
            index: 0,
            limit,
            pushed: 0,
            src: None,
            gain: 1.0,
            path: String::new(),
            decoded: 0,
            ring: VecDeque::with_capacity((xf + CHUNK_FRAMES) * CHANNELS),
            tail: Vec::new(),
            ready: VecDeque::new(),
            ended: false,
            chunk: Vec::with_capacity(CHUNK_FRAMES * CHANNELS),
            mixed: Vec::new(),
        }
    }

    fn push(&mut self, data: &[f32]) {
        self.ready.extend(data.iter().copied());
        self.pushed += (data.len() / CHANNELS) as u64;
    }

    fn read_src(&mut self, max: usize) -> Result<usize, String> {
        self.chunk.clear();
        let got = self.src.as_mut().unwrap().read(&mut self.chunk, max)?;
        if self.gain != 1.0 {
            for s in self.chunk.iter_mut() {
                *s *= self.gain;
            }
        }
        Ok(got)
    }

    /// Advances the state machine by one step.
    fn step(&mut self) -> Result<(), String> {
        if self.pushed >= self.limit {
            // Enough audio for the requested output: stop decoding.
            self.src = None;
            self.ended = true;
            return Ok(());
        }
        if self.src.is_none() {
            // The arrangement normally covers the full length; if probed
            // durations were slightly optimistic we keep cycling the order.
            let seg = self.segs[self.index % self.segs.len()].clone();
            self.index += 1;
            // This segment holds back as much as the NEXT transition overlaps.
            let next = &self.segs[self.index % self.segs.len()];
            let next_xf = next.crossfade_in.unwrap_or(self.default_xf).clamp(0.0, MAX_CROSSFADE_SECONDS);
            self.xf = (next_xf * self.sample_rate as f64).round() as usize;
            self.src = Some(match seg.silence {
                Some(d) => Box::new(SilenceSource { left: (d.max(0.0) * self.sample_rate as f64).round() as usize }),
                None => self.factory.open(&seg, self.sample_rate)?,
            });
            self.gain = seg.gain;
            self.path = seg.path.clone();
            self.decoded = 0;
            if !self.tail.is_empty() {
                let want = self.tail.len() / CHANNELS;
                let mut head: Vec<f32> = Vec::with_capacity(self.tail.len());
                while head.len() / CHANNELS < want {
                    let got = self.read_src((want - head.len() / CHANNELS).min(CHUNK_FRAMES))?;
                    if got == 0 {
                        break;
                    }
                    head.extend_from_slice(&self.chunk);
                }
                self.decoded += head.len() / CHANNELS;
                let tail = std::mem::take(&mut self.tail);
                let mut mixed = std::mem::take(&mut self.mixed);
                crossfade_into(&tail, &head, &mut mixed);
                self.push(&mixed);
                self.mixed = mixed;
            }
            self.ring.clear();
            return Ok(());
        }
        let got = self.read_src(CHUNK_FRAMES)?;
        if got > 0 {
            self.decoded += got;
            let chunk = std::mem::take(&mut self.chunk);
            self.ring.extend(chunk.iter().copied());
            self.chunk = chunk;
            let keep = self.xf * CHANNELS;
            if self.ring.len() > keep {
                let excess = self.ring.len() - keep;
                let drained: Vec<f32> = self.ring.drain(..excess).collect();
                self.push(&drained);
            }
            return Ok(());
        }
        // End of this segment.
        let mut src = self.src.take().unwrap();
        src.finish()?;
        if self.decoded == 0 {
            return Err(format!("“{}” produced no audio.", file_name(&self.path)));
        }
        self.tail = self.ring.drain(..).collect();
        // If the output ends inside this tail there is no next segment to fade
        // into: play the tail out as-is (matches the arrangement timeline).
        if self.pushed + (self.tail.len() / CHANNELS) as u64 >= self.limit {
            let tail = std::mem::take(&mut self.tail);
            self.push(&tail);
            self.ended = true;
        }
        Ok(())
    }

    /// Pulls up to `frames` frames into `out`. Fewer only at the very end.
    fn pull(&mut self, out: &mut Vec<f32>, frames: usize) -> Result<usize, String> {
        while self.ready.len() / CHANNELS < frames && !self.ended {
            self.step()?;
        }
        let n = frames.min(self.ready.len() / CHANNELS);
        out.extend(self.ready.drain(..n * CHANNELS));
        Ok(n)
    }

    fn discard(&mut self, mut frames: usize, scratch: &mut Vec<f32>) -> Result<(), String> {
        while frames > 0 {
            scratch.clear();
            let got = self.pull(scratch, frames.min(CHUNK_FRAMES))?;
            if got == 0 {
                break;
            }
            frames -= got;
        }
        Ok(())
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
    let total = (spec.total_duration * sr).round() as u64;
    let offset = (spec.timeline_offset * sr).round() as u64;
    let timeline_total = (spec.timeline_len() * sr).round() as u64;
    let fade_in = (spec.fade_in * sr).round() as u64;
    let fade_out = (spec.fade_out * sr).round() as u64;

    let mut streams: Vec<(SequenceStream, f32)> = Vec::with_capacity(spec.layers.len());
    let mut scratch: Vec<f32> = Vec::with_capacity(CHUNK_FRAMES * CHANNELS);
    for l in &spec.layers {
        let skip = (l.skip * sr).round() as u64;
        let mut s = SequenceStream::new(l, factory, spec.sample_rate, skip + total);
        s.discard(skip as usize, &mut scratch)?;
        streams.push((s, l.gain));
    }

    let mut acc: Vec<f32> = Vec::with_capacity(CHUNK_FRAMES * CHANNELS);
    let mut written: u64 = 0;
    let mut last_report = Instant::now();
    while written < total {
        if cancel.load(Ordering::Relaxed) {
            return Ok(MixOutcome::Cancelled);
        }
        let n = ((total - written) as usize).min(CHUNK_FRAMES);
        acc.clear();
        acc.resize(n * CHANNELS, 0.0);
        for (s, g) in streams.iter_mut() {
            scratch.clear();
            let got = s.pull(&mut scratch, n)?;
            for (a, b) in acc.iter_mut().zip(&scratch[..got * CHANNELS]) {
                *a += b * *g;
            }
        }
        // Master: gain, fades on the full timeline, safety limiter.
        for f in 0..n {
            let i = offset + written + f as u64;
            let mut g = spec.master_gain as f64;
            if i < fade_in {
                g *= ((i as f64 + 0.5) / fade_in as f64 * FRAC_PI_2).sin();
            }
            let from_end = timeline_total.saturating_sub(i).max(1);
            if from_end <= fade_out {
                g *= ((from_end as f64 - 0.5) / fade_out as f64 * FRAC_PI_2).sin();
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
    on_progress(written, total);
    Ok(MixOutcome::Completed { frames: written })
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
            cmd.arg("-i").arg(&seg.path);
            cmd.args(["-filter_complex", &keep_filter(&keep, seg.start, seg.duration), "-map", "[out]"]);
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
            layers: vec![Layer { segments: segs.iter().map(|p| Segment { path: p.to_string(), ..Default::default() }).collect(), crossfade, ..Default::default() }],
            total_duration: total,
            fade_in: 0.0,
            fade_out: 0.0,
            sample_rate: 44_100,
            ..Default::default()
        }
    }

    fn run(s: &MixSpec) -> (MixOutcome, Vec<f32>) {
        let mut sink = VecSink(Vec::new());
        let cancel = AtomicBool::new(false);
        let r = mix(s, &ConstFactory, &mut sink, &cancel, &mut |_, _| {}).unwrap();
        (r, sink.0)
    }

    /// Every frame has a unique value (base + position in file), and the
    /// segment in-point is honoured, like a real decoder with `-ss`.
    struct RampSource {
        base: f32,
        pos: usize,
        end: usize,
    }
    impl Source for RampSource {
        fn read(&mut self, buf: &mut Vec<f32>, max: usize) -> Result<usize, String> {
            let n = max.min(self.end - self.pos);
            for k in 0..n {
                let v = self.base + (self.pos + k) as f32 * 1e-6;
                buf.push(v);
                buf.push(-v);
            }
            self.pos += n;
            Ok(n)
        }
    }
    struct RampFactory;
    impl SourceFactory for RampFactory {
        fn open(&self, seg: &Segment, sr: u32) -> Result<Box<dyn Source>, String> {
            let mut it = seg.path.split(':');
            let base: f32 = it.next().unwrap().parse().unwrap();
            let frames: usize = it.next().unwrap().parse().unwrap();
            let pos = (seg.start * sr as f64).round() as usize;
            let end = match seg.duration {
                Some(d) => (pos + (d * sr as f64).round() as usize).min(frames),
                None => frames,
            };
            Ok(Box::new(RampSource { base, pos, end }))
        }
    }

    /// A range rendered on its own (as the player and range export do) must be
    /// sample-identical to the same span of the full mix, including when it
    /// starts inside a crossfade and ends inside the master fade-out.
    #[test]
    fn range_render_matches_full_mix_slice() {
        let sr = 44_100.0;
        // A 10 s, B 12 s, C 9 s; 2 s crossfades. Timeline: A 0–10, B 8–20, C 18–27, A 25–35 …
        let paths = ["0.1:441000", "0.3:529200", "0.5:396900", "0.1:441000"];
        let mut full = spec(&paths, 2.0, 30.0);
        full.fade_out = 4.0;
        let (_, full_out) = run_with(&full, &RampFactory);

        // Range 9.0–29.0 s starts inside the A→B crossfade (8–10 s).
        // As the UI does: begin at A, rewound so the full 2 s tail is rendered, then skip.
        let (from, to) = (9.0, 29.0);
        let a_start = 10.0 - 2.0; // remaining in A must be >= crossfade
        let skip = from - a_start; // 1 s
        let range = MixSpec {
            layers: vec![Layer {
                segments: vec![
                    Segment { path: paths[0].into(), start: a_start, ..Default::default() },
                    Segment { path: paths[1].into(), ..Default::default() },
                    Segment { path: paths[2].into(), ..Default::default() },
                    Segment { path: paths[3].into(), ..Default::default() },
                ],
                crossfade: 2.0,
                skip,
                ..Default::default()
            }],
            total_duration: to - from,
            fade_out: 4.0,
            sample_rate: 44_100,
            timeline_offset: from,
            timeline_total: Some(30.0),
            ..Default::default()
        };
        let (_, range_out) = run_with(&range, &RampFactory);
        let s = (from * sr) as usize * CHANNELS;
        let e = (to * sr) as usize * CHANNELS;
        assert_eq!(range_out.len(), e - s);
        let max_diff = range_out.iter().zip(&full_out[s..e]).map(|(a, b)| (a - b).abs()).fold(0.0f32, f32::max);
        assert!(max_diff < 1e-6, "range differs from full mix by {max_diff}");
    }

    fn run_with(s: &MixSpec, f: &dyn SourceFactory) -> (MixOutcome, Vec<f32>) {
        let mut sink = VecSink(Vec::new());
        let cancel = AtomicBool::new(false);
        let r = mix(s, f, &mut sink, &cancel, &mut |_, _| {}).unwrap();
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
        let s = spec(&["0.5:441000", "-0.5:441000"], 2.0, 18.0);
        let (_, out) = run(&s);
        let frame = |i: usize| out[i * CHANNELS];
        // Pure A until 8 s, pure B after 10 s, transition in between.
        assert_eq!(frame(8 * 44_100 - 1), 0.5);
        assert_eq!(frame(10 * 44_100 + 10), -0.5);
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
        let s = spec(&["0.5:44100", "0.25:44100"], 0.0, 2.0);
        let (_, out) = run(&s);
        assert_eq!(out[(44_100 - 1) * CHANNELS], 0.5);
        assert_eq!(out[44_100 * CHANNELS], 0.25);
    }

    #[test]
    fn wraps_last_to_first_with_crossfade() {
        // Sequential loop: A B A ... the B->A transition must also be crossfaded.
        let s = spec(&["0.5:441000", "-0.5:441000"], 2.0, 26.0);
        let (_, out) = run(&s);
        // Second transition (B -> A) centres at 17 s.
        let mid = out[17 * 44_100 * CHANNELS];
        assert!(mid.abs() < 0.01);
        assert_eq!(out[22 * 44_100 * CHANNELS], 0.5);
    }

    #[test]
    fn mix_ending_in_last_tail_does_not_fade_into_next_track() {
        // 10 s + 10 s, 2 s overlap = 18 s. The final 2 s are B's tail only.
        let s = spec(&["0.5:441000", "-0.5:441000"], 2.0, 18.0);
        let (_, out) = run(&s);
        assert_eq!(out.len(), 18 * 44_100 * CHANNELS);
        assert_eq!(out[out.len() - 1], -0.5);
    }

    #[test]
    fn fade_out_reaches_silence() {
        let mut s = spec(&["0.5:441000"], 0.0, 10.0);
        s.fade_out = 3.0;
        let (_, out) = run(&s);
        assert!(out[out.len() - 1].abs() < 0.001);
        assert_eq!(out[6 * 44_100 * CHANNELS], 0.5);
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
            layers: vec![Layer {
                segments: vec![
                    Segment { path: a.clone(), ..Default::default() },
                    Segment { path: b.clone(), ..Default::default() },
                    Segment { path: a.clone(), ..Default::default() },
                    Segment { path: b.clone(), ..Default::default() },
                ],
                crossfade: 5.0,
                ..Default::default()
            }],
            total_duration: 60.0,
            fade_in: 0.0,
            fade_out: 4.0,
            sample_rate: 44_100,
            ..Default::default()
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
                let seg = Segment { path: out.to_string_lossy().to_string(), start, duration: Some(5.0), ..Default::default() };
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

        // Cutting: keep 0–5 s and 10–15 s of the 20 s file → 10 s minus the join crossfade.
        let cut = Segment { path: a.clone(), keep: Some(vec![[0.0, 5.0], [10.0, 15.0]]), ..Default::default() };
        let mut d = FfmpegDecoder::spawn(&cut, 44_100).unwrap();
        let mut buf = Vec::new();
        while d.read(&mut buf, 8192).unwrap() > 0 {}
        d.finish().unwrap();
        let secs = buf.len() as f64 / CHANNELS as f64 / 44_100.0;
        assert!((secs - (10.0 - EDIT_CROSSFADE_SECONDS)).abs() < 0.01, "cut track is {secs} s");

        // Background layer: B looped quietly under the main sequence, rendered to PCM.
        let mut layered = spec.clone();
        layered.layers.push(Layer { segments: vec![Segment { path: b.clone(), ..Default::default() }], crossfade: 2.0, gain: 0.5, ..Default::default() });
        let mut sink = VecSink(Vec::new());
        let r = mix(&layered, &FfmpegSourceFactory, &mut sink, &AtomicBool::new(false), &mut |_, _| {}).unwrap();
        assert_eq!(r, MixOutcome::Completed { frames: 60 * 44_100 });
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn each_transition_can_have_its_own_crossfade() {
        // A 10 s, B 10 s (enters with a 4 s overlap), A 10 s (enters with 0 s).
        let mut s = spec(&["0.5:441000", "-0.5:441000", "0.5:441000"], 2.0, 26.0);
        s.layers[0].segments[1].crossfade_in = Some(4.0);
        s.layers[0].segments[2].crossfade_in = Some(0.0);
        let (r, out) = run(&s);
        // Timeline: A 0–10, B 6–16, A 16–26.
        assert_eq!(r, MixOutcome::Completed { frames: 26 * 44_100 });
        assert_eq!(out[(6 * 44_100 - 1) * CHANNELS], 0.5); // pure A before the 4 s overlap
        assert!(out[8 * 44_100 * CHANNELS].abs() < 0.01); // middle of A→B crossfade
        assert_eq!(out[(16 * 44_100 - 1) * CHANNELS], -0.5); // pure B up to the hard cut
        assert_eq!(out[16 * 44_100 * CHANNELS], 0.5); // hard cut into A
    }

    #[test]
    fn silence_segments_leave_a_gap() {
        // A 10 s, 5 s of silence (hard cuts), then B.
        let mut s = spec(&["0.5:441000", "", "-0.5:441000"], 0.0, 25.0);
        s.layers[0].segments[1].silence = Some(5.0);
        let (_, out) = run(&s);
        assert_eq!(out[(10 * 44_100 - 1) * CHANNELS], 0.5);
        assert_eq!(out[12 * 44_100 * CHANNELS], 0.0);
        assert_eq!(out[16 * 44_100 * CHANNELS], -0.5);
    }

    #[test]
    fn track_gain_and_master_gain_scale_the_output() {
        let mut s = spec(&["0.4:44100"], 0.0, 1.0);
        s.layers[0].segments[0].gain = 0.5;
        s.master_gain = 1.5;
        let (_, out) = run(&s);
        assert!((out[100] - 0.3).abs() < 1e-6, "got {}", out[100]);
    }

    #[test]
    fn layers_are_summed_with_their_own_gain() {
        let mut s = spec(&["0.2:441000"], 0.0, 10.0);
        // Background: 3 s clip looped with a 1 s crossfade, at half volume.
        s.layers.push(Layer { segments: vec![Segment { path: "0.4:132300".into(), ..Default::default() }], crossfade: 1.0, gain: 0.5, ..Default::default() });
        let (r, out) = run(&s);
        assert_eq!(r, MixOutcome::Completed { frames: 10 * 44_100 });
        // Outside crossfades: 0.2 + 0.4 * 0.5 = 0.4
        assert!((out[44_100 * CHANNELS] - 0.4).abs() < 1e-6, "got {}", out[44_100 * CHANNELS]);
        // The background keeps playing until the end of the mix.
        assert!(out[out.len() - CHANNELS] > 0.39);
    }

    #[test]
    fn soft_limiter_is_transparent_below_threshold_and_never_clips() {
        assert_eq!(soft_limit(0.5), 0.5);
        assert_eq!(soft_limit(-0.8), -0.8);
        for x in [0.95f32, 1.2, 2.0, 8.0, -3.0] {
            let y = soft_limit(x);
            assert!(y.abs() <= 1.0 && y.abs() > LIMIT_THRESHOLD, "{x} -> {y}");
            assert_eq!(y.signum(), x.signum());
        }
        // Monotonic: louder input never gives quieter output.
        assert!(soft_limit(1.5) > soft_limit(1.2));
    }

    #[test]
    fn keep_filter_builds_a_crossfaded_chain() {
        let f = keep_filter(&[[0.0, 5.0], [10.0, 15.0], [20.0, 30.0]], 2.0, Some(4.0));
        assert!(f.starts_with("[0:a:0]asplit=3[s0][s1][s2];"));
        assert_eq!(f.matches("acrossfade").count(), 2);
        assert!(f.ends_with("[x2]atrim=start=2.000000:duration=4.000000,asetpts=PTS-STARTPTS[out]"));
    }

    #[test]
    fn rejects_invalid_specs() {
        assert!(spec(&[], 0.0, 10.0).validate().is_err());
        assert!(spec(&["1:1"], 31.0, 10.0).validate().is_err());
        assert!(spec(&["1:1"], 1.0, 0.0).validate().is_err());
    }
}
