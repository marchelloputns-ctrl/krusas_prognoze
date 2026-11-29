@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22.13.0 or newer from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
if not exist node_modules\.modules.yaml (
  call npx --yes pnpm@11.25.0 install --frozen-lockfile
  if errorlevel 1 (
    echo Dependency installation failed. See the error above.
    pause
    exit /b 1
  )
)
echo Open http://localhost:5173/ after the server starts.
echo Keep this window open. Press Ctrl+C to stop.
call npm run dev
pause
