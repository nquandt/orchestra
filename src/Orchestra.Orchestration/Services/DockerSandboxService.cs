using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Domain.Models;
using Orchestra.Orchestration.Services;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Local dev sandbox service — runs worker containers via Docker CLI.
/// </summary>
public class DockerSandboxService : ISandboxService
{
    private const int PortRangeStart = 18765;
    private const int PortRangeEnd = 19764;

    private readonly ILogger<DockerSandboxService> _logger;
    private readonly IConfiguration _config;
    private int _nextPort = PortRangeStart;

    public DockerSandboxService(ILogger<DockerSandboxService> logger, IConfiguration config)
    {
        _logger = logger;
        _config = config;
    }

    public async Task<SandboxInfo> ProvisionAsync(Job job, GitCredential? credential = null, MintedJobToken? jobToken = null, CancellationToken ct = default)
    {
        // Exited worker containers keep their published port reserved. Left alone, a dev machine
        // ran out of ports after ~40 sessions and every provision after that failed with
        // "port is already allocated". Reaping is best-effort and never blocks a provision.
        await ReapExitedWorkersAsync(ct);

        var port = AllocatePort();
        var containerName = $"orchestra-worker-{job.Id}";
        var secret = Guid.NewGuid().ToString("N");
        var imageName = _config["Worker:Image"] ?? "orchestra-worker";

        var envArgs = new List<string>
        {
            "-e", $"SHIM_SECRET={secret}",
            "-e", "SHIM_PORT=8765",
            "-e", $"JOB_ID={job.Id}",
            "-e", "ORCHESTRA_WORKER_JOB=1",
            "-e", "ORCHESTRA_SCRATCH_DIR=/sandbox/.orchestra",
            "-e", $"JOB_MODEL={job.Model}",
        };
        // Only when set — see the matching comment in AcaSandboxService. Both services need this;
        // they drift independently and this is the one the local stack exercises.
        if (!string.IsNullOrWhiteSpace(job.Harness))
            envArgs.AddRange(["-e", $"ORCHESTRA_HARNESS={job.Harness}"]);
        if (!string.IsNullOrWhiteSpace(job.AgentMode))
            envArgs.AddRange(["-e", $"ORCHESTRA_AGENT_MODE={job.AgentMode}"]);
        // See the matching comment in AcaSandboxService: the rollback lever for the ACP default,
        // which only works if it actually reaches the worker.
        var defaultHarness = _config["Orchestra:DefaultHarness"];
        if (!string.IsNullOrWhiteSpace(defaultHarness))
            envArgs.AddRange(["-e", $"ORCHESTRA_DEFAULT_HARNESS={defaultHarness}"]);
        // TODO(phase 8): JOB_CREATED_BY is a worker-facing contract used to detect continuation jobs
        // (config.ts resolveMaxToolSteps). Keep it populated for now; remove after the worker contract
        // is updated to use the typed actor fields instead.
        if (!string.IsNullOrEmpty(job.CreatedBy))
            envArgs.AddRange(["-e", $"JOB_CREATED_BY={job.CreatedBy}"]);

        OrcaSandboxEnv.Inject(_config, job, (k, v) => envArgs.AddRange(["-e", $"{k}={v}"]), _logger, jobToken);

        var sbConn = _config["SERVICE_BUS_CONNECTION"]
            ?? _config.GetConnectionString("messaging");
        if (!string.IsNullOrEmpty(sbConn))
            envArgs.AddRange(["-e", $"SERVICE_BUS_CONNECTION={sbConn}"]);

        var foundryResource = _config["Foundry:ResourceId"];
        var foundryProject = _config["Foundry:ProjectId"];
        var foundryAuthType = _config["Foundry:AuthType"];
        var foundryApiKey = _config["Foundry:ApiKey"];
        if (!string.IsNullOrEmpty(foundryResource))
        {
            envArgs.AddRange(["-e", $"FOUNDRY_RESOURCE_ID={foundryResource}"]);
            envArgs.AddRange(["-e", $"FOUNDRY_PROJECT_ID={foundryProject}"]);
            envArgs.AddRange(["-e", $"FOUNDRY_AUTH_TYPE={foundryAuthType ?? "azure-identity"}"]);
            if (!string.IsNullOrEmpty(foundryApiKey))
                envArgs.AddRange(["-e", $"FOUNDRY_API_KEY={foundryApiKey}"]);
        }

        if (!string.IsNullOrEmpty(job.RepoUrl))
        {
            envArgs.AddRange(["-e", $"REPO_URL={job.RepoUrl}"]);
            envArgs.AddRange(["-e", $"REPO_BRANCH={job.Branch}"]);
            if (job.GetRepos().Count <= 1)
                envArgs.AddRange(["-e", "ORCHESTRA_REPO_DIR=/sandbox/repo"]);
        }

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
            envArgs.AddRange(["-e", $"ORCHESTRA_REPOS={System.Text.Json.JsonSerializer.Serialize(manifest)}"]);
        }

