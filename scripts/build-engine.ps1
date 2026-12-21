<#
  Builds omnivoice.cpp's tts-server (CPU, optionally Vulkan) and downloads the
  OmniVoice GGUF weights into the folder Aedo reads by default:
    %LOCALAPPDATA%\app.aedo.reader\omnivoice\

  Needs: Git, Visual Studio 2022 Build Tools (C++), and the `hf` CLI
  (pip install huggingface_hub) for the model download.

  Usage:
    powershell -ExecutionPolicy Bypass -File scripts\build-engine.ps1 -Vulkan   # recommended; needs the Vulkan SDK
    powershell -ExecutionPolicy Bypass -File scripts\build-engine.ps1           # CPU only
    powershell -ExecutionPolicy Bypass -File scripts\build-engine.ps1 -SkipModels
    powershell -ExecutionPolicy Bypass -File scripts\build-engine.ps1 -Bundle       # engine shipped in the installer

  -Bundle builds two portable engines (no CPU-specific instructions beyond AVX2,
  static C runtime, no OpenMP DLL) into src-tauri\engine\vulkan and \cpu, which
  the installer carries. The app uses the Vulkan one and falls back to the CPU
  one where Vulkan is missing. Models are not bundled: the app downloads them on
  first start.
#>
param(
  [switch]$Vulkan,
  [switch]$SkipModels,
  [switch]$Bundle,
  # omnivoice.cpp version the bundled engine (and CI) is built from; the patch is made for it.
  [string]$Commit = 'c86095415d1b5d7983f8892799e0992a9dbce5e9',
  # Short path on purpose: ggml has very long file names (Windows MAX_PATH).
  [string]$SourceDir = "$env:LOCALAPPDATA\aedo-src\omnivoice.cpp",
  [string]$EngineDir = "$env:LOCALAPPDATA\app.aedo.reader\omnivoice"
)
$ErrorActionPreference = 'Stop'

# The app used to be called Lume: reuse its engine source folder.
$oldSrc = "$env:LOCALAPPDATA\lume-src"
if (-not (Test-Path $SourceDir) -and (Test-Path "$oldSrc\omnivoice.cpp") -and $SourceDir -eq "$env:LOCALAPPDATA\aedo-src\omnivoice.cpp") {
  Move-Item $oldSrc "$env:LOCALAPPDATA\aedo-src"
  # CMake's cache remembers the old path; drop it so the build reconfigures.
  Remove-Item "$SourceDir\build\CMakeCache.txt", "$SourceDir\build\CMakeFiles" -Recurse -Force -ErrorAction SilentlyContinue
}

$vcvars = Get-ChildItem "${env:ProgramFiles(x86)}\Microsoft Visual Studio", "$env:ProgramFiles\Microsoft Visual Studio" `
  -Recurse -Filter vcvars64.bat -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $vcvars) { throw 'vcvars64.bat not found: install Visual Studio Build Tools with the C++ workload.' }

$patched = 'src/tts-server.h', 'tools/tts-server.cpp', 'src/pipeline-tts.cpp', 'src/duration-estimator.h'
if ($Bundle) {
  # Exactly the pinned version (fresh checkout or an existing one moved to it).
  if (-not (Test-Path "$SourceDir\.git")) {
    New-Item -ItemType Directory -Force $SourceDir | Out-Null
    git -C $SourceDir init -q
    git -C $SourceDir remote add origin https://github.com/ServeurpersoCom/omnivoice.cpp.git
  }
  if ((git -C $SourceDir rev-parse HEAD 2>$null) -ne $Commit) {
    if (Test-Path "$SourceDir\src") { git -C $SourceDir checkout -- @patched }
    git -C $SourceDir -c core.longpaths=true fetch -q --depth 1 origin $Commit
    if ($LASTEXITCODE) { throw 'git fetch failed' }
    git -C $SourceDir -c advice.detachedHead=false checkout -q $Commit
    if ($LASTEXITCODE) { throw 'git checkout failed' }
  }
  git -C $SourceDir -c core.longpaths=true submodule update --init --recursive --depth 1
  if ($LASTEXITCODE) { throw 'submodule update failed' }
} elseif (-not (Test-Path $SourceDir)) {
  New-Item -ItemType Directory -Force (Split-Path $SourceDir) | Out-Null
  git -c core.longpaths=true clone --depth 1 --recurse-submodules --shallow-submodules `
    https://github.com/ServeurpersoCom/omnivoice.cpp.git $SourceDir
  if ($LASTEXITCODE) { throw 'git clone failed' }
} else {
  # Drop our patch before updating, then re-apply below.
  git -C $SourceDir checkout -- @patched
  git -C $SourceDir -c core.longpaths=true pull --recurse-submodules
}

