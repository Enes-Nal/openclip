@echo off
rem Double-click to launch OpenClip: starts the frontend in the background and
rem opens the native app window. Closes itself immediately.
start "" /min powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0launch-openclip.ps1"
