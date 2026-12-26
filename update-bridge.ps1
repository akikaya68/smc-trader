# =============================================================
#  SMC TRADER PRO - Mise a jour + demarrage du pont (VPS Windows)
#  Usage : powershell -ExecutionPolicy Bypass -File .\update-bridge.ps1
# =============================================================
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host ''
Write-Host '=== [1/4] Telechargement de la derniere version...'
$zip = Join-Path $env:TEMP 'smc-trader-main.zip'
$tmp = Join-Path $env:TEMP 'smc-trader-main'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -Uri 'https://github.com/akikaya68/smc-trader/archive/refs/heads/main.zip' -OutFile $zip
if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
Expand-Archive -Force $zip $tmp

Write-Host '=== [2/4] Remplacement du dossier backend (ancien garde en backend-old)...'
if (Test-Path 'backend-old') { Remove-Item -Recurse -Force 'backend-old' }
if (Test-Path 'backend') { Rename-Item 'backend' 'backend-old' }
Copy-Item -Recurse -Force (Join-Path $tmp 'smc-trader-main\backend') 'backend'

Write-Host '=== [3/4] Cle FRED...'
$key = Read-Host 'Colle ta cle FRED puis Entree (ou juste Entree si deja installee)'
if ($key) {
    setx FRED_API_KEY $key | Out-Null
    $env:FRED_API_KEY = $key
    Write-Host 'Cle FRED installee de facon permanente sur ce VPS.'
}

Write-Host '=== [4/4] Demarrage du pont dans une nouvelle fenetre...'
Start-Process -WorkingDirectory (Join-Path $root 'backend') -FilePath 'python' -ArgumentList 'cli.py','serve'

Write-Host ''
Write-Host 'Termine ! Le pont tourne dans la nouvelle fenetre noire.'
Write-Host 'Test : ouvre http://127.0.0.1:8787/api/health dans le navigateur du VPS.'
Write-Host '(L''ancienne version est dans backend-old - tu peux la supprimer plus tard.)'