        if (credential != null)
        {
            envArgs.AddRange(["-e", $"GIT_CREDENTIAL_NAME={credential.Name}"]);
            envArgs.AddRange(["-e", $"GIT_CREDENTIAL_TYPE={credential.Type}"]);
            if (credential.Type == "ado")
                envArgs.AddRange(["-e", $"ADO_PAT={credential.Pat}"]);
            else if (credential.Type == "github")
                envArgs.AddRange(["-e", $"GITHUB_PAT={credential.Pat}"]);
        }
        else
        {
            var adoPat = _config["Git:Ado:Pat"] ?? _config["Ado:Pat"];
            if (!string.IsNullOrEmpty(adoPat))
                envArgs.AddRange(["-e", $"ADO_PAT={adoPat}"]);

            var githubPat = _config["Git:GitHub:Pat"];
            if (!string.IsNullOrEmpty(githubPat))
                envArgs.AddRange(["-e", $"GITHUB_PAT={githubPat}"]);
        }

        if (JobSessionKinds.IsRemote(job))
        {
            // Interactive remote session profile (spec/openspecs/remote-sessions.md).
            envArgs.AddRange(["-e", "ORCHESTRA_AUTONOMOUS=false"]);
            envArgs.AddRange(["-e", $"ORCHESTRA_SESSION_KIND={JobSessionKinds.Remote}"]);
            envArgs.AddRange(["-e", $"ORCHESTRA_WORK_BRANCH={job.Branch}"]);
            envArgs.AddRange(["-e", $"JOB_IDLE_TIMEOUT_MS={_config["Orchestra:RemoteSessionIdleTimeoutMs"] ?? "14400000"}"]);
            envArgs.AddRange(["-e", $"JOB_AUTONOMOUS_IDLE_MS={_config["Orchestra:JobAutonomousIdleMs"] ?? "5000"}"]);
            envArgs.AddRange(["-e", $"JOB_WAITING_HUMAN_TIMEOUT_MS={_config["Orchestra:RemoteSessionIdleTimeoutMs"] ?? "14400000"}"]);
            envArgs.AddRange(["-e", $"WORKER_TIMEOUT_MS={_config["Orchestra:RemoteSessionWorkerTimeoutMs"] ?? "28800000"}"]);
            envArgs.AddRange(["-e", $"PROMPT_TIMEOUT_MS={_config["Orchestra:PromptTimeoutMs"] ?? OrchestraDefaults.PromptTimeoutMs.ToString()}"]);
        }
        else
        {
            envArgs.AddRange(["-e", "ORCHESTRA_AUTONOMOUS=true"]);
            envArgs.AddRange(["-e", $"JOB_IDLE_TIMEOUT_MS={_config["Orchestra:JobIdleTimeoutMs"] ?? "300000"}"]);
            envArgs.AddRange(["-e", $"JOB_AUTONOMOUS_IDLE_MS={_config["Orchestra:JobAutonomousIdleMs"] ?? "5000"}"]);
            envArgs.AddRange(["-e", $"JOB_WAITING_HUMAN_TIMEOUT_MS={_config["Orchestra:JobWaitingHumanTimeoutMs"] ?? "86400000"}"]);
            envArgs.AddRange(["-e", $"WORKER_TIMEOUT_MS={_config["Orchestra:WorkerTimeoutMs"] ?? OrchestraDefaults.WorkerTimeoutMs.ToString()}"]);
            envArgs.AddRange(["-e", $"PROMPT_TIMEOUT_MS={_config["Orchestra:PromptTimeoutMs"] ?? OrchestraDefaults.PromptTimeoutMs.ToString()}"]);

            if (JobContinuation.UsesPresetWorkBranch(job))
                envArgs.AddRange(["-e", $"ORCHESTRA_WORK_BRANCH={job.WorkBranch}"]);
        }

        var args = new List<string>
        {
            "run", "-d",
            // Cloud sandboxes are microVMs where dockerd runs as plain root; locally the
            // worker container needs privileged mode for the same docker-in-docker
            // capability (spec/sandbox-docker.md). Local workers run the user's own code.
            "--privileged",
            "--name", containerName,
            "-p", $"{port}:8765",
        };

