@echo off
chcp 65001 >nul
rem ═══════════════════════════════════════════════════════════════
rem  Installe le watchdog du pont Welltrade (point 4/6) : tache
rem  planifiee "SMC Bridge Watchdog" qui verifie toutes les 5 minutes
rem  que le pont repond, et le relance sinon. A lancer UNE SEULE FOIS.
rem ═══════════════════════════════════════════════════════════════
set "SCRIPT=%~dp0watch-bridge.ps1"
set "TASK=SMC Bridge Watchdog"

if not exist "%SCRIPT%" (
  echo ERREUR : %SCRIPT% introuvable. Deploie d'abord la derniere version ^(deploy-latest.bat^).
  pause
  exit /b 1
)

schtasks /delete /tn "%TASK%" /f >nul 2>&1
schtasks /create /tn "%TASK%" /tr "powershell -NoProfile -ExecutionPolicy Bypass -Command \"& ([scriptblock]::Create([IO.File]::ReadAllText('%SCRIPT%')))\"" /sc minute /mo 5 /f

if %errorlevel%==0 (
  echo.
  echo  === Watchdog installe ===
  echo  Toutes les 5 minutes, le pont est verifie ; s'il ne repond pas,
  echo  il est relance automatiquement. Journal : logs\watch-bridge.log
  echo.
  choice /c ON /m "Verifier le pont maintenant ? [O=Oui / N=Non]"
  if errorlevel 2 goto :end
  powershell -NoProfile -ExecutionPolicy Bypass -Command "& ([scriptblock]::Create([IO.File]::ReadAllText('%SCRIPT%')))"
) else (
  echo.
  echo  Echec de creation de la tache planifiee.
)
:end
echo.
pause
