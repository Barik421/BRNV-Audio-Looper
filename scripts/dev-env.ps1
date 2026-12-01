# Sets up the build environment for this machine, where the Rust toolchain and
# MinGW live on drive D (drive C has no free space for MSVC Build Tools).
# Usage (PowerShell):  . .\scripts\dev-env.ps1   then   npm run tauri dev
$devRoot = if ($env:BRNV_DEV_ROOT) { $env:BRNV_DEV_ROOT } else { "D:\Dev" }
$env:RUSTUP_HOME = Join-Path $devRoot "rustup"
$env:CARGO_HOME  = Join-Path $devRoot "cargo"
$env:TMP         = Join-Path $devRoot "tmp"
$env:TEMP        = $env:TMP
$env:PATH = (Join-Path $devRoot "mingw64\bin") + ";" + (Join-Path $env:USERPROFILE ".cargo\bin") + ";" + (Join-Path $env:CARGO_HOME "bin") + ";" + $env:PATH
Write-Host "Rust: $(rustc -V)"
