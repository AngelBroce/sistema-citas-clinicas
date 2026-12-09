@echo off
title MedPulse - Puente WhatsApp QR (Supabase en Vivo)
chcp 65001 >nul
cls

echo ====================================================================
echo   MedPulse - Puente WhatsApp Baileys (Conectado a Supabase)
echo ====================================================================
echo.

where node >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo [ERROR] Node.js no esta instalado o no se encuentra en el PATH.
    pause
    exit /b 1
)

cd /d "%~dp0backend"
if %ERRORLEVEL% neq 0 (
    echo [ERROR] No se encontro la carpeta backend.
    pause
    exit /b 1
)

if not exist "dist\server.js" (
    echo Compilando backend...
    call npm.cmd run build
    if %ERRORLEVEL% neq 0 (
        echo [ERROR] No se pudo compilar el backend.
        pause
        exit /b 1
    )
)

netstat -ano | findstr ":4000 " | findstr "LISTENING" >nul 2>&1
if %ERRORLEVEL% equ 0 (
    echo [INFO] El servidor ya estaba activo en http://localhost:4000
    echo Abriendo consola QR en tu navegador...
    start "" "http://localhost:4000/api/whatsapp/qr-view"
    pause
    exit /b 0
)

echo [INFO] Iniciando servidor local en http://localhost:4000...
echo [INFO] La consola QR se abrira automaticamente en unos segundos.
echo [TIP] Para detener el puente al terminar, cierra esta ventana.
echo.

start "" /b cmd /c "timeout /t 3 /nobreak >nul && start "" http://localhost:4000/api/whatsapp/qr-view"
node dist\server.js

echo.
echo [AVISO] El servidor se ha detenido.
pause
