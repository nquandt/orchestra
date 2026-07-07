using Azure.Core;
using Azure.Identity;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Injects Orchestra CLI environment variables into worker sandboxes.
/// </summary>
public static class OrcaSandboxEnv
{
    public static async Task InjectAsync(
        IConfiguration config,
        Job job,
        Action<string, string> addEnv,
        ILogger logger,
        CancellationToken ct = default)
    {
        var clientId = config["AzureAd:ClientId"];
        if (string.IsNullOrEmpty(clientId))
        {
            logger.LogWarning("AzureAd:ClientId not configured — skipping ORCA_TOKEN injection");
            return;
        }

        try
        {
            var credential = new DefaultAzureCredential();
            var token = await credential.GetTokenAsync(
                new TokenRequestContext(new[] { $"api://{clientId}/.default" }), ct);
            addEnv("ORCA_TOKEN", token.Token);
            logger.LogInformation("Injected ORCA_TOKEN for job {JobId}", job.Id);
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Failed to acquire ORCA_TOKEN for job {JobId}", job.Id);
        }

        var apiUrl = config["Orchestra:ApiUrl"]
            ?? Environment.GetEnvironmentVariable("ORCHESTRA_API_URL")
            ?? "http://localhost:5000";
        addEnv("ORCA_API_URL", apiUrl);
        addEnv("ORCA_JOB_ID", job.Id);

        if (!string.IsNullOrEmpty(job.ProjectId))
            addEnv("ORCA_PROJECT_ID", job.ProjectId);

        if (!string.IsNullOrEmpty(job.TaskId))
            addEnv("ORCA_TASK_ID", job.TaskId);
    }
}
