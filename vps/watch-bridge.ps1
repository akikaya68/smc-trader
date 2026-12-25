# ═══════════════════════════════════════════════════════════════════
#  SMC Trader Pro - watchdog du pont Welltrade (point 4/6)
#
#  Verifie http://127.0.0.1:<Port>/api/health. Si le pont ne repond
#  pas : relance la tache planifiee "SMC Bridge Welltrade" puis
#  revérifie. Une execution = une verification (la tache planifiee
#  installee par install-watchdog.bat l'appelle toutes les 5 minutes).
#
#  Manuel (PowerShell) :
#    powershell -NoProfile -ExecutionPolicy Bypass -File vps\watch-bridge.ps1
#    powershell ... -File vps\watch-bridge.ps1 -FixOnly $false -Verbose
# ═══════════════════════════════════════════════════════════════════
param(
  [int]$Port = 8787,
  [string]$TaskName = 'SMC Bridge Welltrade',
  [int]$TimeoutSec = 5
)

$ErrorActionPreference = 'SilentlyContinue'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$appDir = Split-Path -Parent $here
$logDir = Join-Path $appDir 'logs'
if (-not (Test-Path $logDir)) { New-Item -ItemType Directory -Path $logDir | Out-Null }
$log = Join-Path $logDir 'watch-bridge.log'

function Write-Log($msg) {
  $line = ('[{0}] {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $msg)
  Add-Content -Path $log -Value $line
  Write-Host $line
}

# Le proxy Tailscale (pont accessible depuis le telephone) se perd apres un
# redemarrage du VPS ou un "tailscale up" : on le verifie et on le relance.
function Ensure-TailscaleServe {
  $ts = Get-Command tailscale -ErrorAction SilentlyContinue
  if (-not $ts) { Write-Log 'Tailscale non installe - pont telephone indisponible (optionnel).'; return }
  $st = (& tailscale serve status 2>&1 | Out-String)
  if ($st -match ':8787') { return }
  Write-Log 'tailscale serve inactif - reconfiguration du proxy 8787...'
  $null = (& tailscale serve --bg 8787 2>&1 | Out-String)
  $st2 = (& tailscale serve status 2>&1 | Out-String)
  if ($st2 -match ':8787') { Write-Log 'tailscale serve reconfigure. OK.' }
  else { Write-Log 'ALERTE : tailscale serve n a pas pu etre reconfigure (lancer manuellement : tailscale serve --bg 8787).' }
}

$health = "http://127.0.0.1:$Port/api/health"
$ok = $false
try {
  $r = Invoke-WebRequest -Uri $health -UseBasicParsing -TimeoutSec $TimeoutSec
  if ($r.StatusCode -eq 200) { $ok = $true }
} catch { $ok = $false }

if ($ok) {
  Write-Log 'Pont en ligne - rien a faire.'
  Ensure-TailscaleServe
  exit 0
}

Write-Log "Pont injoignable ($health) - relance de la tache planifiee '$TaskName'..."
$task = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
if ($task) {
  Start-ScheduledTask -TaskName $TaskName
  Start-Sleep -Seconds 12
  $ok2 = $false
  try {
    $r2 = Invoke-WebRequest -Uri $health -UseBasicParsing -TimeoutSec $TimeoutSec
    $ok2 = ($r2.StatusCode -eq 200)
  } catch { $ok2 = $false }
  if ($ok2) { Write-Log 'Pont relance et en ligne. OK.'; Ensure-TailscaleServe }
  else { Write-Log 'ALERTE : relance faite mais le pont ne repond toujours pas (MT5 ferme ? Python absent ?). Voir la fenetre du pont.' }
} else {
  Write-Log "ALERTE : tache planifiee '$TaskName' introuvable - lance vps\install-autostart.bat une fois."
  exit 1
}
