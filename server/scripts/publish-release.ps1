param(
  [string]$DesktopVersion = '1.5.0',
  [int]$DesktopBuild = 7,
  [string]$AndroidVersion = '1.5.0',
  [int]$AndroidCode = 6,
  [string]$PublicBaseUrl = 'https://mcp.example.com/local-mcp',
  [string]$Notes = 'MCP Studio release'
)

$ErrorActionPreference = 'Stop'
$serverRoot = Split-Path -Parent $PSScriptRoot
$appDir = Join-Path $serverRoot 'public\app'
$repoRoot = Split-Path -Parent $serverRoot
$cleanBase = $PublicBaseUrl.Trim().TrimEnd('/')

$srcExe = Join-Path $repoRoot 'desktop\MCPStudioDesktop.exe'
$srcApk = Join-Path $repoRoot 'android\app\build\outputs\apk\debug\app-debug.apk'

New-Item -ItemType Directory -Force -Path $appDir | Out-Null

$dstExe = Join-Path $appDir 'MCPStudioDesktop.exe'
$dstApk = Join-Path $appDir 'MCPStudio.apk'

if (-not (Test-Path $srcExe)) { throw "Desktop EXE not found: $srcExe" }
if (-not (Test-Path $srcApk)) { throw "Android APK not found: $srcApk" }

Copy-Item $srcExe $dstExe -Force
Copy-Item $srcApk $dstApk -Force

$exeHash = (Get-FileHash -Path $dstExe -Algorithm SHA256).Hash.ToLowerInvariant()
$apkHash = (Get-FileHash -Path $dstApk -Algorithm SHA256).Hash.ToLowerInvariant()
$exeSize = (Get-Item $dstExe).Length
$apkSize = (Get-Item $dstApk).Length

$manifest = [ordered]@{
  updatedAt = (Get-Date).ToUniversalTime().ToString('o')
  desktop = [ordered]@{
    version = $DesktopVersion
    build = $DesktopBuild
    url = "$cleanBase/app/MCPStudioDesktop.exe"
    sha256 = $exeHash
    size = $exeSize
    notes = $Notes
  }
  android = [ordered]@{
    version = $AndroidVersion
    versionCode = $AndroidCode
    url = "$cleanBase/app/MCPStudio.apk"
    sha256 = $apkHash
    size = $apkSize
    notes = $Notes
  }
}

$manifestPath = Join-Path $appDir 'version.json'
$json = $manifest | ConvertTo-Json -Depth 4
[System.IO.File]::WriteAllText($manifestPath, $json, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "PUBLISHED v$DesktopVersion (build $DesktopBuild / code $AndroidCode)"
Write-Host "  Desktop SHA256: $exeHash ($exeSize bytes)"
Write-Host "  Android SHA256: $apkHash ($apkSize bytes)"
Write-Host "  Manifest: $manifestPath"
