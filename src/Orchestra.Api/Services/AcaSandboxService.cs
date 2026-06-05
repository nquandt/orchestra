using System.Diagnostics;
using System.Text.Json;
using Orchestra.Shared.Models;

namespace Orchestra.Api.Services;

/// <summary>
/// Cloud sandbox service — provisions worker containers as ACA Sandboxes via the aca CLI.
/// The aca CLI is installed in the API container image (see Dockerfile).
/// Auth uses managed identity (configured at startup).
/// </summary>
public class AcaSandboxService : ISandboxService
{
    private readonly ILogger<AcaSandboxService> _logger;
    private readonly IConfiguration _config;
    private bool _configured;

    public AcaSandboxService(ILogger<AcaSandboxService> logger, IConfiguration config)
    {
        _logger = logger;
        _config = config;
    }

    private async Task EnsureConfiguredAsync(CancellationToken ct = default)
    {
        if (_configured) return;

        // All aca config comes from env vars set in the Dockerfile entrypoint and AppHost:
        // ACA_SUBSCRIPTION, ACA_RESOURCE_GROUP, ACA_SANDBOX_GROUP, ACA_REGION, ACA_SANDBOX_MANAGED_IDENTITY
        // Just verify aca is reachable
        var result = await RunAcaAsync(["--version"], ct);
        _logger.LogInformation("aca CLI version: {Ver} (MI={Mi})",
            result.StdOut.Trim(),
            Environment.GetEnvironmentVariable("ACA_SANDBOX_MANAGED_IDENTITY") ?? "none");

        _configured = true;
    }

    private async Task<string> GetWorkerDiskIdAsync(CancellationToken ct)
    {
        // Check config first
        var configured = _config["Sandbox:WorkerDiskId"];
        if (!string.IsNullOrEmpty(configured)) return configured;

        // Discover by listing disk images
        await EnsureConfiguredAsync(ct);
        var result = await RunAcaAsync(["sandboxgroup", "disk", "list", "-o", "json"], ct);
        if (result.ExitCode == 0)
        {
            var disks = JsonDocument.Parse(result.StdOut);
            foreach (var disk in disks.RootElement.EnumerateArray())
            {
                if (disk.TryGetProperty("labels", out var labels) &&
                    labels.TryGetProperty("name", out var name) &&
                    name.GetString() == "orchestra-worker")
                {
                    var id = disk.GetProperty("id").GetString()!;
                    _logger.LogInformation("Discovered worker disk: {DiskId}", id);
                    return id;
                }
            }
        }
        else
        {
            _logger.LogError("Failed to list disk images: exit={Code} stderr={Err}", result.ExitCode, result.StdErr);
        }

        throw new InvalidOperationException(
            $"No worker disk image found. Run: aca sandboxgroup disk create --image <acr>/orchestra-worker:latest --name orchestra-worker. " +
            $"Disk list exit={result.ExitCode}, stderr={result.StdErr}");
    }

