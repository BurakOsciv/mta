@echo off
setlocal EnableExtensions
title MTA:SA Cloud Panel - Deploy to GitHub

:: Always run from the folder containing this .bat file
cd /d "%~dp0"

echo =======================================================
echo   MTA:SA Cloud Panel - Auto Deploy to GitHub
echo =======================================================
echo Folder: %CD%
echo.

:: 1. Check if Git is installed
where git >nul 2>&1
if errorlevel 1 (
    echo [ERROR] Git is not installed on this computer!
    echo Download and install Git for Windows from:
    echo   https://git-scm.com/download/win
    echo After installing, restart and run this file again.
    echo.
    pause
    exit /b 1
)

:: 2. Initialize repository if .git does not exist
if exist ".git" goto CHECK_GIT_USER
echo [1/5] Initializing new Git repository...
git init
if errorlevel 1 goto FAIL
git branch -M main
echo.

:CHECK_GIT_USER
:: 3. Ensure git user.name and user.email are configured
set "GIT_NAME="
for /f "delims=" %%A in ('git config user.name 2^>nul') do set "GIT_NAME=%%A"
if not "%GIT_NAME%"=="" goto CHECK_GIT_EMAIL
set /p "NEW_NAME=Enter your GitHub username (for commits): "
if "%NEW_NAME%"=="" set "NEW_NAME=MTA Admin"
git config user.name "%NEW_NAME%"

:CHECK_GIT_EMAIL
set "GIT_EMAIL="
for /f "delims=" %%A in ('git config user.email 2^>nul') do set "GIT_EMAIL=%%A"
if not "%GIT_EMAIL%"=="" goto CHECK_REMOTE
set /p "NEW_EMAIL=Enter your GitHub email (for commits): "
if "%NEW_EMAIL%"=="" set "NEW_EMAIL=admin@example.com"
git config user.email "%NEW_EMAIL%"

:CHECK_REMOTE
:: 4. Check or set GitHub origin remote URL
set "ORIGIN_URL="
for /f "delims=" %%A in ('git remote get-url origin 2^>nul') do set "ORIGIN_URL=%%A"
if not "%ORIGIN_URL%"=="" goto SHOW_REMOTE

echo [2/5] No GitHub repository URL connected yet.
echo Create an EMPTY repository on https://github.com/new (no README/license),
echo then paste its HTTPS URL below.
echo Example: https://github.com/YourName/mta-cloud-panel.git
echo.
set /p "REPO_URL=GitHub Repo URL: "
if "%REPO_URL%"=="" (
    echo [ERROR] Repository URL cannot be empty.
    pause
    exit /b 1
)
git remote add origin "%REPO_URL%"
if errorlevel 1 goto FAIL
goto DO_COMMIT

:SHOW_REMOTE
echo [2/5] Connected GitHub repo: %ORIGIN_URL%
set "CHANGE_URL="
set /p "CHANGE_URL=Press Enter to keep this URL, or paste a new URL to change it: "
if not "%CHANGE_URL%"=="" (
    git remote set-url origin "%CHANGE_URL%"
    if errorlevel 1 goto FAIL
)

:DO_COMMIT
echo.
:: 5. Ensure branch is named main
git branch -M main

:: Ask for commit message (optional)
set "COMMIT_MSG="
set /p "COMMIT_MSG=Commit message (press Enter for default): "
if "%COMMIT_MSG%"=="" set "COMMIT_MSG=Deploy MTA Cloud Panel (%date% %time%)"

echo.
echo [3/5] Staging project files (ignoring data/, node_modules/, .env)...
git add -A
if errorlevel 1 goto FAIL

git diff --cached --quiet
if errorlevel 1 goto RUN_COMMIT
echo [4/5] No new file changes to commit. Checking push...
goto DO_PUSH

:RUN_COMMIT
echo [4/5] Committing changes...
git commit -m "%COMMIT_MSG%"
if errorlevel 1 goto FAIL

:DO_PUSH
echo.
echo [5/5] Pushing to GitHub (origin main)...
echo Note: If a browser or sign-in window opens, sign in to your GitHub account.
echo.
git push -u origin main
if errorlevel 1 goto PUSH_FAIL

echo.
echo =======================================================
echo   SUCCESS! Project pushed to GitHub.
echo   Railway will auto-redeploy if connected to this repo.
echo =======================================================
echo.
pause
exit /b 0

:PUSH_FAIL
echo.
echo [ERROR] git push failed.
echo Common fixes:
echo   1. Make sure the GitHub URL is correct and you signed in.
echo   2. If the GitHub repo was NOT empty (it had a README), run:
echo        git pull origin main --allow-unrelated-histories
echo      then run this .bat file again.
echo   3. If using a password prompt, GitHub requires a Personal Access Token.
echo.
pause
exit /b 1

:FAIL
echo.
echo [ERROR] A Git command failed. See the message above.
pause
exit /b 1
