# ═══════════════════════════════════════════════════════════════════
#  SMC Trader Pro - deploiement VPS (ZIP de main) + audit des versions
#
#  Usage (PowerShell, dans le dossier de l'application sur le VPS) :
#    .\vps\deploy-latest.ps1 -CheckOnly        # verifie seulement ce qui
#                                              # est / n'est pas deploye
#    .\vps\deploy-latest.ps1                   # telecharge main, deploie,
#                                              # sauvegarde .env, redemarre
#                                              # le pont
#    .\vps\deploy-latest.ps1 -ZipPath C:\temp\smc-trader-main.zip
#                                              # deploie un ZIP local
# ═══════════════════════════════════════════════════════════════════
param(
  [switch]$CheckOnly,
  [switch]$Auto,
  [string]$ZipPath = '',
  [string]$RepoZipUrl = 'https://github.com/akikaya68/smc-trader/archive/refs/heads/main.zip',
  [string]$AppDir = ''
)

$ErrorActionPreference = 'Stop'

# PS 5.1 : TLS 1.2 obligatoire pour GitHub (sinon connexion fermee).
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { }

# Detection robuste : lecture directe du fichier (insensible a l'encodage
# et aux quirk de Select-String sur PS 5.1, qui rate certains marqueurs).
function Test-Marker([string]$File, [string]$Marker) {
  if (-not (Test-Path $File)) { return $false }
  try {
    $t = [IO.File]::ReadAllText($File)
    return ($t.IndexOf($Marker, [System.StringComparison]::Ordinal) -ge 0)
  } catch { return $false }
}

if (-not $AppDir) {
  $AppDir = Split-Path -Parent $PSScriptRoot
}
if (-not (Test-Path (Join-Path $AppDir 'index.html'))) {
  Write-Host "ERREUR : index.html introuvable dans $AppDir" -ForegroundColor Red
  Write-Host 'Lance le script depuis le dossier vps\ de l application, ou passe -AppDir <chemin>.'
  exit 1
}

# Un marqueur par version fusionnee dans main : present = deploye.
$versions = @(
  @{ Pr = '#62-65'; Nom = 'Theme Obsidian + SW v7 + verrou Reglages'; File = 'index.html';        Marker = '[SMC] build Obsidian' },
  @{ Pr = '#68';     Nom = 'Reglages graves (pont + Telegram) + export/import'; File = 'index.html'; Marker = 'TG_DEFAULT_CHAT_ID' },
  @{ Pr = '#69';     Nom = 'UI focus (bandeau systeme, chiffres de survie...)'; File = 'index.html'; Marker = 'id="sys-status"' },
  @{ Pr = '#70';     Nom = 'Remplacement des setups (pair + style)';   File = 'index.html';          Marker = 'setupStillPertinent' },
  @{ Pr = '#71';     Nom = 'Invalidation SMC (CHoCH, OB/FVG mitige)';  File = 'smc-levels.js';       Marker = 'smcInvalidation' },
  @{ Pr = '#72';     Nom = 'Dataset : gel incremental (reprise la ou il s est arrete)'; File = 'smc-dataset.js'; Marker = 'resumed = true' },
  @{ Pr = '#73';     Nom = 'Supabase : jeu de bougies fige (frozen_series)'; File = 'smc-walkforward.js'; Marker = 'frozen_series' },
  @{ Pr = '#74';     Nom = 'Supabase : synchronisation automatique + restauration auto'; File = 'smc-walkforward.js'; Marker = 'SMC_CLOUD_DATASET.push(changed)' },
  @{ Pr = '#76';     Nom = 'WF : verdicts atteignables + dates fenetres corrigees'; File = 'smc-walkforward.js'; Marker = 'wf-minoos' },
  @{ Pr = '#79';     Nom = 'Theme Obsidian unique + diagnostics 0 trade WF'; File = 'smc-walkforward.js'; Marker = 'gateLine' },
  @{ Pr = '#81';     Nom = 'Bougies : telechargement automatique + sync Supabase'; File = 'smc-autodl.js'; Marker = 'SMC_AUTODL' },
  @{ Pr = '#83';     Nom = 'Auto-download : periode libre (smc-period.js)'; File = 'smc-autodl.js'; Marker = 'adl-period' },
  @{ Pr = '#84';     Nom = 'Bougies : stockage IndexedDB (fin du stockage local sature)'; File = 'smc-dataset.js'; Marker = 'IndexedDB' },
  @{ Pr = '#87';     Nom = 'Pont : URL Tailscale + deux boutons + bascule automatique'; File = 'index.html'; Marker = 'wtCandidates' },
  @{ Pr = '#88';     Nom = 'Journal + reglages synchronises automatiquement (device_settings)'; File = 'index.html'; Marker = 'device_settings' },
  @{ Pr = '#89';     Nom = 'Mise a jour de l app detectee toute seule (toast + reload)'; File = 'index.html'; Marker = 'swVersionCheck' },
  @{ Pr = '#90';     Nom = 'VPS : watchdog du pont (verification + relance toutes les 5 min)'; File = 'vps/watch-bridge.ps1'; Marker = 'watch-bridge.log' },
  @{ Pr = '#96';     Nom = 'Pont telephone : tailscale serve reveille automatiquement'; File = 'vps/watch-bridge.ps1'; Marker = 'Ensure-TailscaleServe' },
  @{ Pr = '#97';     Nom = 'Auto-deploiement quotidien (tache SMC Auto-Deploy, mode -Auto)'; File = 'vps/deploy-latest.ps1'; Marker = '[switch]$Auto' },
  @{ Pr = '#91';     Nom = 'Sauvegarde anti-purge locale (IndexedDB, sans cloud)'; File = 'smc-backup.js'; Marker = 'SMC_BACKUP' },
  @{ Pr = '#92';     Nom = 'Stats recalculees en tache de fond (cache + rendu instantane)'; File = 'index.html'; Marker = 'stScheduleBg' }
)

