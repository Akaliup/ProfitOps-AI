@echo off
setlocal
cd /d "%~dp0"
set "PYTHONUTF8=1"
set "runner=python"
set "options="
if exist ".venv\Scripts\python.exe" set "runner=.venv\Scripts\python.exe"
if exist ".venv\Lib\site-packages\uvicorn" if exist "frontend\node_modules\.bin\vite.cmd" if exist "frontend\node_modules\papaparse" if exist "frontend\node_modules\read-excel-file" set "options=--skip-install"
"%runner%" scripts\dev.py --interview --open-browser %options% %*
if errorlevel 1 pause
