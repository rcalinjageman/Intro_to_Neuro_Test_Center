@echo off
title Course Self-Test Local Server
echo Starting local server on http://localhost:8080 ...
start "" "http://localhost:8080/studio.html"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\serve.ps1" -Port 8080
pause
