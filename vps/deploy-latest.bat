@echo off
rem ═══════════════════════════════════════════════════════════════
rem  SMC Trader Pro - deploiement : double-clic pour deployer la
rem  derniere version de main (sauvegarde .env, redemarre le pont).
rem  Pour seulement verifier ce qui n est pas deploye :
rem  PowerShell -> .\vps\deploy-latest.ps1 -CheckOnly
rem ═══════════════════════════════════════════════════════════════
chcp 65001 >nul
rem Debloque le script s'il a ete telecharge par le navigateur (marque Internet)
powershell -NoProfile -Command "Unblock-File -Path '%~dp0deploy-latest.ps1' -ErrorAction SilentlyContinue"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy-latest.ps1"
pause
