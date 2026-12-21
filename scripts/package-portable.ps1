<#
  Builds the portable zip from the output of `npx tauri build`:
    Aedo\Aedo.exe, Aedo\engine\..., Aedo\aedo-portatil.txt
  The marker file makes the app keep all its data in Aedo\dados.

  Usage (after `npx tauri build`):
    powershell -ExecutionPolicy Bypass -File scripts\package-portable.ps1
#>
param(
  [string]$TargetDir = $(if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $PSScriptRoot '..\src-tauri\target' }),
  [string]$OutDir = (Join-Path $PSScriptRoot '..\instalador')
)
$ErrorActionPreference = 'Stop'
$release = Join-Path $TargetDir 'release'
$version = (Get-Content (Join-Path $PSScriptRoot '..\src-tauri\tauri.conf.json') -Raw | ConvertFrom-Json).version

$stage = Join-Path ([IO.Path]::GetTempPath()) "aedo-portable-$PID"
$root = Join-Path $stage 'Aedo'
New-Item -ItemType Directory -Force $root | Out-Null
Copy-Item (Join-Path $release 'aedo.exe') (Join-Path $root 'Aedo.exe')
Copy-Item (Join-Path $release 'engine') $root -Recurse
[IO.File]::WriteAllText((Join-Path $root 'aedo-portatil.txt'), @'
Aedo portátil

Enquanto este arquivo estiver aqui, o Aedo guarda tudo na pasta "dados", ao lado
dele: configurações, marcadores, áudio gerado e os modelos de voz. Dá para levar a
pasta inteira num pendrive.

Na primeira vez que abrir, o Aedo baixa os modelos de voz (cerca de 1,3 GB).

Apague este arquivo para o Aedo usar a pasta do usuário do Windows, como a versão
instalada.
'@, (New-Object Text.UTF8Encoding $true))

New-Item -ItemType Directory -Force $OutDir | Out-Null
$zip = Join-Path $OutDir "Aedo_${version}_x64-portatil.zip"
Remove-Item $zip -ErrorAction SilentlyContinue
Compress-Archive -Path $root -DestinationPath $zip -CompressionLevel Optimal
Remove-Item $stage -Recurse -Force
Write-Host "-> $zip"
