@echo off
setlocal
cd /d "%~dp0"
echo === SMC TRADER PRO - Mise a jour + demarrage du pont ===
echo.

set ZIP=%TEMP%\smc-trader-main.zip
set TMPD=%TEMP%\smc-trader-main

echo [1/4] Telechargement de la derniere version...
powershell -NoProfile -Command "[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri 'https://github.com/akikaya68/smc-trader/archive/refs/heads/main.zip' -OutFile '%ZIP%'"
if errorlevel 1 (
    echo ERREUR : telechargement impossible. Verifie la connexion internet.
    pause
    exit /b 1
)

if exist "%TMPD%" rmdir /s /q "%TMPD%"
powershell -NoProfile -Command "Expand-Archive -Force '%ZIP%' '%TMPD%'"
if errorlevel 1 (
    echo ERREUR : extraction impossible.
    pause
    exit /b 1
)

echo [2/4] Remplacement du dossier backend (l'ancien est garde en backend-old)...
if exist backend ren backend backend-old
if exist backend-old rmdir /s /q backend-old 2>nul
xcopy /e /i /q /y "%TMPD%\smc-trader-main\backend" backend >nul
if errorlevel 1 (
    echo ERREUR : copie impossible.
    pause
    exit /b 1
)

echo [3/4] Cle FRED...
set "FKEY="
set /p FKEY=Colle ta cle FRED puis Entree (ou juste Entree si deja installee) :
if not "%FKEY%"=="" setx FRED_API_KEY "%FKEY%" >nul
if not "%FKEY%"=="" set FRED_API_KEY=%FKEY%

echo [4/4] Demarrage du pont dans une nouvelle fenetre...
start "Pont SMC Trader" cmd /k "cd /d "%~dp0backend" && python cli.py serve"
echo.
echo Termine ! Le pont tourne dans la nouvelle fenetre noire.
echo Test : ouvre http://127.0.0.1:8787/api/health dans le navigateur du VPS.
echo (L'ancienne version est dans backend-old - tu peux la supprimer plus tard.)
pause
