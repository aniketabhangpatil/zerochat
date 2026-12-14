@echo off
title GhostChat launcher
cd /d "%~dp0"
if not exist "server\.env" (
  echo Missing server\.env. Copy server\.env.example to server\.env and configure MySQL first.
  pause
  exit /b 1
)
if not exist "server\node_modules" call npm install --prefix server
if errorlevel 1 pause & exit /b 1
if not exist "client\node_modules" call npm install --prefix client
if errorlevel 1 pause & exit /b 1
start "GhostChat Backend" cmd /k "cd /d ""%~dp0server"" && npm run dev"
start "GhostChat Frontend" cmd /k "cd /d ""%~dp0client"" && npm run dev"
echo GhostChat is starting. Open http://localhost:5173
