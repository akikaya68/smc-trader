@echo off
rem ═══════════════════════════════════════════════════════════════
rem  SMC Bridge Welltrade - lance cli.py serve et le relance tout
rem  seul s'il s'arrete (crash, MT5 ferme...). Port 8787.
rem ═══════════════════════════════════════════════════════════════
cd /d "%~dp0..\backend"
title SMC Bridge Welltrade (port 8787)
:loop
python cli.py serve
echo.
echo Pont arrete (%date% %time%) - redemarrage dans 5 secondes...
timeout /t 5 /nobreak >nul
goto loop
