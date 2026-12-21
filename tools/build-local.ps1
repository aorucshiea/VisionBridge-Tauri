# Local build helper (this machine): wires MSVC + Windows SDK (both on D:) and Rust (D:\Rust),
# then runs the Tauri CLI so the app is built in production mode (embedded frontend assets).
# Usage:  pwsh -NoProfile -File tools/build-local.ps1          -> dist\ is expected to exist (npm run build:web)
#         pwsh -NoProfile -File tools/build-local.ps1 --no-bundle
param([Parameter(ValueFromRemainingArguments = $true)][string[]]$ExtraArgs)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if (-not (Test-Path -LiteralPath (Join-Path $root 'package.json'))) { $root = 'D:\VisionBridge-Tauri' }

$msvc = Get-ChildItem 'D:\VSBuildTools\BuildTools\VC\Tools\MSVC' -Directory |
    Sort-Object { [version]($_.Name -replace '^(\d+)\.(\d+)\.(\d+).*$', '$1.$2.$3') } -Descending |
    Select-Object -First 1
if (-not $msvc) { throw 'MSVC toolchain not found under D:\VSBuildTools\BuildTools\VC\Tools\MSVC' }
$msvc = $msvc.FullName

$kits = 'D:\VSBuildTools\Windows Kits\10'
$sdk = Get-ChildItem (Join-Path $kits 'Lib') -Directory |
    Where-Object { $_.Name -match '^10\.\d+\.\d+' } |
    Sort-Object { [version]$_.Name } -Descending |
    Select-Object -First 1
if (-not $sdk) { throw 'Windows SDK not found under D:\VSBuildTools\Windows Kits\10\Lib' }
$sdk = $sdk.Name

$env:CARGO_HOME = 'D:\Rust\.cargo'
$env:RUSTUP_HOME = 'D:\Rust\.rustup'
$env:VCToolsInstallDir = "$msvc\"
$env:VCINSTALLDIR = (Split-Path -Parent (Split-Path -Parent $msvc)) + '\'
$env:WindowsSdkDir = "$kits\"
$env:WindowsSDKVersion = "$sdk\"
$env:LIB = "$msvc\lib\x64;$kits\Lib\$sdk\ucrt\x64;$kits\Lib\$sdk\um\x64"
$env:INCLUDE = "$msvc\include;$kits\Include\$sdk\ucrt;$kits\Include\$sdk\shared;$kits\Include\$sdk\um;$kits\Include\$sdk\winrt"
$env:PATH = "$msvc\bin\Hostx64\x64;$kits\bin\$sdk\x64;D:\Rust\.cargo\bin;$env:PATH"
$env:CARGO_TARGET_DIR = 'D:\VisionBridge-Tauri\src-tauri\target'

Set-Location -LiteralPath $root
$node = (Get-Command node -ErrorAction Stop).Source
$tauriCli = Join-Path $root 'node_modules\@tauri-apps\cli\tauri.js'
if (-not (Test-Path -LiteralPath $tauriCli)) { throw "Tauri CLI not found: $tauriCli (run npm install first)" }

if ($ExtraArgs.Count -eq 0) { $ExtraArgs = @('--no-bundle') }
Write-Host "[build-local] msvc=$msvc sdk=$sdk"
Write-Host "[build-local] node $tauriCli build $($ExtraArgs -join ' ')"
& $node $tauriCli build @ExtraArgs
exit $LASTEXITCODE