function Get-VersionState {
  $out = @()
  foreach ($v in $versions) {
    $f = Join-Path $AppDir $v.File
    $ok = Test-Marker $f $v.Marker
    $out += [pscustomobject]@{ Pr = $v.Pr; Nom = $v.Nom; Deploye = $ok }
  }
  return $out
}

function Show-State($title, $state) {
  Write-Host ''
  Write-Host "=== $title ===" -ForegroundColor Cyan
  foreach ($s in $state) {
    if ($s.Deploye) {
      Write-Host ("  [OK]   {0,-7} {1}" -f $s.Pr, $s.Nom) -ForegroundColor Green
    } else {
      Write-Host ("  [MANQUE] {0,-7} {1}" -f $s.Pr, $s.Nom) -ForegroundColor Red
    }
  }
  $missing = ($state | Where-Object { -not $_.Deploye }).Count
  Write-Host ''
  if ($missing -eq 0) { Write-Host 'Tout est deploye.' -ForegroundColor Green }
  else { Write-Host "$missing version(s) NON deployee(s)." -ForegroundColor Yellow }
}

$state = Get-VersionState
Show-State 'Etat actuel du VPS' $state

if ($CheckOnly) {
  Write-Host ''
  Write-Host 'Rappel : la table frozen_series doit exister dans Supabase'
  Write-Host '(SQL Editor : contenu de supabase\frozen-series.sql, une seule fois).'
  exit 0
}

if ($Auto) {
  Write-Host 'Mode automatique (tache planifiee) : aucune question posée.'
} elseif (-not $state.Deploye -contains $false) {
  $rep = Read-Host 'Tout semble deja deploye. Re-deployer quand meme ? (o/N)'
  if ($rep -ne 'o') { exit 0 }
} else {
  $rep = Read-Host 'Deployer la derniere version de main maintenant ? (O/n)'
  if ($rep -eq 'n') { exit 0 }
}

# ── 1. Telechargement (ou ZIP local) ────────────────────────────────
$tmp = Join-Path $env:TEMP ('smc-deploy-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
New-Item -ItemType Directory -Path $tmp | Out-Null
$zip = ''
if ($ZipPath) {
  if (-not (Test-Path $ZipPath)) { Write-Host "ERREUR : ZIP introuvable : $ZipPath" -ForegroundColor Red; exit 1 }
  $zip = $ZipPath
  Write-Host "ZIP local : $zip"
} else {
  $zip = Join-Path $tmp 'main.zip'
  Write-Host "Telechargement de main depuis GitHub..."
  Invoke-WebRequest -Uri $RepoZipUrl -OutFile $zip -UseBasicParsing
}

# ── 2. Sauvegardes (.env + donnees backend) ─────────────────────────
$envFile = Join-Path $AppDir '.env'
$envBak = ''
if (Test-Path $envFile) {
  $envBak = Join-Path $tmp '.env'
  Copy-Item $envFile $envBak
  Write-Host '.env sauvegarde.'
}
$dataDir = Join-Path $AppDir 'backend\data'
$dataBak = ''
if (Test-Path $dataDir) {
  $dataBak = Join-Path $tmp 'data'
  Copy-Item $dataDir $dataBak -Recurse
  Write-Host 'backend\data sauvegarde.'
}

# ── 3. Extraction ───────────────────────────────────────────────────
Write-Host 'Extraction du ZIP...'
Expand-Archive -Path $zip -DestinationPath $tmp -Force
$src = Get-ChildItem $tmp -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'index.html') } | Select-Object -First 1
if (-not $src) { Write-Host 'ERREUR : index.html absent du ZIP.' -ForegroundColor Red; exit 1 }
$srcDir = $src.FullName

