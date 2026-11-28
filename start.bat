@echo off
setlocal
chcp 65001 >nul 2>&1
cd /d "%~dp0"
if not exist "%~dp0node_modules\electron\dist\electron.exe" (
    echo [TodoTree] 未找到 Electron 运行时，请先在本目录执行: npm ci
    pause
    exit /b 1
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "."
endlocal
