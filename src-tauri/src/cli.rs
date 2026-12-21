//! Command-line mode: renders a mix without opening the window, e.g.
//!
//! ```text
//! BRNVLooper.exe --input "D:\Music\Loop" --crossfade 8 --gain -1 --out mix.wav
//! BRNVLooper.exe --project "My mix.brnvproj" --out mix.mp3
//! ```
//!
//! It uses the same engine as the app (equal-power crossfades, Smart Shuffle,
//! loudness matching, soft limiter), so a script gets exactly what the app
//! would export. Exit code 0 = done, 1 = failed, 2 = wrong arguments.

use crate::mixer::{self, Clip, Encoding, FfmpegEncoder, FfmpegSourceFactory, MixOutcome, MixSpec, Sink};
use crate::probe;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::Instant;

const MAX_CROSSFADE: f64 = 30.0;
const LOUDNESS_TARGET: f64 = -14.0;
const MAX_LOUDNESS_ADJUST: f64 = 12.0;
const MAX_ITEMS: usize = 20_000;

const HELP: &str = "BRNV Audio Looper - command-line mode

Usage:
  BRNVLooper.exe --input <folder or files...> --out <file.mp3|file.wav> [options]
  BRNVLooper.exe --project <file.brnvproj> --out <file.mp3|file.wav>

Options:
  --input, -i <path...>   Audio files or folders (MP3, WAV, FLAC, M4A, OGG).
                          Folders are read in name order.
  --out, -o <file>        Output file; .mp3 or .wav (overwritten if it exists).
  --project <file>        Render a project saved in the app (its timeline,
                          edits and settings), instead of --input.
  --duration, -d <len>    Mix length: 90 (minutes), 45m, 1h30m, 3600s, 1:30:00.
                          Without it every track plays once.
  --mode <mode>           sequential (default), smart (shuffle, no repeats in a
                          row) or random.
  --seed <n>              Shuffle seed, for a repeatable order.
  --crossfade, -x <sec>   Crossfade between tracks, 0-30 s (default 8).
  --gain, -g <dB>         Master volume in dB (default 0), e.g. -1.
  --normalize             Bring every track to the same loudness (-14 LUFS).
  --no-normalize          Keep each track's own loudness (the default).
  --fade-in <sec>         Fade-in at the start of the mix (default 0).
  --fade-out <sec>        Fade-out at the end of the mix (default 0).
  --sample-rate <hz>      44100 (default) or 48000.
  --bitrate <kbps>        MP3 bitrate: 128, 192, 256 or 320 (default 320).
  --bits <n>              WAV bit depth: 16 (default) or 24.
  --quiet, -q             No progress output.
  --help, -h              Show this help.

Progress goes to stderr as 'progress NN%'; the output path is printed to
stdout when the file is ready.";

/// Command-line arguments mean the CLI; a lone project path opens the window.
pub fn wants_cli(args: &[String]) -> bool {
    args.iter().skip(1).any(|a| a.starts_with('-'))
}

