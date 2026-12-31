@echo off
cd /d "%~dp0"
if not exist "dist\index.html" (
  echo Building Kohada Show Studio UI...
  call npm run build
) else if not exist "dist-electron\main.js" (
  echo Building Kohada Show Studio Electron...
  call npm run build:electron
)
if not exist "node_modules\electron\dist\electron.exe" (
  echo Downloading Electron runtime...
  node node_modules\electron\install.js
)
start "" "node_modules\electron\dist\electron.exe" .
