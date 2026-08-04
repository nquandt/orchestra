using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;
using Orchestra.Domain.Models;

namespace Orchestra.Orchestration.Services;

/// <summary>
/// Injects Orchestra CLI environment variables into worker sandboxes.
/// </summary>
public static class OrcaSandboxEnv
{
    public static void Inject(
        IConfiguration config,
        Job job,
        Action<string, string> addEnv,
        ILogger logger,
        MintedJobToken? jobToken)
    {
        // ORCA_TOKEN is now the job-bound agent token (spec/openspecs/access-control.md — "Agent
        // tokens"). It replaces the shared Orchestra.Worker app-role credential, which had no user
        // claim, was identical for every job, carried the full API surface, and was not bound to
        // the job it was issued for.
        //
        // When no token could be minted the sandbox gets NO API credential. Falling back to the old
        // app-role token here would quietly restore the hole this replaces, and it would do so
        // precisely in the cases where identity resolution failed — the ones least worth trusting.
        if (jobToken is null)
        {
            logger.LogWarning(
                "Job {JobId}: no job-bound token available — sandbox will start without ORCA_TOKEN", job.Id);
        }
        else
        {
            addEnv("ORCA_TOKEN", jobToken.Token);
            // The worker renews against this deadline via POST /api/jobs/{id}/token rather than
            // decoding the JWT itself.
            addEnv("ORCA_TOKEN_EXPIRES_AT", jobToken.ExpiresAt.ToString("o"));
            logger.LogInformation(
                "Injected job-bound ORCA_TOKEN for job {JobId}, expiring {Expires:o}", job.Id, jobToken.ExpiresAt);
        }

        var apiUrl = config["Orchestra:ApiUrl"]
            ?? Environment.GetEnvironmentVariable("ORCHESTRA_API_URL")
            ?? "http://localhost:5000";
        addEnv("ORCA_API_URL", apiUrl);

        // Opt-in, default off. A session used to push its work branch to the real remote at every
        // turn end with no way to disable it, so a newcomer experimenting in a session published to
        // a shared repository on their first message. Explicit pushes (the push_branch command) are
        // unaffected — this governs only unprompted pushes.
        //
        // job.AutoPush is the answer already resolved at creation from the creator's preference; the
        // configuration value is the fallback for jobs created before that existed.
        var autoPush = job.AutoPush?.ToString() ?? config["Orchestra:Sessions:AutoPush"];
        if (!string.IsNullOrWhiteSpace(autoPush))
            addEnv("ORCHESTRA_AUTO_PUSH", autoPush);
        // Convenience for the worker's own logging and paths. It is NOT the job binding any more —
        // the API reads the job id from the token's signed claim and ignores what the sandbox says.
        addEnv("ORCA_JOB_ID", job.Id);

        if (!string.IsNullOrEmpty(job.ProjectId))
            addEnv("ORCA_PROJECT_ID", job.ProjectId);

        if (!string.IsNullOrEmpty(job.TaskId))
            addEnv("ORCA_TASK_ID", job.TaskId);
    }
}
