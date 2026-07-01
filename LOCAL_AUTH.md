# Local Authentication Setup

> How to set up a new computer to authenticate with Orchestra and use the `orca` CLI.

## Prerequisites

- Azure account with access to the Orchestra subscription (`32eb45e9-dda3-45f8-9574-c6f85cafee1a`)
- Terminal/shell access
- [Bun](https://bun.sh) (for running the `orca` CLI from source)

## Step 1: Install Azure CLI

If not already installed:

**macOS (Homebrew):**
```bash
brew install azure-cli
```

**Ubuntu/Debian:**
```bash
curl -sL https://aka.ms/InstallAzureCLIDeb | sudo bash
```

**Windows:**
Download from https://aka.ms/installazurecliwindows or use Chocolatey:
```powershell
choco install azure-cli
```

**Verify installation:**
```bash
az --version
```

## Step 2: Install `orca` CLI

`orca` is not published to npm — run it from source with Bun (repo-relative):

```bash
cd src/Orchestra.Cli && bun install
```

**Verify installation:**
```bash
bun run src/index.ts --version
```

Alias it to `orca` locally if you'd rather not type `bun run src/index.ts` every time
(see `AGENTS.md` for the exact invocation pattern used elsewhere in this repo).

## Step 3: Authenticate with Azure

```bash
az login
```

This opens your default browser to authenticate. Once complete:

```bash
az account set --subscription 32eb45e9-dda3-45f8-9574-c6f85cafee1a
```

**Verify you're on the correct subscription:**
```bash
az account show
```

Should show:
```json
{
  "id": "32eb45e9-dda3-45f8-9574-c6f85cafee1a",
  "name": "..."
}
```

## Step 4: Configure the Orchestra API URL

Add this to your shell profile (`~/.bashrc`, `~/.zshrc`, `~/.config/fish/config.fish`, etc.):

```bash
export ORCA_API_URL=https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io
```

Then reload your shell:
```bash
source ~/.zshrc  # or .bashrc, .profile, etc.
```

**Or set it per-session:**
```bash
export ORCA_API_URL=https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io
```

## Step 5: Test Authentication

```bash
orca task list
```

If successful, you'll see a list of Orchestra tasks. If not, see [Troubleshooting](#troubleshooting).

## Verify Token Access (Optional)

To manually verify your Entra credentials work with the Orchestra API resource:

```bash
az account get-access-token --resource api://74c31f09-333d-408c-b53e-fc0cb2f4efca
```

Should return a JSON response with an `accessToken` field. This token is what the `orca` CLI uses under the hood.

## Running the CLI

`orca` is a Bun + TypeScript (bunli) CLI in `src/Orchestra.Cli`. Locally you can
run it from source or build a standalone binary — see
[src/Orchestra.Cli/README.md](src/Orchestra.Cli/README.md):

```bash
cd src/Orchestra.Cli && bun install   # one-time

# Simplest: use the repo-root launcher (pre-sets ORCA_API_URL for you)
./orca task list      # bash / git-bash, from repo root
.\orca task list      # PowerShell / cmd, from repo root

# Or run from source directly / build a binary:
bun run src/index.ts task list
bun run build  →  ./dist/index.exe task list
```

The repo-root `./orca` launcher defaults `ORCA_API_URL` to the Azure Container
App, so **Step 4 below is optional when you use it** (set the var only to point
at a different deployment). In worker sandboxes `orca` is already on PATH with
`ORCA_TOKEN` injected.

## Common `orca` Commands

```bash
# List all tasks
orca task list

# Get a specific task
orca task get <task-id>

# List all jobs
orca job list

# Get job status
orca job status <job-id>

# Watch job events
orca job events <job-id>

# Inspect job details (why auto-PR did/didn't run, etc)
orca job inspect <job-id>
```

## Troubleshooting

### "401 Unauthorized" or "Not authenticated"

1. Verify Azure login:
   ```bash
   az account show
   ```
   If this returns an error, you're not logged in. Run `az login` again.

2. Verify subscription:
   ```bash
   az account set --subscription 32eb45e9-dda3-45f8-9574-c6f85cafee1a
   ```

3. Verify token:
   ```bash
   az account get-access-token --resource api://74c31f09-333d-408c-b53e-fc0cb2f4efca
   ```
   Should return a valid token, not an error.

### "ORCA_API_URL not set"

Make sure you've exported the environment variable:
```bash
export ORCA_API_URL=https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io
orca task list  # should work now
```

Add it to your shell profile if you want it persistent across sessions.

### "Cannot reach API" or connection timeouts

Check that the API is accessible:
```bash
curl -I https://api.whitesand-cfabba7d.centralus.azurecontainerapps.io/healthz
```

If this fails, the API container app may be down. Check with:
```bash
az containerapp show -n api -g rg-orchestra-v2
```

### "Permission denied" or "Forbidden"

Your Azure account may not have the right permissions. Contact an Orchestra admin to grant you access to the subscription or app registration.

## Next Steps

- See `AGENTS.md` for agent context and conventions
- See `HANDOFF.md` for current state and active issues
- See `spec/` for architecture and design docs
- Run `./deploy.sh --help` to understand deployment options

