@echo off
rem ═══════════════════════════════════════════════════════════════
rem  SMC Trader Pro - deploiement : double-clic pour deployer la
rem  derniere version de main (sauvegarde .env, redemarre le pont).
rem  Pour seulement verifier ce qui n est pas deploye :
rem  PowerShell -> .\vps\deploy-latest.ps1 -CheckOnly
rem ═══════════════════════════════════════════════════════════════
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0deploy-latest.ps1"
pause
