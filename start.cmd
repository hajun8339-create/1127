@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "PATH=%LOCALAPPDATA%\Programs\NodeJS\node-v26.13.1-win-x64;%PATH%"
call npm start
pause
