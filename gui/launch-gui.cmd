@echo off
setlocal
cd /d "%~dp0"

where python.exe >nul 2>nul
if errorlevel 1 goto :no_python

rem Resolve the real interpreter (the WindowsApps pythonw alias can be a Store stub).
python.exe -c "import webview, PIL, mutagen" >nul 2>nul
if errorlevel 1 goto :no_deps

set "PYW="
for /f "usebackq delims=" %%I in (`python.exe -c "import pathlib,sys;print(pathlib.Path(sys.executable).with_name('pythonw.exe'))"`) do set "PYW=%%I"

if defined PYW if exist "%PYW%" (
    start "" "%PYW%" "%~dp0app.py"
    exit /b 0
)

rem Fallback: console launcher stays attached if no windowless interpreter exists.
python.exe "%~dp0app.py"
exit /b %errorlevel%

:no_python
echo Python 3 was not found. Install Python 3.10+ and run:
echo     python -m pip install -r requirements.txt
pause
exit /b 1

:no_deps
echo Missing dependencies. In this folder run:
echo     python -m pip install -r requirements.txt
pause
exit /b 1
