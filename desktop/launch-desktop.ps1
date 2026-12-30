$ErrorActionPreference = 'Stop'
$exe = Join-Path $PSScriptRoot 'MCPStudioDesktop.exe'
if (-not (Test-Path $exe)) {
  throw "MCPStudioDesktop.exe not found at $exe"
}
Start-Process -FilePath $exe
