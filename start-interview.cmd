@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "runner=python"
set "options="
if exist ".venv\Scripts\python.exe" set "runner=.venv\Scripts\python.exe"
if exist ".venv\Lib\site-packages\uvicorn" if exist "frontend\node_modules\.bin\vite.cmd" set "options=--skip-install"
"%runner%" scripts\dev.py --interview --open-browser %options% %*
if errorlevel 1 pause
