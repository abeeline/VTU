@echo off
setlocal
title VTU Android Agent Console
color 0b

set "BASE_DIR=%~dp0"
set "NODE_EXE=%BASE_DIR%runtime\node.exe"
set "APP_ENTRY=%BASE_DIR%app\dist\bundle.cjs"
set "ADB_CONFIG=%BASE_DIR%adb-path.txt"
set "PORTABLE_ADB_DIR=%BASE_DIR%platform-tools"
set "ADB_EXE="
set "ADB_SOURCE="
set "PLATFORM_TOOLS_ZIP=%BASE_DIR%.cache\platform-tools-latest-windows.zip"
set "STATIC_DIR=%BASE_DIR%static"

echo ==========================================================
echo       VTU Android Agent Console - Portable Launcher
echo ==========================================================
echo.

if not exist "%NODE_EXE%" (
  echo [ERROR] Portable Node.js runtime not found:
  echo         %NODE_EXE%
  pause
  exit /b 1
)

"%NODE_EXE%" -e "const [major,minor]=process.versions.node.split('.').map(Number);process.exit(major>22||(major===22&&minor>=12)?0:1)"
if errorlevel 1 (
  echo [ERROR] Node.js 22.12 or newer is required by Agent Device.
  echo         Current portable runtime:
  "%NODE_EXE%" --version
  pause
  exit /b 1
)

if not exist "%APP_ENTRY%" (
  echo [ERROR] Playground server bundle not found:
  echo         %APP_ENTRY%
  pause
  exit /b 1
)

if not exist "%STATIC_DIR%\index.html" (
  echo [ERROR] Playground static assets not found:
  echo         %STATIC_DIR%\index.html
  pause
  exit /b 1
)

pushd "%BASE_DIR%"
if exist "%ADB_CONFIG%" (
  for /f "usebackq eol=# delims=" %%A in ("%ADB_CONFIG%") do (
    if not defined ADB_EXE (
      set "ADB_EXE=%%~fA"
      set "ADB_SOURCE=adb-path.txt"
    )
  )
)
popd

if not defined ADB_EXE if defined MIDSCENE_ADB_PATH (
  set "ADB_EXE=%MIDSCENE_ADB_PATH%"
  set "ADB_SOURCE=MIDSCENE_ADB_PATH"
)

if defined ADB_EXE (
  if not exist "%ADB_EXE%" (
    echo [ERROR] Configured ADB executable was not found:
    echo         %ADB_EXE%
    echo         Source: %ADB_SOURCE%
    pause
    exit /b 1
  )
) else (
  for /f "delims=" %%A in ('where adb.exe 2^>nul') do (
    if not defined ADB_EXE (
      set "ADB_EXE=%%A"
      set "ADB_SOURCE=system PATH"
    )
  )
)

if not defined ADB_EXE (
  if exist "%PORTABLE_ADB_DIR%\adb.exe" (
    set "ADB_EXE=%PORTABLE_ADB_DIR%\adb.exe"
    set "ADB_SOURCE=portable platform-tools"
  ) else (
    echo [INFO] ADB was not found in adb-path.txt, MIDSCENE_ADB_PATH, or system PATH.
    echo [INFO] Installing Android platform-tools automatically...
    echo [INFO] Target: %PORTABLE_ADB_DIR%
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; New-Item -ItemType Directory -Force -Path '%BASE_DIR%.cache' | Out-Null; Invoke-WebRequest -Uri 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip' -OutFile '%PLATFORM_TOOLS_ZIP%'; if (Test-Path '%PORTABLE_ADB_DIR%') { Remove-Item -Recurse -Force '%PORTABLE_ADB_DIR%' }; Expand-Archive -Force '%PLATFORM_TOOLS_ZIP%' -DestinationPath '%BASE_DIR%'"
    if errorlevel 1 (
      echo [ERROR] Failed to install Android platform-tools automatically.
      echo         Configure the approved adb.exe in adb-path.txt and run again.
      pause
      exit /b 1
    )
    if not exist "%PORTABLE_ADB_DIR%\adb.exe" (
      echo [ERROR] Android platform-tools installation finished, but adb.exe was not found:
      echo         %PORTABLE_ADB_DIR%\adb.exe
      pause
      exit /b 1
    )
    set "ADB_EXE=%PORTABLE_ADB_DIR%\adb.exe"
    set "ADB_SOURCE=downloaded platform-tools"
  )
)

for %%A in ("%ADB_EXE%") do set "ADB_DIR=%%~dpA"
set "MIDSCENE_ADB_PATH=%ADB_EXE%"
set "MIDSCENE_PHOTON_NODE_ROOT=%BASE_DIR%app"
set "PATH=%ADB_DIR%;%PATH%"

echo [OK] Portable Node.js runtime: %NODE_EXE%
echo [OK] Portable Node.js version:
"%NODE_EXE%" --version
echo [OK] ADB executable: %ADB_EXE%
echo [OK] ADB source: %ADB_SOURCE%
echo.
echo Checking connected Android devices...
echo ----------------------------------------------------------
"%ADB_EXE%" devices
echo ----------------------------------------------------------
echo.

echo Starting Playground Server...
echo The launcher will try to open the browser after the server is ready.
echo If browser launch is blocked, open http://localhost:5800 manually.
echo Press Ctrl+C to stop the server.
echo.

pushd "%BASE_DIR%"
"%NODE_EXE%" "%APP_ENTRY%"
set "EXIT_CODE=%ERRORLEVEL%"
popd

if not "%EXIT_CODE%"=="0" (
  echo.
  echo [ERROR] Playground exited with code %EXIT_CODE%.
  pause
  exit /b %EXIT_CODE%
)

endlocal
