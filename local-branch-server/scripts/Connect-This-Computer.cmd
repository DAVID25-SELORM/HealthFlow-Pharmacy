@echo off
rem Double-click this on the computer you are connecting. It asks Windows for administrator rights, runs the
rem HealthFlow setup, and keeps the window open so that any error can be read.
title HealthFlow - Connect This Computer
if not exist "%~dp0install-workstation-trust.ps1" (
  echo Extract the ZIP first: right-click it, choose Extract All, then open the extracted folder.
  pause
  exit /b 1
)
fltmc >nul 2>&1
if errorlevel 1 (
  echo Asking Windows for administrator rights. Choose Yes.
  set "HF_SELF=%~f0"
  powershell -NoProfile -Command "Start-Process -FilePath $env:HF_SELF -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-workstation-trust.ps1" -BundleRoot "%~dp0."
if errorlevel 1 (
  echo.
  echo NOT CONNECTED. Take a photo of the red message above and send it to your HealthFlow support.
) else (
  echo.
  echo Connected. Open HealthFlow from the "HealthFlow Offline POS" shortcut on the desktop.
)
pause