# Aedo patch: per-request "steps" and "fade", plus a little duration headroom so endings are not cut.
$patch = Join-Path $PSScriptRoot 'omnivoice-aedo.patch'
# (cmd /c so the expected "not applied" stderr does not trip $ErrorActionPreference)
cmd /c "git -C `"$SourceDir`" apply --reverse --check `"$patch`" 2>nul"
if ($LASTEXITCODE) {
  git -C $SourceDir apply $patch
  if ($LASTEXITCODE) { throw 'could not apply omnivoice-aedo.patch (upstream changed?)' }
}

if ($Bundle) {
  $portable = '-DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DGGML_AVX2=ON -DGGML_OPENMP=OFF -DBUILD_SHARED_LIBS=OFF ' +
    '-DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded'
  foreach ($variant in 'vulkan', 'cpu') {
    $flags = $portable; if ($variant -eq 'vulkan') { $flags += ' -DGGML_VULKAN=ON' }
    $build = Join-Path $SourceDir "build-bundle-$variant"
    cmd /c "call `"$($vcvars.FullName)`" && cmake -S `"$SourceDir`" -B `"$build`" -G Ninja $flags && cmake --build `"$build`" -j $env:NUMBER_OF_PROCESSORS --target tts-server"
    if ($LASTEXITCODE) { throw "$variant build failed" }
    $out = Join-Path $PSScriptRoot "..\src-tauri\engine\$variant"
    New-Item -ItemType Directory -Force $out | Out-Null
    $exe = Get-ChildItem $build -Recurse -Filter tts-server.exe | Select-Object -First 1
    Copy-Item $exe.FullName $out -Force
    Get-ChildItem $exe.DirectoryName -Filter *.dll | Copy-Item -Destination $out -Force
    Write-Host "tts-server ($variant) -> $out"
  }
  return
}

$flags = '-DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=ON'
if ($Vulkan) { $flags += ' -DGGML_VULKAN=ON' }
$build = Join-Path $SourceDir 'build'
cmd /c "call `"$($vcvars.FullName)`" && cmake -S `"$SourceDir`" -B `"$build`" -G Ninja $flags && cmake --build `"$build`" -j $env:NUMBER_OF_PROCESSORS"
if ($LASTEXITCODE) { throw 'build failed' }

New-Item -ItemType Directory -Force "$EngineDir\models" | Out-Null
$exe = Get-ChildItem $build -Recurse -Filter tts-server.exe | Select-Object -First 1
if (-not $exe) { throw 'tts-server.exe not found in the build output' }
Copy-Item $exe.FullName $EngineDir -Force
# Shared ggml libraries, if the build produced any
Get-ChildItem $exe.DirectoryName -Filter *.dll | Copy-Item -Destination $EngineDir -Force
Write-Host "tts-server -> $EngineDir"

if (-not $SkipModels) {
  # ~656 MB + ~734 MB. Q8_0 base is the recommended default; the F32 codec matches the upstream examples.
  hf download Serveurperso/OmniVoice-GGUF omnivoice-base-Q8_0.gguf omnivoice-tokenizer-F32.gguf `
    --local-dir "$EngineDir\models"
  if ($LASTEXITCODE) { throw 'model download failed' }
}
Write-Host 'Done. In Aedo, open Settings > Motor OmniVoice > "Salvar e reiniciar motor".'
