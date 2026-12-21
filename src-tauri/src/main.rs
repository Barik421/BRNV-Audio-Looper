// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // `--input ... --out ...` renders a mix without opening the window.
    let args: Vec<String> = std::env::args().collect();
    if brnv_audio_looper_lib::cli::wants_cli(&args) {
        std::process::exit(brnv_audio_looper_lib::cli::run(args));
    }
    brnv_audio_looper_lib::run()
}
