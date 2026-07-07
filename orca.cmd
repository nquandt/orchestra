@echo off
REM Repo-root launcher for the Orchestra CLI (orca) on Windows (cmd/PowerShell).
REM Runs the current TypeScript source under Bun — no build step.
REM Run `bun install` in src\Orchestra.Cli once before first use.
REM Usage from repo root:  .\orca task list
REM Default API URL for local AppHost (override by setting ORCA_API_URL).
if not defined ORCA_API_URL set "ORCA_API_URL=http://localhost:5013"
if not defined ORCA_CLI_SELF set "ORCA_CLI_SELF=.\orca.cmd"
bun run "%~dp0src\Orchestra.Cli\src\index.ts" %*
exit /b %errorlevel%
