namespace Orchestra.Domain.Models;

public class Job
{
    public string Id { get; set; } = Guid.NewGuid().ToString("N")[..12];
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

public static class JobSessionKinds
{
    public const string Remote = "remote";

    public static bool IsRemote(Job job) =>
        string.Equals(job.SessionKind, Remote, StringComparison.OrdinalIgnoreCase);
}
