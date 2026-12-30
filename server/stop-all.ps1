$ErrorActionPreference = 'Continue'
Write-Host "Stopping local-mcp-server and reverse SSH tunnel..."
Get-CimInstance Win32_Process | Where-Object {
  ($_.Name -eq 'node.exe' -and ($_.CommandLine -like '*dist\server.js*' -or $_.CommandLine -like '*dist/server.js*')) -or
  ($_.Name -eq 'ssh.exe' -and $_.CommandLine -like '*13847:127.0.0.1:3847*') -or
  ($_.Name -eq 'cloudflared.exe' -and $_.CommandLine -like '*3847*')
} | ForEach-Object {
  Write-Host "Killing PID $($_.ProcessId): $($_.Name)"
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
Write-Host "Done."
