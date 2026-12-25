@echo off
chcp 65001 >nul
rem ═══════════════════════════════════════════════════════════════
rem  Installe l'auto-deploiement : tache planifiee "SMC Auto-Deploy"
rem  qui, chaque matin, recupere main depuis GitHub et la deployer
rem  toute seule (aucune question, journal dans logs\auto-deploy.log).
rem  A lancer UNE SEULE FOIS, apres deploy-latest.bat.
rem ═══════════════════════════════════════════════════════════════
set "SCRIPT=%~dp0deploy-latest.ps1"
set "APPDIR=%~dp0.."
set "LOGDIR=%~dp0..\logs"
set "LOG=%~dp0..\logs\auto-deploy.log"
set "TASK=SMC Auto-Deploy"

if not exist "%SCRIPT%" (
  echo ERREUR : %SCRIPT% introuvable.
  pause
  exit /b 1
)

schtasks /delete /tn "%TASK%" /f >nul 2>&1
schtasks /create /tn "%TASK%" /tr "powershell -NoProfile -ExecutionPolicy Bypass -Command \"New-Item -ItemType Directory -Force -Path '%LOGDIR%' | Out-Null; & ([scriptblock]::Create([IO.File]::ReadAllText('%SCRIPT%'))) -AppDir '%APPDIR%' -Auto *> '%LOG%'\"" /sc daily /st 07:03 /f

if %errorlevel%==0 (
  echo.
  echo  === Auto-deploiement installe ===
  echo  Chaque matin a 07h03, la derniere version de main est deployee
  echo  toute seule. Journal : logs\auto-deploy.log
  echo  Les sauvegardes (.env, backend\data) et le redemarrage du pont
  echo  suivent le meme chemin que deploy-latest.bat.
  echo.
  choice /c ON /m "Deployer la derniere version maintenant ? [O=Oui / N=Non]"
  if errorlevel 2 goto :end
  powershell -NoProfile -ExecutionPolicy Bypass -Command "New-Item -ItemType Directory -Force -Path '%LOGDIR%' | Out-Null; & ([scriptblock]::Create([IO.File]::ReadAllText('%SCRIPT%'))) -AppDir '%APPDIR%' -Auto"
) else (
  echo.
  echo  Echec de creation de la tache planifiee.
)
:end
echo.
pause
