@echo off
chcp 65001 >nul
cd /d "%~dp0"
rem 不接任何 AI：服务端自带引擎把两个席位都下起来，只需要 node server.js 一个进程。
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
echo Launching server + built-in auto play...
start "Xiangqi Server" cmd /k ""%NODE%" server.js"
timeout /t 3 >nul
start "" "http://localhost:8080/?demo=1"
exit