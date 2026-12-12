@echo off
cd /d "%~dp0"
:loop
node src\server.mjs
echo Server stopped, restarting in 3s...
timeout /t 3 >nul
goto loop
