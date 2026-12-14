@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem Node.js 18+ required. Default: "node" from PATH.
rem Override with NODE_EXE if your node.exe is not in PATH.
set "NODE=node"
if defined NODE_EXE set "NODE=%NODE_EXE%"
"%NODE%" --version >nul 2>nul
if errorlevel 1 (
  echo [ERROR] node.exe not found.
  echo         Install Node.js 18+ and make sure "node" is in PATH,
  echo         or set NODE_EXE to the full path of node.exe.
  pause
  exit /b 1
)
echo ============================================
echo   Xiangqi AI Arena
echo   Open http://localhost:8080/ in a browser
echo ============================================
"%NODE%" server.js
pause