# ── 4. Arret du pont (port 8787) ────────────────────────────────────
Write-Host 'Arret du pont Welltrade (port 8787)...'
Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue |
  ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }

# ── 5. Copie des nouveaux fichiers ──────────────────────────────────
Write-Host "Copie vers $AppDir..."
Copy-Item (Join-Path $srcDir '*') $AppDir -Recurse -Force

# ── 6. Restauration des sauvegardes ─────────────────────────────────
if ($envBak) {
  Copy-Item $envBak $envFile -Force
  Write-Host '.env restaure (jamais ecrase par le ZIP).'
}
if ($dataBak) {
  Copy-Item (Join-Path $dataBak '*') $dataDir -Recurse -Force
  Write-Host 'backend\data restaure.'
}

# ── 6bis. Auto-correction : si un marqueur manque encore (fichier
#          verrouille, copie partielle), re-telechargement direct du
#          fichier depuis GitHub et nouvelle verification.
$rawBase = 'https://raw.githubusercontent.com/akikaya68/smc-trader/main/'
foreach ($v in $versions) {
  $f = Join-Path $AppDir $v.File
  if (Test-Marker $f $v.Marker) { continue }
  try {
    Invoke-WebRequest -Uri ($rawBase + $v.File) -OutFile $f -UseBasicParsing
    Write-Host ("Auto-correction : " + $v.File + " re-telecharge depuis GitHub (marqueur " + $v.Pr + " manquant).") -ForegroundColor Yellow
    if (-not (Test-Marker $f $v.Marker)) {
      $fi = Get-Item $f
      Write-Host ("  DIAGNOSTIC : " + $f + " — " + $fi.Length + " octets, modifie " + $fi.LastWriteTime + " — marqueur " + $v.Pr + " toujours absent apres re-telechargement.") -ForegroundColor Red
    }
  } catch {
    Write-Host ("Auto-correction impossible pour " + $v.File + " : " + $_.Exception.Message) -ForegroundColor Yellow
  }
}

# ── 7. Redemarrage du pont ──────────────────────────────────────────
$task = Get-ScheduledTask -TaskName 'SMC Bridge Welltrade' -ErrorAction SilentlyContinue
if ($task) {
  Start-ScheduledTask -TaskName 'SMC Bridge Welltrade'
  Write-Host 'Pont relance via la tache planifiee.'
} else {
  Start-Process -FilePath (Join-Path $AppDir 'vps\run-bridge.bat') -WindowStyle Minimized
  Write-Host 'Pont relance via run-bridge.bat (tache planifiee absente : lance vps\install-autostart.bat).'
}

# ── 8. Verification sante + etat final ──────────────────────────────
$ok = $false
foreach ($i in 1..10) {
  Start-Sleep -Seconds 2
  try {
    $h = Invoke-RestMethod 'http://127.0.0.1:8787/api/health' -TimeoutSec 3
    Write-Host ("Pont en ligne : " + ($h | ConvertTo-Json -Compress)) -ForegroundColor Green
    $ok = $true
    break
  } catch { }
}
if (-not $ok) {
  Write-Host 'ATTENTION : le pont ne repond pas encore (MT5 ouvert ? reessaie dans 30 s :' -ForegroundColor Yellow
  Write-Host '  Invoke-RestMethod "http://127.0.0.1:8787/api/health")' -ForegroundColor Yellow
}

$state = Get-VersionState
Show-State 'Etat apres deploiement' $state

Write-Host ''
Write-Host 'Reste a faire (cote navigateur, une seule fois) :' -ForegroundColor Cyan
Write-Host ' 1. SQL Editor Supabase : executer supabase\frozen-series.sql (si pas deja fait).'
Write-Host ' 2. F12 -> Application -> Service Workers -> Unregister + Clear site data.'
Write-Host " 3. Le .env d'origine et backend\data sont conserves."
