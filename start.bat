@echo off
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
    echo [Ошибка] Node.js не найден в PATH.
    echo Установите Node.js с сайта https://nodejs.org/ и повторите попытку.
    pause
    exit /b 1
)

echo Запуск Twitch-бота для розыгрышей...
start "" /b cmd /c "timeout /t 1 /nobreak >nul & start http://127.0.0.1:3737/"
node src/server.js
pause
