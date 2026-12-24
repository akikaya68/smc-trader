@echo off
chcp 65001 >nul
rem ═══════════════════════════════════════════════════════════════
rem  Installe l'auto-demarrage du pont Welltrade : tache planifiee
rem  "SMC Bridge Welltrade" lancee a chaque ouverture de session.
rem  A lancer UNE SEULE FOIS (clic droit -> Executer en tant qu'admin
rem  n'est pas obligatoire, mais recommande).
rem ═══════════════════════════════════════════════════════════════
set "SCRIPT=%~dp0run-bridge.bat"
set "TASK=SMC Bridge Welltrade"

schtasks /delete /tn "%TASK%" /f >nul 2>&1
schtasks /create /tn "%TASK%" /tr "\"%SCRIPT%\"" /sc onlogon /f

if %errorlevel%==0 (
  echo.
  echo  === Auto-demarrage installe ===
  echo  Le pont Welltrade se lancera a chaque ouverture de session
  echo  et redemarrera tout seul s'il s'arrete.
  echo.
  choice /c ON /m "Demarrer le pont maintenant ? [O=Oui / N=Non]"
  if errorlevel 2 goto :end
  start "" "%SCRIPT%"
  echo  Pont demarre.
) else (
  echo.
  echo  Echec de creation de la tache planifiee.
  echo  Relance ce script, ou verifie que tu as les droits sur ce compte.
)
:end
echo.
pause
