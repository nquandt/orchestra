using System.Diagnostics;
using System.Text.Json;
using Azure.Core;
using Azure.Identity;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Cloud sandbox service — provisions worker containers as ACA Sandboxes via the aca CLI.
/// The aca CLI must be installed in the host container image (see Api/Processor Dockerfiles).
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

        var result = await RunAcaAsync(["--version"], ct);
        _logger.LogInformation("aca CLI version: {Ver} (MI={Mi})",
            result.StdOut.Trim(),
            Environment.GetEnvironmentVariable("ACA_SANDBOX_MANAGED_IDENTITY") ?? "none");

        _configured = true;
    }

    private async Task<string> GetWorkerDiskIdAsync(CancellationToken ct)
    {
        var configured = _config["Sandbox:WorkerDiskId"];
        if (!string.IsNullOrEmpty(configured)) return configured;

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

    public async Task<SandboxInfo> ProvisionAsync(Job job, GitCredential? credential = null, MintedJobToken? jobToken = null, CancellationToken ct = default)
    {
        await EnsureConfiguredAsync(ct);
        var diskId = await GetWorkerDiskIdAsync(ct);

        // Do not pass --entrypoint on create — ACA ignores it (sandbox boots with sleep infinity).
        // Start the worker via sandbox exec below. Worker Dockerfile also has no ENTRYPOINT.
        var args = new List<string>
        {
            "sandbox", "create",
            "--disk-id", diskId,
            "--egress-default", "Allow",
            "--label", $"job={job.Id}",
            "--label", "app=orchestra-worker",
            "-o", "json",
        };

        void AddEnv(string key, string value) => args.AddRange(["--env", $"{key}={value}"]);

        AddEnv("JOB_ID", job.Id);
        AddEnv("ORCHESTRA_WORKER_JOB", "1");
        AddEnv("ORCHESTRA_SCRATCH_DIR", "/sandbox/.orchestra");
        AddEnv("JOB_MODEL", job.Model);
        // Only when set: an empty ORCHESTRA_HARNESS and an absent one must mean the same thing to
        // the worker, and injecting "" would make the registry lookup a different code path than
        // the one every existing job takes. Mirrored in DockerSandboxService — these two drift
        // independently and only the local one is covered by the regression loop.
        if (!string.IsNullOrWhiteSpace(job.Harness)) AddEnv("ORCHESTRA_HARNESS", job.Harness);
        if (!string.IsNullOrWhiteSpace(job.AgentMode)) AddEnv("ORCHESTRA_AGENT_MODE", job.AgentMode);
        // The rollback lever for the ACP default (ADR-20 decision 5). The worker resolves a NULL
        // Jobs.Harness against this, so setting it pins every existing row back to the in-process
        // harness without a migration or a backfill. It reaches the worker only if it is injected
        // here — a lever documented but not plumbed is worse than none, because it is reached for
        // precisely when something is already going wrong.
        var defaultHarness = _config["Orchestra:DefaultHarness"];
        if (!string.IsNullOrWhiteSpace(defaultHarness)) AddEnv("ORCHESTRA_DEFAULT_HARNESS", defaultHarness);

        var promptValue = job.Prompt ?? "";
        AddEnv("JOB_PROMPT", promptValue);

        // Preferred: the sandbox authenticates to Service Bus with the managed identity attached to
        // its sandbox group, so no secret is injected at all. Requires Data Sender + Data Receiver
        // on the namespace (granted in messaging-roles.module.bicep).
        var sbNamespace = _config["MESSAGING_HOST"] ?? "";
        if (!string.IsNullOrEmpty(sbNamespace))
            AddEnv("SERVICE_BUS_NAMESPACE", sbNamespace);

        // Fallback: an explicit SAS connection string. Still required by the local Service Bus
        // emulator, which has no notion of Entra identity. Injecting a namespace-wide key into every
        // sandbox is what the identity path above exists to avoid, so this should stay a fallback.
        var sbConn = _config["service-bus-connection"]
            ?? _config["SERVICE_BUS_CONNECTION"]
            ?? _config.GetConnectionString("messaging")
            ?? "";
        if (!string.IsNullOrEmpty(sbConn) && string.IsNullOrEmpty(sbNamespace))
            AddEnv("SERVICE_BUS_CONNECTION", sbConn);

        var foundryResource = _config["Foundry:ResourceId"];
        if (string.IsNullOrEmpty(foundryResource))
        {
            _logger.LogWarning(
                "Job {JobId}: Foundry:ResourceId not configured — sandbox will not receive FOUNDRY_* env vars",
                job.Id);
        }
        if (!string.IsNullOrEmpty(foundryResource))
        {
            AddEnv("FOUNDRY_RESOURCE_ID", foundryResource);
            AddEnv("FOUNDRY_PROJECT_ID", _config["Foundry:ProjectId"] ?? "");

            // Prefer the sandbox's managed identity; fall back to the Key Vault api-key.
            //
            // This reverses ADR-07's ordering. That decision recorded that the MI "alone is not
            // enough for /deployments discovery (needs AIServices/deployments/read)", but the
            // blocker was the *token audience*, not the permission: a token for
            // https://cognitiveservices.azure.com is rejected by the project API with
            // "audience is incorrect (https://ai.azure.com)". With the Foundry User role and the
            // correct audience, both /deployments and inference succeed under the MI — verified
            // against a live sandbox. See docs/adr/ADR-07 note and DEPLOYING.md.
            var foundryApiKey = _config["foundry-api-key"];
            var workerMiClientId = _config["Sandbox:WorkerMiClientId"];
            if (!string.IsNullOrEmpty(workerMiClientId))
            {
                AddEnv("FOUNDRY_AUTH_TYPE", "azure-identity");
                AddEnv("AZURE_CLIENT_ID", workerMiClientId);
            }
            else if (!string.IsNullOrEmpty(foundryApiKey))
            {
                AddEnv("FOUNDRY_AUTH_TYPE", "api-key");
                AddEnv("FOUNDRY_API_KEY", foundryApiKey);
            }
            else
            {
                AddEnv("FOUNDRY_AUTH_TYPE", "azure-identity");
            }
        }

        if (!string.IsNullOrEmpty(job.RepoUrl))
        {
            AddEnv("REPO_URL", job.RepoUrl);
            AddEnv("REPO_BRANCH", job.Branch);
            if (job.GetRepos().Count <= 1)
                AddEnv("ORCHESTRA_REPO_DIR", "/sandbox/repo");
        }

        // Multi-repo job (web-portal-agent.md Phase W4): the worker clones each
        // manifest entry into /sandbox/repos/<name>. Same work branch in all.
        var jobRepos = job.GetRepos();
        if (jobRepos.Count > 1)
        {
            var manifest = jobRepos.Select(r => new
            {
                name = r.Name,
                dir = $"/sandbox/repos/{r.Name}",
                url = r.Url,
                branch = string.IsNullOrWhiteSpace(r.Branch) ? job.Branch : r.Branch,
                description = r.Description,
            });
            AddEnv("ORCHESTRA_REPOS", System.Text.Json.JsonSerializer.Serialize(manifest));
        }

        if (credential != null)
        {
            AddEnv("GIT_CREDENTIAL_NAME", credential.Name);
            AddEnv("GIT_CREDENTIAL_TYPE", credential.Type);
            if (credential.Type == "ado") AddEnv("ADO_PAT", credential.Pat);
            else if (credential.Type == "github") AddEnv("GITHUB_PAT", credential.Pat);
            _logger.LogInformation("Job {JobId}: injected {Type} git credential {Name}",
                job.Id, credential.Type, credential.Name);
        }
        else
        {
            _logger.LogWarning("Job {JobId}: no git credential injected — push/clone may fail", job.Id);
        }

        OrcaSandboxEnv.Inject(_config, job, AddEnv, _logger, jobToken);

        if (JobSessionKinds.IsRemote(job))
        {
            // Interactive remote session: harness waits for follow-ups between turns,
            // works directly on the feature branch, and gets hours-scale timeouts
            // (spec/openspecs/remote-sessions.md).
            AddEnv("ORCHESTRA_AUTONOMOUS", "false");
            AddEnv("ORCHESTRA_SESSION_KIND", JobSessionKinds.Remote);
            AddEnv("ORCHESTRA_WORK_BRANCH", job.Branch);
            AddEnv("JOB_IDLE_TIMEOUT_MS", _config["Orchestra:RemoteSessionIdleTimeoutMs"] ?? "14400000");
            AddEnv("JOB_AUTONOMOUS_IDLE_MS", _config["Orchestra:JobAutonomousIdleMs"] ?? "5000");
            AddEnv("JOB_WAITING_HUMAN_TIMEOUT_MS", _config["Orchestra:RemoteSessionIdleTimeoutMs"] ?? "14400000");
            AddEnv("WORKER_TIMEOUT_MS", _config["Orchestra:RemoteSessionWorkerTimeoutMs"] ?? "28800000");
            AddEnv("PROMPT_TIMEOUT_MS", _config["Orchestra:PromptTimeoutMs"] ?? OrchestraDefaults.PromptTimeoutMs.ToString());
        }
        else
        {
            // Enable explicit sandbox stop on inactivity and ensure autoprogress semantics.
            AddEnv("ORCHESTRA_AUTONOMOUS", "true");
            AddEnv("JOB_IDLE_TIMEOUT_MS", _config["Orchestra:JobIdleTimeoutMs"] ?? "300000");
            AddEnv("JOB_AUTONOMOUS_IDLE_MS", _config["Orchestra:JobAutonomousIdleMs"] ?? "5000");
            AddEnv("JOB_WAITING_HUMAN_TIMEOUT_MS", _config["Orchestra:JobWaitingHumanTimeoutMs"] ?? "86400000");
            AddEnv("WORKER_TIMEOUT_MS", _config["Orchestra:WorkerTimeoutMs"] ?? OrchestraDefaults.WorkerTimeoutMs.ToString());
            AddEnv("PROMPT_TIMEOUT_MS", _config["Orchestra:PromptTimeoutMs"] ?? OrchestraDefaults.PromptTimeoutMs.ToString());

            // Job continuation: clone an existing work branch instead of orchestra/{jobId}.
            if (JobContinuation.UsesPresetWorkBranch(job))
                AddEnv("ORCHESTRA_WORK_BRANCH", job.WorkBranch!);
        }

        // Persist job identity for the worker entrypoint.
        AddEnv("ORCHESTRA_JOB_ID", job.Id);
        // TODO(phase 8): JOB_CREATED_BY is a worker-facing contract used to detect continuation jobs
        // (config.ts resolveMaxToolSteps). Keep it populated for now; remove after the worker contract
        // is updated to use the typed actor fields instead.
        if (!string.IsNullOrEmpty(job.CreatedBy))
            AddEnv("JOB_CREATED_BY", job.CreatedBy);

        // Used by worker code / entrypoint to terminate deterministically if requested.
        AddEnv("ORCHESTRA_SANDBOX_ID", job.ContainerId ?? "");

        // START lifecycle timers.
        // (timers already set above)
        _logger.LogInformation("Creating ACA sandbox for job {JobId} (disk={DiskId})", job.Id, diskId);

        var createResult = await RunAcaAsync(args, ct);
        if (createResult.ExitCode != 0)
            throw new InvalidOperationException($"aca sandbox create failed (exit {createResult.ExitCode}): {createResult.StdErr}");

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
            sandboxId = stdout.Split(new[] { ' ', '\n', '\r' }, StringSplitOptions.RemoveEmptyEntries).Last();
            _logger.LogInformation("Parsed sandbox ID from text: {Id}", sandboxId);
        }

        _logger.LogInformation("Sandbox created: {SandboxId}", sandboxId);

        // ACA disks boot with sleep infinity — worker must be started explicitly (no Dockerfile ENTRYPOINT).
        var execResult = await RunAcaAsync([
            "sandbox", "exec",
            "--id", sandboxId,
            "-c", "nohup /opt/orchestra/entrypoint.sh > /tmp/worker.log 2>&1 &"
        ], ct);

        if (execResult.ExitCode != 0)
            _logger.LogWarning("Entrypoint exec failed: {Err}", execResult.StdErr);
        else
            _logger.LogInformation("Entrypoint started in sandbox {Id}", sandboxId);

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

    public async Task<string?> TryGetLifecycleStateAsync(string sandboxId, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(sandboxId)) return null;
        await EnsureConfiguredAsync(ct);
        var result = await RunAcaAsync(["sandbox", "get", "--id", sandboxId, "-o", "json"], ct);
        if (result.ExitCode != 0) return null;

        try
        {
            using var json = JsonDocument.Parse(result.StdOut);
            var root = json.RootElement;
            foreach (var key in new[] { "state", "status", "lifecycleState" })
            {
                if (root.TryGetProperty(key, out var prop))
                {
                    var value = prop.GetString();
                    if (!string.IsNullOrWhiteSpace(value)) return value;
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Could not parse sandbox get output for {Id}", sandboxId);
        }

        return null;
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
