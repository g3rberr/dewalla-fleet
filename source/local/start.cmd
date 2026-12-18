@echo off
setlocal
chcp 65001 >nul
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Установите Node.js 22 или новее с https://nodejs.org/
  pause
  exit /b 1
)
set "helper=%~dp0source\local\start.cjs"
if not exist "%helper%" set "helper=%~dp0start.cjs"
if not exist "%helper%" (
  echo Распакуйте архив целиком, сохранив структуру папок.
  pause
  exit /b 1
)
node.exe "%helper%" %*
if errorlevel 1 (
  pause
  exit /b 1
)
