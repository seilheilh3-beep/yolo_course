@echo off
setlocal
pushd "%~dp0"
if exist "..\.venv\Scripts\python.exe" (
  "..\.venv\Scripts\python.exe" -B view.py --demo %*
  goto done
)
where py.exe >nul 2>&1
if errorlevel 1 goto python
py -3 -B view.py --demo %*
goto done
:python
python -B view.py --demo %*
:done
set "rc=%ERRORLEVEL%"
popd
if not "%rc%"=="0" pause
exit /b %rc%
