$ErrorActionPreference = 'Stop'
$envFile = Join-Path $PSScriptRoot '.env'
$envMap = @{}
if (Test-Path $envFile) {
  Get-Content $envFile | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith('#') -and $line.Contains('=')) {
      $i = $line.IndexOf('=')
      $envMap[$line.Substring(0, $i).Trim()] = $line.Substring($i + 1).Trim()
    }
  }
}

$remoteHost = if ($env:SSH_TUNNEL_HOST) { $env:SSH_TUNNEL_HOST } else { $envMap['SSH_TUNNEL_HOST'] }
$rawKey = if ($env:SSH_TUNNEL_KEY) { $env:SSH_TUNNEL_KEY } else { $envMap['SSH_TUNNEL_KEY'] }
$localPort = if ($envMap['PORT']) { $envMap['PORT'] } else { '3847' }
$remotePort = if ($envMap['SSH_TUNNEL_REMOTE_PORT']) { $envMap['SSH_TUNNEL_REMOTE_PORT'] } else { '13847' }
$publicUrl = if ($envMap['PUBLIC_BASE_URL']) { $envMap['PUBLIC_BASE_URL'] } else { 'https://mcp.example.com/local-mcp' }

if (-not $remoteHost -or $remoteHost -like '*example.com*') {
  throw 'Set SSH_TUNNEL_HOST (e.g. user@your-vps) in server/.env or environment variable.'
}
if (-not $rawKey) {
  $rawKey = '~/.ssh/id_ed25519'
}
$keyPath = $rawKey.Replace('~', $HOME)
if (-not (Test-Path $keyPath)) {
  throw "SSH key not found at $keyPath"
}

Write-Host "Starting reverse SSH tunnel: $publicUrl/mcp -> http://127.0.0.1:$localPort/mcp ..."
ssh -i $keyPath -N -T `
  -o BatchMode=yes `
  -o ServerAliveInterval=30 `
  -o ServerAliveCountMax=3 `
  -o ExitOnForwardFailure=yes `
  -R "127.0.0.1:${remotePort}:127.0.0.1:${localPort}" `
  $remoteHost
