# Builds the ZIP to upload to the Chrome Web Store and Microsoft Edge Add-ons, with only the files the
# extension runs on: nothing else in this folder goes in.
# From the repo folder: powershell -File scripts\pack.ps1   ->   dist\auto-account-mr-alerts-<version>.zip
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem

$version = (Get-Content manifest.json -Raw | ConvertFrom-Json).version
$files = @('manifest.json', 'background.js', 'popup.html', 'popup.js', 'LICENSE') +
  (Get-ChildItem icons -File | ForEach-Object { "icons/$($_.Name)" })

New-Item -ItemType Directory -Force dist | Out-Null
$zip = Join-Path (Get-Location) "dist\auto-account-mr-alerts-$version.zip"
if (Test-Path $zip) { Remove-Item $zip }
# Entries are named with "/", which every store reads (Compress-Archive in Windows PowerShell writes "\").
$archive = [System.IO.Compression.ZipFile]::Open($zip, 'Create')
try {
  foreach ($f in $files) {
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, (Join-Path (Get-Location) $f), $f, 'Optimal') | Out-Null
  }
} finally { $archive.Dispose() }
Write-Host "Made $zip with $($files.Count) files:"
$files | ForEach-Object { Write-Host "  $_" }