/// Runs the command line and returns the process exit code.
pub fn run(args: Vec<String>) -> i32 {
    attach_console();
    let opts = match Options::parse(&args[1..]) {
        Ok(Some(o)) => o,
        Ok(None) => {
            println!("{HELP}");
            return 0;
        }
        Err(e) => {
            eprintln!("error: {e}\n\nRun with --help to see the options.");
            return 2;
        }
    };
    match render(&opts) {
        Ok(path) => {
            println!("{}", path.display());
            0
        }
        Err(e) => {
            eprintln!("error: {e}");
            1
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Mode {
    Sequential,
    Random,
    Smart,
}

#[derive(Debug)]
struct Options {
    inputs: Vec<String>,
    project: Option<String>,
    out: PathBuf,
    duration: Option<f64>,
    mode: Mode,
    seed: u32,
    crossfade: f64,
    gain_db: f64,
    gain_set: bool,
    normalize: bool,
    fade_in: f64,
    fade_out: f64,
    sample_rate: u32,
    /// --sample-rate was given (a project keeps its own rate otherwise).
    sample_rate_set: bool,
    bitrate: u32,
    bits: u32,
    quiet: bool,
}

impl Options {
    fn parse(args: &[String]) -> Result<Option<Options>, String> {
        let mut o = Options {
            inputs: Vec::new(),
            project: None,
            out: PathBuf::new(),
            duration: None,
            mode: Mode::Sequential,
            seed: 1,
            crossfade: 8.0,
            gain_db: 0.0,
            gain_set: false,
            normalize: false,
            fade_in: 0.0,
            fade_out: 0.0,
            sample_rate: 44_100,
            sample_rate_set: false,
            bitrate: 320,
            bits: 16,
            quiet: false,
        };
        let mut out: Option<String> = None;
        let mut i = 0;
        let value = |i: &mut usize, name: &str| -> Result<String, String> {
            *i += 1;
            args.get(*i).cloned().ok_or_else(|| format!("{name} needs a value"))
        };
        let number = |s: String, name: &str| -> Result<f64, String> {
            s.trim().replace(',', ".").parse::<f64>().ok().filter(|v| v.is_finite()).ok_or_else(|| format!("{name}: '{s}' is not a number"))
        };
        while i < args.len() {
            let a = args[i].as_str();
            match a {
                "--help" | "-h" | "/?" => return Ok(None),
                "--input" | "-i" => {
                    let start = i + 1;
                    while i + 1 < args.len() && !args[i + 1].starts_with("--") && !is_short_flag(&args[i + 1]) {
                        i += 1;
                    }
                    if i < start {
                        return Err("--input needs a folder or file".into());
                    }
                    o.inputs.extend(args[start..=i].iter().cloned());
                }
                "--out" | "-o" => out = Some(value(&mut i, a)?),
                "--project" | "-p" => o.project = Some(value(&mut i, a)?),
                "--duration" | "-d" => o.duration = Some(parse_duration(&value(&mut i, a)?)?),
                "--minutes" => o.duration = Some(number(value(&mut i, a)?, a)? * 60.0),
                "--mode" | "-m" => {
                    o.mode = match value(&mut i, a)?.to_lowercase().as_str() {
                        "sequential" | "seq" | "loop" => Mode::Sequential,
                        "smart" | "shuffle" => Mode::Smart,
                        "random" => Mode::Random,
                        m => return Err(format!("unknown mode '{m}' (use sequential, smart or random)")),
                    }
                }
                "--seed" => o.seed = number(value(&mut i, a)?, a)? as u32,
                "--crossfade" | "-x" => o.crossfade = number(value(&mut i, a)?, a)?,
                "--gain" | "-g" => {
                    o.gain_db = number(value(&mut i, a)?, a)?;
                    o.gain_set = true;
                }
                "--normalize" | "--match-loudness" => o.normalize = true,
                "--no-normalize" => o.normalize = false,
                "--fade-in" => o.fade_in = number(value(&mut i, a)?, a)?,
                "--fade-out" => o.fade_out = number(value(&mut i, a)?, a)?,
                "--sample-rate" => {
                    o.sample_rate = number(value(&mut i, a)?, a)? as u32;
                    o.sample_rate_set = true;
                }
                "--bitrate" => o.bitrate = number(value(&mut i, a)?, a)? as u32,
                "--bits" => o.bits = number(value(&mut i, a)?, a)? as u32,
                "--quiet" | "-q" => o.quiet = true,
                _ => return Err(format!("unknown option '{a}'")),
            }
            i += 1;
        }
        if args.is_empty() {
            return Ok(None);
        }
        o.out = PathBuf::from(out.ok_or("--out is required")?);
        if o.project.is_none() && o.inputs.is_empty() {
            return Err("give --input (audio files or a folder) or --project".into());
        }
        if !(0.0..=MAX_CROSSFADE).contains(&o.crossfade) {
            return Err("--crossfade must be between 0 and 30 seconds".into());
        }
        if !(-60.0..=18.0).contains(&o.gain_db) {
            return Err("--gain must be between -60 and +18 dB".into());
        }
        if o.fade_in < 0.0 || o.fade_out < 0.0 {
            return Err("fades can't be negative".into());
        }
        if let Some(d) = o.duration {
            if !(d >= 1.0 && d <= 24.0 * 3600.0) {
                return Err("--duration must be between 1 second and 24 hours".into());
            }
        }
        o.encoding()?;
        Ok(Some(o))
    }

    fn encoding(&self) -> Result<Encoding, String> {
        let ext = self.out.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        let enc = match ext.as_str() {
            "mp3" => Encoding::Mp3 { bitrate: self.bitrate },
            "wav" => Encoding::Wav { bit_depth: self.bits },
            _ => return Err("--out must end in .mp3 or .wav".into()),
        };
        enc.validate()?;
        Ok(enc)
    }
}

fn is_short_flag(s: &str) -> bool {
    s.len() == 2 && s.starts_with('-') && s.chars().nth(1).is_some_and(|c| c.is_ascii_alphabetic())
}

/// `90` = minutes; `45m`, `1h30m`, `3600s`, `1:30:00`, `90:00`.
fn parse_duration(s: &str) -> Result<f64, String> {
    let t = s.trim().to_lowercase().replace(',', ".");
    let bad = || format!("--duration: can't read '{s}' (examples: 90, 45m, 1h30m, 3600s, 1:30:00)");
    if t.contains(':') {
        let parts: Vec<f64> = t.split(':').map(|p| p.parse::<f64>()).collect::<Result<_, _>>().map_err(|_| bad())?;
        return match parts.as_slice() {
            [m, sec] => Ok(m * 60.0 + sec),
            [h, m, sec] => Ok(h * 3600.0 + m * 60.0 + sec),
            _ => Err(bad()),
        };
    }
    if let Ok(v) = t.parse::<f64>() {
        return Ok(v * 60.0);
    }
    let mut total = 0.0;
    let mut num = String::new();
    for c in t.chars() {
        match c {
            '0'..='9' | '.' => num.push(c),
            'h' | 'm' | 's' => {
                let v: f64 = num.parse().map_err(|_| bad())?;
                total += v * match c {
                    'h' => 3600.0,
                    'm' => 60.0,
                    _ => 1.0,
                };
                num.clear();
            }
            ' ' => {}
            _ => return Err(bad()),
        }
    }
    if !num.is_empty() || total <= 0.0 {
        return Err(bad());
    }
    Ok(total)
}

// ---------------------------------------------------------------------------
// Arrangement (same rules as src/lib/arrangement.ts)
// ---------------------------------------------------------------------------

/// mulberry32, identical to the app's, so the same seed gives the same order.
struct Rng(u32);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b_79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
    }
}

/// Track indexes in play order. Smart: every track once per round, never the
/// same track twice in a row.
fn play_order(n: usize, mode: Mode, seed: u32, count: usize) -> Vec<usize> {
    let mut rng = Rng(seed);
    let mut out = Vec::with_capacity(count);
    match mode {
        Mode::Sequential => (0..count).for_each(|i| out.push(i % n)),
        Mode::Random => (0..count).for_each(|_| out.push((rng.next() * n as f64) as usize)),
        Mode::Smart => {
            let mut last: Option<usize> = None;
            while out.len() < count {
                let mut bag: Vec<usize> = (0..n).collect();
                for i in (1..n).rev() {
                    let j = (rng.next() * (i + 1) as f64) as usize;
                    bag.swap(i, j);
                }
                if n > 1 && Some(bag[0]) == last {
                    let j = 1 + (rng.next() * (n - 1) as f64) as usize;
                    bag.swap(0, j);
                }
                for i in bag {
                    last = Some(i);
                    out.push(i);
                }
            }
            out.truncate(count);
        }
    }
    out
}

struct Track {
    path: String,
    duration: f64,
    gain: f32,
}

/// Lays the tracks out back to back with crossfades. With `target` the order
/// repeats until the mix is that long; without it every track plays once.
fn arrange(tracks: &[Track], mode: Mode, seed: u32, crossfade: f64, target: Option<f64>) -> (Vec<Clip>, f64) {
    let shortest = tracks.iter().map(|t| t.duration).fold(f64::INFINITY, f64::min);
    let xf = crossfade.min((shortest / 2.0).floor().min(MAX_CROSSFADE)).max(0.0);
    let count = if target.is_some() { MAX_ITEMS } else { tracks.len() };
    let order = play_order(tracks.len(), mode, seed, count);
    let mut clips: Vec<Clip> = Vec::new();
    let mut end = 0.0;
    for i in order {
        let t = &tracks[i];
        let xf_in = clips.last().map(|p: &Clip| xf.min(p.duration / 2.0).min(t.duration / 2.0)).unwrap_or(0.0);
        if let Some(prev) = clips.last_mut() {
            prev.fade_out = xf_in;
        }
        let start = (end - xf_in).max(0.0);
        clips.push(Clip { path: t.path.clone(), start, src_in: 0.0, duration: t.duration, gain: t.gain, fade_in: xf_in, fade_out: 0.0, keep: None });
        end = start + t.duration;
        if target.is_some_and(|tg| end >= tg) {
            break;
        }
    }
    let total = target.unwrap_or(end);
    clips.retain(|c| c.start < total);
    (clips, total)
}

pub fn collect_inputs(inputs: &[String]) -> Result<Vec<String>, String> {
    let is_audio = |p: &Path| p.extension().map(|e| probe::SUPPORTED_EXTENSIONS.contains(&e.to_string_lossy().to_lowercase().as_str())).unwrap_or(false);
    let mut files = Vec::new();
    for inp in inputs {
        let p = Path::new(inp);
        if p.is_dir() {
            let mut found: Vec<PathBuf> = std::fs::read_dir(p)
                .map_err(|e| format!("can't read folder '{inp}': {e}"))?
                .flatten()
                .map(|e| e.path())
                .filter(|f| f.is_file() && is_audio(f))
                .collect();
            found.sort_by_key(|f| f.file_name().map(|n| n.to_string_lossy().to_lowercase()));
            files.extend(found.into_iter().map(|f| f.to_string_lossy().to_string()));
        } else if p.is_file() {
            if !is_audio(p) {
                return Err(format!("'{inp}' is not a supported audio file (MP3, WAV, FLAC, M4A, OGG)"));
            }
            files.push(inp.clone());
        } else {
            return Err(format!("'{inp}' was not found"));
        }
    }
    if files.is_empty() {
        return Err("no audio files found in --input".into());
    }
    Ok(files)
}

fn build_spec(o: &Options) -> Result<MixSpec, String> {
    if let Some(project) = &o.project {
        let text = std::fs::read_to_string(project).map_err(|e| format!("can't read project '{project}': {e}"))?;
        let v: serde_json::Value = serde_json::from_str(&text).map_err(|_| format!("'{project}' is not a BRNV Audio Looper project"))?;
        let mix = v.get("mix").ok_or_else(|| format!("'{project}' has no rendered mix; open it in BRNV Audio Looper and save it again"))?;
        let spec: MixSpec = serde_json::from_value(mix.clone()).map_err(|e| format!("the mix in '{project}' is damaged: {e}"))?;
        return Ok(spec);
    }
    let files = collect_inputs(&o.inputs)?;
    let mut tracks = Vec::new();
    for (n, f) in files.iter().enumerate() {
        if !o.quiet {
            eprintln!("reading {}/{}: {}", n + 1, files.len(), mixer::file_name(f));
        }
        let info = probe::probe(f)?;
        let mut db = 0.0;
        if o.normalize {
            if let Some(l) = probe::loudness(f)? {
                db = (LOUDNESS_TARGET - l).clamp(-MAX_LOUDNESS_ADJUST, MAX_LOUDNESS_ADJUST);
            }
        }
        tracks.push(Track { path: f.clone(), duration: info.duration, gain: 10f64.powf(db / 20.0) as f32 });
    }
    let (clips, total) = arrange(&tracks, o.mode, o.seed, o.crossfade, o.duration);
    Ok(MixSpec {
        clips,
        total_duration: total,
        timeline_offset: 0.0,
        timeline_total: Some(total),
        fade_in: o.fade_in.min(total / 2.0),
        fade_out: o.fade_out.min(total / 2.0),
        master_gain: 10f64.powf(o.gain_db / 20.0) as f32,
        sample_rate: o.sample_rate,
    })
}

fn render(o: &Options) -> Result<PathBuf, String> {
    let encoding = o.encoding()?;
    let mut spec = build_spec(o)?;
    if o.project.is_some() {
        // Command-line quality options override the project's.
        if o.sample_rate_set {
            spec.sample_rate = o.sample_rate;
        }
        if o.gain_set {
            spec.master_gain = 10f64.powf(o.gain_db / 20.0) as f32;
        }
    }
    spec.validate()?;
    for c in &spec.clips {
        if !Path::new(&c.path).is_file() {
            return Err(format!("'{}' was moved or deleted", c.path));
        }
    }
    let out = if o.out.is_absolute() { o.out.clone() } else { std::env::current_dir().map_err(|e| e.to_string())?.join(&o.out) };
    if let Some(dir) = out.parent() {
        if !dir.is_dir() {
            return Err(format!("the folder '{}' does not exist", dir.display()));
        }
    }
    let part = out.with_extension(format!("{}.part", encoding.extension()));
    let title = out.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "BRNV Mix".into());
    let started = Instant::now();
    let quiet = o.quiet;
    let mut last_pct = u64::MAX;
    let result = (|| {
        let mut enc = FfmpegEncoder::spawn(&part, encoding, spec.sample_rate, &title)?;
        let cancel = AtomicBool::new(false);
        let outcome = mixer::mix(&spec, &FfmpegSourceFactory, &mut enc as &mut dyn Sink, &cancel, &mut |done, total| {
            let pct = if total > 0 { done * 100 / total } else { 0 };
            if !quiet && pct != last_pct {
                last_pct = pct;
                eprintln!("progress {pct}%");
                let _ = std::io::stderr().flush();
            }
        })?;
        match outcome {
            MixOutcome::Completed { .. } => enc.finish(),
            MixOutcome::Cancelled => Err("cancelled".into()),
        }
    })();
    if let Err(e) = result {
        let _ = std::fs::remove_file(&part);
        return Err(e);
    }
    if out.exists() {
        std::fs::remove_file(&out).map_err(|e| format!("can't replace '{}': {e}", out.display()))?;
    }
    std::fs::rename(&part, &out).map_err(|e| format!("can't finish '{}': {e}", out.display()))?;
    if !quiet {
        eprintln!("done in {:.1} s: {:.0} s of audio", started.elapsed().as_secs_f64(), spec.total_duration);
    }
    Ok(out)
}

