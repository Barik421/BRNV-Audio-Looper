<#
  Builds the Microsoft Store package (MSIX) from the release build.

  Run `npm run tauri build` first, then from the repo root:

    powershell -File msix\build-msix.ps1          # unsigned .msix for the Store upload
    powershell -File msix\build-msix.ps1 -Test    # signed with a local test certificate,
                                                   # installable on this PC to try it out

  The Store identity (Name, Publisher, PublisherDisplayName) comes from
  msix\store-identity.json - copy it from Partner Center > Product identity.
  The version comes from package.json (0.3.4 -> 0.3.4.0).
  Output: src-tauri\target\release\bundle\msix\
#>
param([switch]$Test)
$ErrorActionPreference = 'Stop'
$env:WINAPP_CLI_TELEMETRY_OPTOUT = '1'

$root = Split-Path -Parent $PSScriptRoot
$msix = $PSScriptRoot
$release = Join-Path $root 'src-tauri\target\release'
$out = Join-Path $release 'bundle\msix'
$stage = Join-Path $release 'msix-stage'

$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Unexpected version '$version' in package.json" }
$msixVersion = "$version.0" # the Store requires the 4th part to be 0
$id = Get-Content (Join-Path $msix 'store-identity.json') -Raw | ConvertFrom-Json

if (-not $Test -and $id.publisher -eq 'CN=BRNV-Test') {
  Write-Warning 'store-identity.json still has the test placeholders. Fill in the values from Partner Center before uploading to the Store.'
}

# Stage the app exactly as the installer lays it out.
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage, $out | Out-Null
foreach ($f in 'brnv-audio-looper.exe', 'ffmpeg.exe', 'ffprobe.exe', 'WebView2Loader.dll') {
  $src = Join-Path $release $f
  if (-not (Test-Path $src)) { throw "Missing $src - run 'npm run tauri build' first." }
  Copy-Item $src $stage
}
Copy-Item (Join-Path $root 'src-tauri\licenses') (Join-Path $stage 'licenses') -Recurse
Copy-Item (Join-Path $msix 'Assets') (Join-Path $stage 'Assets') -Recurse

$manifest = (Get-Content (Join-Path $msix 'Package.appxmanifest') -Raw -Encoding UTF8).
  Replace('__IDENTITY_NAME__', $id.name).
  Replace('__PUBLISHER__', $id.publisher).
  Replace('__PUBLISHER_DISPLAY_NAME__', $id.publisherDisplayName).
  Replace('__VERSION__', $msixVersion)
$stagedManifest = Join-Path $stage 'Package.appxmanifest'
[IO.File]::WriteAllText($stagedManifest, $manifest, (New-Object Text.UTF8Encoding $false))

$suffix = if ($Test) { '-test' } else { '' }
$file = Join-Path $out "BRNV-Audio-Looper_${msixVersion}_x64$suffix.msix"
if (Test-Path $file) { Remove-Item $file }

if ($Test) {
  # A local test certificate for the publisher name; kept out of the repo.
  $cert = Join-Path $msix '.devcert.pfx'
  if (-not (Test-Path $cert)) {
    Push-Location $msix
    try { winapp cert generate --publisher $id.publisher --output $cert | Out-Host } finally { Pop-Location }
    Write-Host "Trust it once (as Administrator): winapp cert install `"$cert`""
  }
  winapp pack $stage --manifest $stagedManifest --executable brnv-audio-looper.exe --output $file --cert $cert | Out-Host
} else {
  winapp pack $stage --manifest $stagedManifest --executable brnv-audio-looper.exe --output $file --no-sign | Out-Host
}
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $file)) { throw 'winapp pack failed.' }
Remove-Item -Recurse -Force $stage
Write-Host "MSIX ready: $file"
