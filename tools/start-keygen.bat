@echo off
cd /d "%~dp0.."
call ".\node_modules\.bin\electron.cmd" "tools\keygen-app.js"