        // Worker containers are started against the HOST daemon (the API talks to a mounted
        // docker.sock), so by default they land on the default bridge and cannot resolve the compose
        // service names in ORCA_API_URL / SERVICE_BUS_CONNECTION. Joining the compose network makes
        // those names resolve, which is the local analogue of a cloud sandbox reaching the API and
        // Service Bus by real DNS. Unset in production, where ACA sandboxes are used instead.
        var network = _config["Sandbox:Docker:Network"];
        if (!string.IsNullOrWhiteSpace(network))
            args.AddRange(["--network", network]);

        args.AddRange(envArgs);
        args.AddRange([imageName, "/opt/orchestra/entrypoint.sh"]);

        _logger.LogInformation("Provisioning worker container {Name} on port {Port}", containerName, port);

        var result = await RunDockerAsync(args, ct);
        if (result.ExitCode != 0)
        {
            // Never throw with an empty message: this surfaces to the user as the job's
            // errorMessage, and a blank one costs a whole debugging round.
            var detail = result.StdErr.Trim();
            if (detail.Length == 0) detail = result.StdOut.Trim();
            if (detail.Length == 0) detail = "docker produced no output";
            throw new InvalidOperationException(
                $"Docker run failed for {containerName} on port {port} (exit {result.ExitCode}): {detail}");
        }

        var containerId = result.StdOut.Trim();
        _logger.LogInformation("Worker container started: {Id}", containerId[..12]);

        return new SandboxInfo(containerId[..12], "localhost", port, secret);
    }

    public async Task StopAsync(string containerId, CancellationToken ct = default)
    {
        _logger.LogInformation("Stopping container {Id}", containerId);
        await RunDockerAsync(["stop", containerId], ct);
    }

    public async Task DeleteAsync(string containerId, CancellationToken ct = default)
    {
        _logger.LogInformation("Deleting container {Id}", containerId);
        // -v: also remove the anonymous /var/lib/docker volume (dind image storage)
        await RunDockerAsync(["rm", "-f", "-v", containerId], ct);
    }

    public async Task<string?> TryGetLifecycleStateAsync(string containerId, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(containerId)) return null;
        var result = await RunDockerAsync(["inspect", "-f", "{{.State.Status}}", containerId], ct);
        if (result.ExitCode != 0) return null;
        var status = result.StdOut.Trim();
        return string.IsNullOrWhiteSpace(status) ? null : status;
    }

    /// <summary>
    /// Remove worker containers that are no longer running. A stopped-but-present container still
    /// holds its published host port, so without this the usable range shrinks by one per session
    /// and provisioning eventually fails outright.
    /// </summary>
    private async Task ReapExitedWorkersAsync(CancellationToken ct)
    {
        try
        {
            var list = await RunDockerAsync(
                ["ps", "-a", "-q", "--filter", "name=^/orchestra-worker-", "--filter", "status=exited",
                 "--filter", "status=created", "--filter", "status=dead"],
                ct);
            if (list.ExitCode != 0) return;

            var ids = list.StdOut.Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            if (ids.Length == 0) return;

            var rm = new List<string> { "rm", "-v" };
            rm.AddRange(ids);
            await RunDockerAsync(rm, ct);
            _logger.LogInformation("Reaped {Count} exited worker container(s) before provisioning", ids.Length);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // A failed reap is not a failed provision — the run below will say so if ports are gone.
            _logger.LogWarning(ex, "Failed to reap exited worker containers");
        }
    }

    /// <summary>
    /// Hand out a host port that is actually free, wrapping around a bounded range. The previous
    /// implementation incremented without bound and without checking, so a long-lived API process
    /// walked off the end of anything it could bind.
    /// </summary>
    private int AllocatePort()
    {
        const int span = PortRangeEnd - PortRangeStart + 1;
        for (var attempt = 0; attempt < span; attempt++)
        {
            var next = Interlocked.Increment(ref _nextPort);
            var port = PortRangeStart + ((next - PortRangeStart) % span + span) % span;
            if (IsPortFree(port)) return port;
        }

        throw new InvalidOperationException(
            $"No free host port in {PortRangeStart}-{PortRangeEnd} for a worker container. " +
            "Stale sandboxes are likely holding them: docker ps -a --filter name=orchestra-worker-");
    }

    private static bool IsPortFree(int port)
    {
        try
        {
            using var listener = new TcpListener(IPAddress.Loopback, port);
            listener.Start();
            listener.Stop();
            return true;
        }
        catch (SocketException)
        {
            return false;
        }
    }

    private static async Task<(int ExitCode, string StdOut, string StdErr)> RunDockerAsync(
        IEnumerable<string> args, CancellationToken ct)
    {
        var psi = new ProcessStartInfo("docker")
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
