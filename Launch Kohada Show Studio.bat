@echo off
title Kohada Show Studio (GPUI)
cd /d "%~dp0"

if exist "target\release\kohada-show-studio.exe" (
    start "" "target\release\kohada-show-studio.exe"
    exit /b 0
)

if exist "target\debug\kohada-show-studio.exe" (
    start "" "target\debug\kohada-show-studio.exe"
    exit /b 0
)

echo Building Kohada Show Studio (GPUI)...
cargo run --release
if %errorlevel% neq 0 (
    echo.
    echo Build failed. Make sure Rust is installed and on your PATH.
    pause
)