/// The app is a GUI program, so Windows gives it no console. When started
/// from a terminal, attach to that terminal so help and progress show up
/// (when a script redirects the output, its pipes are used as they are).
fn attach_console() {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn AttachConsole(process_id: u32) -> i32;
            fn GetStdHandle(std_handle: u32) -> *mut core::ffi::c_void;
        }
        const ATTACH_PARENT_PROCESS: u32 = u32::MAX;
        const STD_ERROR_HANDLE: u32 = -12i32 as u32;
        // SAFETY: plain Win32 calls without pointers passed in.
        unsafe {
            if GetStdHandle(STD_ERROR_HANDLE).is_null() {
                AttachConsole(ATTACH_PARENT_PROCESS);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn parses_the_example_command() {
        let o = Options::parse(&args("--input D:/Music --crossfade 8 --gain -1 --out mix.wav")).unwrap().unwrap();
        assert_eq!(o.inputs, vec!["D:/Music"]);
        assert_eq!(o.crossfade, 8.0);
        assert_eq!(o.gain_db, -1.0);
        assert_eq!(o.out, PathBuf::from("mix.wav"));
        assert_eq!(o.encoding().unwrap(), Encoding::Wav { bit_depth: 16 });
        let o = Options::parse(&args("-i a.mp3 b.mp3 -o x.mp3 --mode smart -d 1h30m")).unwrap().unwrap();
        assert_eq!(o.inputs.len(), 2);
        assert_eq!(o.mode, Mode::Smart);
        assert_eq!(o.duration, Some(5400.0));
        assert!(Options::parse(&args("--input x")).is_err());
        assert!(Options::parse(&args("--input x --out y.ogg")).is_err());
        assert!(Options::parse(&args("--help")).unwrap().is_none());
    }

    #[test]
    fn reads_durations() {
        assert_eq!(parse_duration("90").unwrap(), 5400.0);
        assert_eq!(parse_duration("45m").unwrap(), 2700.0);
        assert_eq!(parse_duration("3600s").unwrap(), 3600.0);
        assert_eq!(parse_duration("1:30:00").unwrap(), 5400.0);
        assert_eq!(parse_duration("2:30").unwrap(), 150.0);
        assert!(parse_duration("abc").is_err());
    }

    #[test]
    fn rng_matches_the_app() {
        // Values from createRng(1) in src/lib/arrangement.ts.
        let mut r = Rng(1);
        let a = r.next();
        assert!((a - 0.6270739405881613).abs() < 1e-12, "{a}");
    }

    #[test]
    fn smart_order_never_repeats_back_to_back() {
        let o = play_order(4, Mode::Smart, 42, 400);
        assert!(o.windows(2).all(|w| w[0] != w[1]));
        for round in o.chunks(4) {
            let mut r = round.to_vec();
            r.sort();
            assert_eq!(r, vec![0, 1, 2, 3]);
        }
    }

    #[test]
    fn arranges_with_crossfades() {
        let t = |d: f64| Track { path: "x".into(), duration: d, gain: 1.0 };
        let (clips, total) = arrange(&[t(100.0), t(60.0), t(80.0)], Mode::Sequential, 1, 8.0, None);
        assert_eq!(clips.len(), 3);
        assert_eq!(clips[1].start, 92.0);
        assert_eq!(clips[0].fade_out, 8.0);
        assert_eq!(clips[1].fade_in, 8.0);
        assert_eq!(total, 100.0 + 60.0 + 80.0 - 16.0);
        let (clips, total) = arrange(&[t(100.0), t(60.0)], Mode::Sequential, 1, 8.0, Some(600.0));
        assert_eq!(total, 600.0);
        assert!(clips.last().unwrap().start + clips.last().unwrap().duration >= 600.0);
        // The crossfade never exceeds half the shortest track.
        let (clips, _) = arrange(&[t(10.0), t(60.0)], Mode::Sequential, 1, 30.0, None);
        assert_eq!(clips[1].fade_in, 5.0);
    }
}
