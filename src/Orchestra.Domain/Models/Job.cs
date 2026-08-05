namespace Orchestra.Domain.Models;

public class Job : ITenantOwned
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
    /// <summary>
    /// Owning tenant. Stamped by <c>JobRepository</c> from the <c>AccessScope</c> on write — never
    /// trusted from a caller — and read back on load. Job token minting pins this value.
    /// </summary>
    public string? TenantId { get; set; }

    /// <summary>
    /// Owning team. Inherited from the job's task or project where there is one; otherwise the
    /// creating scope's write team.
    /// </summary>
    public string? TeamId { get; set; }
    public string? ProjectId { get; set; }
    public string? TaskId { get; set; }
    public string RepoUrl { get; set; } = string.Empty;
    public string Branch { get; set; } = OrchestraDefaults.DefaultBranch;
    public string Prompt { get; set; } = string.Empty;
    public string Model { get; set; } = OrchestraDefaults.Model;
    public string Status { get; set; } = JobStatuses.Queued;
    public string? ContainerId { get; set; }
    public string? ContainerHost { get; set; }
    public int ContainerPort { get; set; } = 8765;
    public string? CredentialName { get; set; }
    public string? ActorType { get; set; }
    public string? ActorId { get; set; }
    public string? TriggeredByJobId { get; set; }
    public string? Origin { get; set; }
    public string? CreatedBy { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? StartedAt { get; set; }
    public DateTime? CompletedAt { get; set; }
    public string? ResultSummary { get; set; }
    public string? ErrorMessage { get; set; }
    public string? WorkBranch { get; set; }
    public string? GitCommitSha { get; set; }
    public string? PrUrl { get; set; }
    public string? PrDescription { get; set; }
    public int? PrId { get; set; }
    public string? PrProvider { get; set; }
    public string? PrStatus { get; set; }
    public DateTime? PrStatusCheckedAt { get; set; }
    public bool IsArchived { get; set; }
    /// <summary>Null/absent = autonomous job; <see cref="JobSessionKinds.Remote"/> = interactive remote session.</summary>
    public string? SessionKind { get; set; }

    /// <summary>
    /// Whether this job may push its work branch on its own. Resolved once at creation from the
    /// creator's preference, falling back to the deployment default, and then fixed: the sandbox is
    /// provisioned later by the Processor, which cannot know who asked, and a preference changed
    /// mid-session must not alter a session already running. Null means the deployment default
    /// still applies (jobs created before this existed).
    /// </summary>
    public bool? AutoPush { get; set; }

    /// <summary>
    /// Which agent harness runs this job. Null (and <c>"orca"</c>) mean the built-in
    /// <c>@orchestra/agent</c> harness, which is what every job got before this column existed.
    ///
    /// <para>A free string, resolved inside the sandbox against a worker-side registry, for the same
    /// reason <see cref="Model"/> is a free string resolved against Foundry deployments: the API does
    /// not choose the worker image and so cannot know what it has installed. An unknown id is stored
    /// here and fails at the worker with the id named, rather than being rejected at creation by a
    /// service that would only be guessing.</para>
    /// </summary>
    public string? Harness { get; set; }

    /// <summary>
    /// The mode the agent <b>starts</b> in: <c>agent</c> (default, today's behavior), <c>plan</c>,
    /// or <c>ask</c>. Null means <c>agent</c>.
    ///
    /// <para>Mid-session switches are transcript events, not writes here. This column records what
    /// was asked for at creation; the event log records what happened. Unlike <see cref="Harness"/>
    /// this is a closed set, so the API rejects an unknown value with 400.</para>
    /// </summary>
    public string? AgentMode { get; set; }

    /// <summary>
    /// Who else in the tenant may read this row: <see cref="Visibilities.Private"/>,
    /// <see cref="Visibilities.Project"/>, or <see cref="Visibilities.Team"/>.
    ///
    /// <para>The stored default is set from <see cref="Visibilities.DefaultForActor"/> at creation —
    /// keyed on <see cref="ActorType"/>, not on <see cref="SessionKind"/>, because a session is just a
    /// Jobs row and the two cases want opposite defaults (ADR-16 decision 7).</para>
    /// </summary>
    /// <remarks>
    /// Nullable, and deliberately <b>not</b> defaulted to a visibility here. A non-null default would
    /// make "the caller did not specify one" indistinguishable from "the caller asked for team", and
    /// <c>JobRepository.CreateAsync</c> would then never apply the actor-keyed default at all — it
    /// would compile, and every human session would silently be team-visible.
    /// </remarks>
    public string? Visibility { get; set; }

    /// <summary>Cumulative token usage and cost across all turns of this job. Cost is priced using the current Model.</summary>
    public long InputTokens { get; set; }
    public long OutputTokens { get; set; }
    public long CacheReadTokens { get; set; }
    public long CacheWriteTokens { get; set; }
    public decimal CostUsd { get; set; }

    /// <summary>
    /// Multi-repo snapshot (JSON list of <see cref="JobRepo"/>). Null = legacy
    /// single-repo job described by <see cref="RepoUrl"/>/<see cref="Branch"/>.
    /// The first entry mirrors RepoUrl for back-compat.
    /// </summary>
    public string? ReposJson { get; set; }

    public List<JobRepo> GetRepos()
    {
        if (string.IsNullOrWhiteSpace(ReposJson)) return [];
        try
        {
            return System.Text.Json.JsonSerializer.Deserialize<List<JobRepo>>(
                ReposJson, JobRepo.JsonOptions) ?? [];
        }
        catch { return []; }
    }

    public void SetRepos(List<JobRepo> repos) =>
        ReposJson = System.Text.Json.JsonSerializer.Serialize(repos, JobRepo.JsonOptions);
}

