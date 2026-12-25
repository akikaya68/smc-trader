@echo off
rem Lanceur court de l'auto-deploiement (la tache planifiee "SMC Auto-Deploy"
rem appelle ce fichier : schtasks limite /tr a 261 caracteres).
if not exist "%~dp0..\logs" mkdir "%~dp0..\logs"
powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText('%~dp0deploy-latest.ps1'))) -AppDir '%~dp0..' -Auto *> '%~dp0..\logs\auto-deploy.log'"
