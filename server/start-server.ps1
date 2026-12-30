$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
if (-not (Test-Path 'dist\server.js')) {
  npm.cmd run build
}
Write-Host "Starting local-mcp-server..."
node dist\server.js
