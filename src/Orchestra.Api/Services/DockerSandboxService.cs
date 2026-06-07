using System.Diagnostics;
using Azure.Core;
using Azure.Identity;
using Orchestra.Shared.Models;
using Orchestra.Shared.Services;

namespace Orchestra.Api.Services;

/// <summary>
/// Local dev sandbox service — runs worker containers via Docker CLI.
/// In production, this would be replaced with AcaSandboxService.
/// </summary>
public class DockerSandboxService : ISandboxService
{
    private readonly ILogger<DockerSandboxService> _logger;
    private readonly IConfiguration _config;
    private int _nextPort = 18765; // Start port for local workers

    public DockerSandboxService(ILogger<DockerSandboxService> logger, IConfiguration config)
    {
        _logger = logger;
        _config = config;
    }

    public async Task<SandboxInfo> ProvisionAsync(Job job, GitCredential? credential = null, CancellationToken ct = default)
    {
        var port = Interlocked.Increment(ref _nextPort);
        var containerName = $"orchestra-worker-{job.Id}";
        var secret = Guid.NewGuid().ToString("N");
        var imageName = _config["Worker:Image"] ?? "orchestra-worker";

        var envArgs = new List<string>
        {
            "-e", $"SHIM_SECRET={secret}",
            "-e", $"SHIM_PORT=8765",
            "-e", $"JOB_ID={job.Id}",
            "-e", $"JOB_MODEL={job.Model}",
            "-e", $"ORCA_JOB_ID={job.Id}",
        };

        var apiUrl = _config["Orchestra:ApiUrl"] ?? "http://host.docker.internal:5000";
        envArgs.AddRange(["-e", $"ORCA_API_URL={apiUrl}"]);

        var clientId = _config["AzureAd:ClientId"];
        if (!string.IsNullOrEmpty(clientId))
        {
            try
            {
                var azureCredential = new DefaultAzureCredential();
                var token = await azureCredential.GetTokenAsync(
                    new TokenRequestContext(new[] { $"api://{clientId}/.default" }), ct);
                envArgs.AddRange(["-e", $"ORCA_TOKEN={token.Token}"]);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed to acquire ORCA_TOKEN for local sandbox job {JobId}", job.Id);
            }
        }

        // Pass Foundry config if available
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

        // Pass repo info
        if (!string.IsNullOrEmpty(job.RepoUrl))
        {
            envArgs.AddRange(["-e", $"REPO_URL={job.RepoUrl}"]);
            envArgs.AddRange(["-e", $"REPO_BRANCH={job.Branch}"]);
        }

        // Pass git credentials (explicit credential or fallback to config)
        if (credential != null)
        {
            envArgs.AddRange(["-e", $"GIT_CREDENTIAL_NAME={credential.Name}"]);
            envArgs.AddRange(["-e", $"GIT_CREDENTIAL_TYPE={credential.Type}"]);
            if (credential.Type == "ado")
                envArgs.AddRange(["-e", $"ADO_PAT={credential.Pat}"]);
            else if (credential.Type == "github")
                envArgs.AddRange(["-e", $"GITHUB_PAT={credential.Pat}"]);
            _logger.LogInformation("Job {JobId}: injected {Type} git credential {Name}",
                job.Id, credential.Type, credential.Name);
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

        envArgs.AddRange(["-e", "ORCHESTRA_AUTONOMOUS=true"]);
        envArgs.AddRange(["-e", $"JOB_IDLE_TIMEOUT_MS={_config["Orchestra:JobIdleTimeoutMs"] ?? "300000"}"]);
        envArgs.AddRange(["-e", $"JOB_AUTONOMOUS_IDLE_MS={_config["Orchestra:JobAutonomousIdleMs"] ?? "5000"}"]);
        envArgs.AddRange(["-e", $"JOB_WAITING_HUMAN_TIMEOUT_MS={_config["Orchestra:JobWaitingHumanTimeoutMs"] ?? "86400000"}"]);

        var args = new List<string>
        {
            "run", "-d",
            "--name", containerName,
            "-p", $"{port}:8765",
        };
        args.AddRange(envArgs);
        args.AddRange([imageName, "/opt/orchestra/entrypoint.sh"]);

        _logger.LogInformation("Provisioning worker container {Name} on port {Port}", containerName, port);

        var result = await RunDockerAsync(args, ct);
        if (result.ExitCode != 0)
        {
            throw new InvalidOperationException($"Docker run failed: {result.StdErr}");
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
        await RunDockerAsync(["rm", "-f", containerId], ct);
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
