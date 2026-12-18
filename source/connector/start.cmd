@echo off
setlocal
chcp 65001 >nul
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Установите Node.js 22 или новее с https://nodejs.org/
  pause
  exit /b 1
)
node.exe "%~dp0start.mjs"
if errorlevel 1 pause
