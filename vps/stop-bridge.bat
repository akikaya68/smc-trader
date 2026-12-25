@echo off
chcp 65001 >nul
rem ===============================================================
rem  Arrete le pont Welltrade (processus a l'ecoute du port 8787).
rem ===============================================================
set "FOUND=0"
for /f "tokens=5" %%a in ('netstat -aon ^| findstr :8787 ^| findstr LISTENING') do (
  set "FOUND=1"
  taskkill /f /pid %%a >nul 2>&1
)
if "%FOUND%"=="1" (echo  Pont arrete.) else (echo  Aucun pont actif sur le port 8787.)
pause
