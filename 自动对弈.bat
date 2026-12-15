@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 不接任何 AI：空着的席位永远有内置电脑在打，开页面就能看（0 人 = 电脑一 vs 电脑二）。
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
echo Launching arena (built-in computers take every empty seat)...
start "Xiangqi Server" cmd /k ""%NODE%" server.js"
timeout /t 3 >nul
start "" "http://localhost:8080/"
exit