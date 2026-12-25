@echo off
rem Installe l'auto-deploiement : tache planifiee "SMC Auto-Deploy" qui,
rem chaque matin a 07h03, recupere main depuis GitHub et le deploie toute
rem seule (journal : logs\auto-deploy.log). A lancer UNE SEULE FOIS.
set "LAUNCHER=%~dp0auto-deploy.bat"
set "TASK=SMC Auto-Deploy"

if not exist "%LAUNCHER%" (
  echo ERREUR : %LAUNCHER% introuvable.
  pause
  exit /b 1
)

schtasks /delete /tn "%TASK%" /f >nul 2>&1
schtasks /create /tn "%TASK%" /tr "\"%LAUNCHER%\"" /sc daily /st 07:03 /f

if %errorlevel%==0 (
  echo.
  echo  === Auto-deploiement installe ===
  echo  Chaque matin a 07h03, la derniere version de main est deployee
  echo  toute seule. Journal : logs\auto-deploy.log
  echo.
  choice /c ON /m "Deployer la derniere version maintenant ? [O=Oui / N=Non]"
  if errorlevel 2 goto :end
  schtasks /run /tn "%TASK%"
) else (
  echo.
  echo  Echec de creation de la tache planifiee.
)
:end
echo.
pause