    public async Task<SandboxInfo> ProvisionAsync(Job job, GitCredential? credential = null, CancellationToken ct = default)
    {
        await EnsureConfiguredAsync(ct);
        var diskId = await GetWorkerDiskIdAsync(ct);

        var args = new List<string>
        {
            "sandbox", "create",
            "--disk-id", diskId,
            "--egress-default", "Allow",
            "--label", $"job={job.Id}",
            "--label", "app=orchestra-worker",
            "-o", "json",
        };

        // Environment variables
        void AddEnv(string key, string value) => args.AddRange(["--env", $"{key}={value}"]);

        // Core job context
        AddEnv("JOB_ID", job.Id);

        // Prompt — write to env var; entrypoint.sh spills to file if >1000 chars
        var promptValue = job.Prompt ?? "";
        AddEnv("JOB_PROMPT", promptValue);

        // Service Bus connection for event publishing and command receiving
        // Prefer the SAS connection string from Key Vault (MI endpoint won't work inside sandbox)
        var sbConn = _config["service-bus-connection"]  // from Key Vault - full SAS conn string
            ?? _config["SERVICE_BUS_CONNECTION"] 
            ?? _config.GetConnectionString("messaging")  // Aspire MI endpoint (won't work in sandbox)
            ?? "";
        if (!string.IsNullOrEmpty(sbConn))
            AddEnv("SERVICE_BUS_CONNECTION", sbConn);

        // Foundry — prefer azure-identity using the worker MI injected into the sandbox
        // Worker MI (orchestra-sandbox-worker-mi) has Cognitive Services OpenAI User on orchestra-project
        var foundryResource = _config["Foundry:ResourceId"];
        if (!string.IsNullOrEmpty(foundryResource))
        {
            AddEnv("FOUNDRY_RESOURCE_ID", foundryResource);
            AddEnv("FOUNDRY_PROJECT_ID", _config["Foundry:ProjectId"] ?? "");
            // Use azure-identity if worker MI client ID is configured, else fall back to api-key
            var workerMiClientId = _config["Sandbox:WorkerMiClientId"];
            if (!string.IsNullOrEmpty(workerMiClientId))
            {
                AddEnv("FOUNDRY_AUTH_TYPE", "azure-identity");
                // Inject the MI client ID so DefaultAzureCredential picks the right identity
                AddEnv("AZURE_CLIENT_ID", workerMiClientId);
            }
            else
            {
                var foundryApiKey = _config["foundry-api-key"];
                if (!string.IsNullOrEmpty(foundryApiKey))
                {
                    AddEnv("FOUNDRY_AUTH_TYPE", "api-key");
                    AddEnv("FOUNDRY_API_KEY", foundryApiKey);
                }
                else
                {
                    AddEnv("FOUNDRY_AUTH_TYPE", "azure-identity");
                }
            }
        }

        // Repo
        if (!string.IsNullOrEmpty(job.RepoUrl))
        {
            AddEnv("REPO_URL", job.RepoUrl);
            AddEnv("REPO_BRANCH", job.Branch);
        }

        // Git credentials
        if (credential != null)
        {
            if (credential.Type == "ado") AddEnv("ADO_PAT", credential.Pat);
            else if (credential.Type == "github") AddEnv("GITHUB_PAT", credential.Pat);
        }

        _logger.LogInformation("Creating ACA sandbox for job {JobId} (disk={DiskId})", job.Id, diskId);

        var createResult = await RunAcaAsync(args, ct);
        if (createResult.ExitCode != 0)
            throw new InvalidOperationException($"aca sandbox create failed (exit {createResult.ExitCode}): {createResult.StdErr}");

        // Parse sandbox ID - aca CLI outputs "Created sandbox: <id>" or JSON
        string sandboxId;
        var stdout = createResult.StdOut.Trim();
        try
        {
            var json = JsonDocument.Parse(stdout);
            sandboxId = json.RootElement.GetProperty("id").GetString()
                ?? throw new Exception("No 'id' field");
        }
        catch
        {
            // aca CLI text output: "Created sandbox: <uuid>"
            sandboxId = stdout.Split(new[]{' ', '\n', '\r'}, StringSplitOptions.RemoveEmptyEntries).Last();
            _logger.LogInformation("Parsed sandbox ID from text: {Id}", sandboxId);
        }

        _logger.LogInformation("Sandbox created: {SandboxId}", sandboxId);

        // ACA sandboxes always start with 'sleep infinity' — we must exec the entrypoint
        // Run it in the background (nohup) so the exec call returns immediately
        var execResult = await RunAcaAsync([
            "sandbox", "exec",
            "--id", sandboxId,
            "-c", "nohup /opt/orchestra/entrypoint.sh > /tmp/worker.log 2>&1 &"
        ], ct);

        if (execResult.ExitCode != 0)
            _logger.LogWarning("Entrypoint exec failed: {Err}", execResult.StdErr);
        else
            _logger.LogInformation("Entrypoint started in sandbox {Id}", sandboxId);

        // No port exposure needed — worker publishes events directly to Service Bus
        return new SandboxInfo(sandboxId, sandboxId, 0, null);
    }

    public async Task StopAsync(string sandboxId, CancellationToken ct = default)
    {
        await EnsureConfiguredAsync(ct);
        _logger.LogInformation("Stopping sandbox {Id}", sandboxId);
        await RunAcaAsync(["sandbox", "stop", "--id", sandboxId], ct);
    }

    public async Task DeleteAsync(string sandboxId, CancellationToken ct = default)
    {
        await EnsureConfiguredAsync(ct);
        _logger.LogInformation("Deleting sandbox {Id}", sandboxId);
        await RunAcaAsync(["sandbox", "delete", "--id", sandboxId, "--yes"], ct);
    }

    private static async Task<(int ExitCode, string StdOut, string StdErr)> RunAcaAsync(
        IEnumerable<string> args, CancellationToken ct = default)
    {
        var psi = new ProcessStartInfo("aca")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        foreach (var arg in args) psi.ArgumentList.Add(arg);

        using var proc = Process.Start(psi)!;
        var stdout = await proc.StandardOutput.ReadToEndAsync(ct);
        var stderr = await proc.StandardError.ReadToEndAsync(ct);
        await proc.WaitForExitAsync(ct);

        return (proc.ExitCode, stdout, stderr);
    }
}
