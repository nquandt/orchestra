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
        var secret = Guid.NewGuid().ToString("N");
        var diskId = await GetWorkerDiskIdAsync(ct);

        var args = new List<string>
        {
            "sandbox", "create",
            "--disk-id", diskId,
            "--label", $"job={job.Id}",
            "--label", "app=orchestra-worker",
            "-o", "json",
        };

        // Environment variables
        void AddEnv(string key, string value) => args.AddRange(["--env", $"{key}={value}"]);

        AddEnv("SHIM_SECRET", secret);
        AddEnv("SHIM_PORT", "8765");
        AddEnv("JOB_ID", job.Id);

        // Foundry — use api-key from Key Vault since sandbox IMDS returns 500 (preview limitation)
        // Key is stored in Key Vault as 'foundry-api-key' and loaded into IConfiguration at startup
        var foundryResource = _config["Foundry:ResourceId"];
        if (!string.IsNullOrEmpty(foundryResource))
        {
            AddEnv("FOUNDRY_RESOURCE_ID", foundryResource);
            AddEnv("FOUNDRY_PROJECT_ID", _config["Foundry:ProjectId"] ?? "");
            // Try Key Vault key first, fall back to azure-identity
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

        // Expose port 8765
        var portResult = await RunAcaAsync([
            "sandbox", "port", "add",
            "--id", sandboxId,
            "--port", "8765",
            "--anonymous",
            "-o", "json"
        ], ct);

        string host = sandboxId;
        int port = 443;

        if (portResult.ExitCode == 0)
        {
            try
            {
                var portJson = JsonDocument.Parse(portResult.StdOut);
                var url = portJson.RootElement.GetProperty("url").GetString() ?? "";
                if (!string.IsNullOrEmpty(url))
                {
                    host = new Uri(url).Host;
                    _logger.LogInformation("Port exposed at: {Url}", url);
                }
            }
            catch
            {
                // Try to find URL in port list
                var listResult = await RunAcaAsync(["sandbox", "port", "list", "--id", sandboxId, "-o", "json"], ct);
                if (listResult.ExitCode == 0)
                {
                    var ports = JsonDocument.Parse(listResult.StdOut);
                    foreach (var entry in ports.RootElement.EnumerateArray())
                    {
                        var url = entry.GetProperty("url").GetString() ?? "";
                        if (url.Contains("8765")) { host = new Uri(url).Host; break; }
                    }
                }
            }
        }
        else
        {
            _logger.LogWarning("Port expose failed: {Err}", portResult.StdErr);
        }

        return new SandboxInfo(sandboxId, host, port, secret);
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
