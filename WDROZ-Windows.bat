@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist "scripts\wdroz.mjs" (
  echo Najpierw rozpakuj caly plik ZIP: prawy przycisk myszy, Wyodrebnij wszystkie.
  pause
  exit /b 1
)
where node >nul 2>nul
if errorlevel 1 (
  echo Brakuje programu Node.js. Otwieram strone: pobierz wersje LTS, zainstaluj i uruchom ten plik ponownie.
  start "" https://nodejs.org
  pause
  exit /b 1
)
node "scripts\wdroz.mjs"
pause
