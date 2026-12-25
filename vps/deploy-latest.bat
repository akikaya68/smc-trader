@echo off
chcp 65001 >nul
rem ═══════════════════════════════════════════════════════════════
rem  SMC Trader Pro - deploiement : double-clic pour deployer la
rem  derniere version de main (sauvegarde .env, redemarre le pont).
rem  Pour seulement verifier ce qui n est pas deploye :
rem  PowerShell -> .\vps\deploy-latest.ps1 -CheckOnly
rem ═══════════════════════════════════════════════════════════════
rem  Contourne ExecutionPolicy (meme imposee par GPO) : le script est
rem  lu en texte puis execute en scriptblock — jamais bloque.
powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText('%~dp0deploy-latest.ps1'))) -AppDir '%~dp0..'"
pause