/// <summary>One repo in a multi-repo job snapshot (jobs stay self-contained).</summary>
public record JobRepo(string Name, string Url, string Branch, string? CredentialName = null, string? Description = null, string? PrUrl = null)
{
    public static readonly System.Text.Json.JsonSerializerOptions JsonOptions =
        new(System.Text.Json.JsonSerializerDefaults.Web);
}

/// <summary>Aggregated token usage/cost across a set of jobs (one task's jobs, or one project's jobs).</summary>
public class JobUsageTotals
{
    public long InputTokens { get; set; }
    public long OutputTokens { get; set; }
    public long CacheReadTokens { get; set; }
    public long CacheWriteTokens { get; set; }
    public decimal CostUsd { get; set; }
}

/// <summary>
/// The modes an agent can start in, and the validation for them.
///
/// A closed set, unlike <see cref="Job.Harness"/>: these ids are Orchestra's own vocabulary and
/// mean the same thing in every deployment, so an unknown value is a caller mistake the API can
/// reject at creation rather than a fact about an image it does not choose.
/// </summary>
public static class AgentModes
{
    public const string Agent = "agent";
    public const string Plan = "plan";
    public const string Ask = "ask";

    public static readonly string[] All = [Agent, Plan, Ask];

    /// <summary>
    /// Null/blank normalizes to null, not to <see cref="Agent"/>. The column records what was
    /// <i>asked for</i>, and storing a default would make "the caller wanted agent mode"
    /// indistinguishable from "the caller said nothing" for every row created before this existed.
    /// </summary>
    public static bool TryNormalize(string? value, out string? normalized)
    {
        normalized = null;
        if (string.IsNullOrWhiteSpace(value)) return true;
        var lowered = value.Trim().ToLowerInvariant();
        if (!All.Contains(lowered)) return false;
        normalized = lowered;
        return true;
    }

    public static string OrDefault(string? value) =>
        string.IsNullOrWhiteSpace(value) ? Agent : value.Trim().ToLowerInvariant();
}

public static class JobSessionKinds
{
    public const string Remote = "remote";

    public static bool IsRemote(Job job) =>
        string.Equals(job.SessionKind, Remote, StringComparison.OrdinalIgnoreCase);
}
