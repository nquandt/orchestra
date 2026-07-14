@echo off
REM Repo-root launcher for the Orchestra CLI (orca) on Windows (cmd/PowerShell).
REM Runs the current TypeScript source under Bun — no build step.
REM Run `bun install` in src\Orchestra.Cli once before first use.
REM Usage from repo root:  .\orca task list
REM API URL resolution lives in the CLI: --api-url > ORCA_API_URL > ~/.orca/config.json
REM (orca login) > http://localhost:5013. Do not default ORCA_API_URL here.
if not defined ORCA_CLI_SELF set "ORCA_CLI_SELF=.\orca.cmd"
bun run "%~dp0src\Orchestra.Cli\src\index.ts" %*
exit /b %errorlevel%
