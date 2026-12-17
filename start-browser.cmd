@echo off
cd /d "%~dp0"
rem Browser-mode launcher for development: starts Node and opens the default browser.
node server.mjs --open
if errorlevel 1 pause
