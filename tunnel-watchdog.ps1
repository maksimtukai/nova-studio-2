$ErrorActionPreference = "SilentlyContinue"

$root = Split-Path -Parent $PSCommandPath
$cloudflaredExe = Join-Path $root "cloudflared.exe"
$logFile = Join-Path $root ".tunnel-watchdog.txt"
$cloudflaredLog = Join-Path $root ".cloudflared.log"
$pidFile = Join-Path $root ".cloudflared.pid"
$urlFile = Join-Path $root "server.url"
$LOCAL_URL = "http://localhost:43219/nova/"
$configFile = Join-Path $root "cloudflared.yml"

function Get-ConfiguredTunnelUrl {
  if (-not (Test-Path $configFile)) { return $null }
  try {
    $text = Get-Content $configFile -Raw -Encoding UTF8
    if ($text -match '(?m)^\s*-\s*hostname:\s*(\S+)') {
      return "https://$($Matches[1].Trim())"
    }
  } catch {}
  return $null
}

function Add-WatchdogLog([string]$message) {
  try {
    Add-Content $logFile "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $message" -Encoding UTF8
  } catch {}
}

function Test-LocalServer {
  try {
    $res = Invoke-WebRequest -Uri $LOCAL_URL -UseBasicParsing -TimeoutSec 4 -ErrorAction Stop
    return ($res.StatusCode -ge 200 -and $res.StatusCode -lt 500)
  } catch {
    return $false
  }
}

function Get-TunnelUrlFromMetrics {
  $configured = Get-ConfiguredTunnelUrl
  if ($configured) { return $configured }
  try {
    $resp = Invoke-WebRequest -Uri "http://127.0.0.1:20241/metrics" -UseBasicParsing -TimeoutSec 4 -ErrorAction Stop
    if ($resp.Content -match 'userHostname="(https?://[^"]+)"') {
      return $Matches[1]
    }
  } catch {}
  return $null
}

function Save-TunnelUrl([string]$url) {
  if ([string]::IsNullOrWhiteSpace($url)) { return }
  try {
    Set-Content -Path $urlFile -Value $url.Trim() -Encoding UTF8
  } catch {}
}

function Test-PublicTunnelUrl([string]$url) {
  if ([string]::IsNullOrWhiteSpace($url)) { return $false }
  $probeUrl = $url.TrimEnd('/') + "/nova/"
  try {
    $res = Invoke-WebRequest -Uri $probeUrl -UseBasicParsing -TimeoutSec 8 -ErrorAction Stop
    return ($res.StatusCode -ge 200 -and $res.StatusCode -lt 500)
  } catch {
    return $false
  }
}

function Start-CloudflaredTunnel {
  Get-Process -Name cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 1500

  if (-not (Test-Path $cloudflaredExe)) {
    Add-WatchdogLog "cloudflared.exe not found"
    return $null
  }

  if (Test-Path $configFile) {
    $args = @("tunnel", "--config", $configFile, "run")
  } else {
    $args = @(
      "tunnel", "--url", "http://localhost:43219",
      "--metrics", "localhost:20241",
      "--logfile", $cloudflaredLog,
      "--loglevel", "info"
    )
  }

  $p = Start-Process -FilePath $cloudflaredExe -ArgumentList $args -WorkingDirectory $root -WindowStyle Hidden -PassThru
  try { Set-Content -Path $pidFile -Value $p.Id -Encoding ASCII } catch {}

  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Seconds 1
    $url = Get-TunnelUrlFromMetrics
    if ($url) {
      Save-TunnelUrl $url
      return $url
    }
  }
  return $null
}

Write-Host "[tunnel-watchdog] Started. Watching Cloudflare Tunnel..."
Add-WatchdogLog "watchdog started"

while ($true) {
  Start-Sleep -Seconds 20

  if (-not (Test-LocalServer)) {
    Write-Host "[tunnel-watchdog] local server unavailable, waiting..."
    Add-WatchdogLog "local server unavailable"
    continue
  }

  $running = Get-Process -Name cloudflared -ErrorAction SilentlyContinue
  $url = Get-TunnelUrlFromMetrics
  $publicHealthy = $false
  if ($url) {
    $publicHealthy = Test-PublicTunnelUrl $url
  }

  if ($null -eq $running -or -not $url -or -not $publicHealthy) {
    Write-Host "[tunnel-watchdog] tunnel down, restarting..."
    if ($url -and -not $publicHealthy) {
      Add-WatchdogLog "public tunnel unhealthy: $url"
    }
    Add-WatchdogLog "tunnel down, restarting"
    $url = Start-CloudflaredTunnel
    if ($url) {
      Write-Host "[tunnel-watchdog] tunnel up: $url"
      Add-WatchdogLog "tunnel up: $url"
    } else {
      Write-Host "[tunnel-watchdog] failed to start tunnel"
      Add-WatchdogLog "failed to start tunnel"
    }
    continue
  }

  Save-TunnelUrl $url
}
